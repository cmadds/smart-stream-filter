const { addonBuilder, serveHTTP } = require("stremio-addon-sdk")
const config = require("./config")
const { processStreams } = require("./validate")

const manifest = {
    id: "org.cmadds.smartaddon",
    version: "0.2.0",
    name: "Smart Stream Filter",
    description:
        "Aggregates results from your other add-ons and filters down to streams that will actually play.",
    resources: ["stream"],
    types: ["movie", "series"],
    catalogs: [],
    idPrefixes: ["tt"],
}

const builder = new addonBuilder(manifest)

// Per-title cache of the finished stream list. Repeat requests (going back and
// re-opening a title, a second device, binge next-episode) return instantly.
const responseCache = new Map()

builder.defineStreamHandler(async ({ type, id }) => {
    if (!config.UPSTREAM_ADDONS.length) {
        console.warn("No UPSTREAM_ADDONS configured in config.js")
        return { streams: [] }
    }

    const cacheKey = `${type}:${id}`
    if (config.RESPONSE_CACHE_TTL_MS) {
        const hit = responseCache.get(cacheKey)
        if (hit && hit.exp > Date.now()) {
            console.log(`cache hit for ${id} (${hit.streams.length} streams)`)
            return { streams: hit.streams }
        }
    }

    const results = await Promise.allSettled(
        config.UPSTREAM_ADDONS.map(base =>
            fetch(`${base}/stream/${type}/${id}.json`, {
                signal: AbortSignal.timeout(6000),
            }).then(r => r.json())
        )
    )

    const candidates = results
        .filter(r => r.status === "fulfilled" && r.value && r.value.streams)
        .flatMap(r => r.value.streams)

    console.log(`Fetched ${candidates.length} candidate streams for ${id}`)

    // Merge across add-ons: dedup identical releases, rank cached-first,
    // language-filter, then probe the top results and drop dead links.
    const streams = await processStreams(candidates)

    console.log(
        `${streams.length} streams after merge/dedup/rank for ${id} ` +
            `(from ${candidates.length} candidates)`
    )

    if (config.RESPONSE_CACHE_TTL_MS && streams.length) {
        responseCache.set(cacheKey, {
            streams,
            exp: Date.now() + config.RESPONSE_CACHE_TTL_MS,
        })
    }

    return { streams }
})

serveHTTP(builder.getInterface(), { port: process.env.PORT || 7010 })

console.log(`Add-on running at http://127.0.0.1:${process.env.PORT || 7010}/manifest.json`)

// Exit promptly on Docker stop/restart instead of waiting out the 10s grace
// period (keeps `docker compose restart` fast).
const shutdown = () => process.exit(0)
process.on("SIGTERM", shutdown)
process.on("SIGINT", shutdown)
