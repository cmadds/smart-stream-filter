// ACTIVE PIPELINE — merge, dedup, cached-first rank, liveness-prune.
//
// The upstream add-ons already resolve torrents through Real-Debrid and return
// finished playback URLs, marking what they THINK is cached in the display
// name. But those cache markers can be stale: RD sometimes removes a file
// (e.g. DMCA) after the upstream cached its availability, so a "[RD+]" stream
// plays back as "File was removed from debrid service...". This module merges
// the ~150+ overlapping results into one clean ranked list AND probes the top
// results to drop the ones that are actually dead.

const config = require("./config")

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const VIDEO_EXT = /\.(mkv|mp4|avi|mov|wmv|flv|webm|m4v|mpg|mpeg|ts|m2ts)$/i

// --- Cached detection ------------------------------------------------------

// Upstream add-ons encode cache state in the display name:
//   Torrentio  [RD+]         cached  |  [RD download]  NOT cached
//   Comet      [RD⚡]        cached  |  [RD⬇️]         NOT cached
//   Jackettio  [RD⬇️]       NOT cached
// So a download arrow / the word "download" means not cached; a lightning bolt
// or "[RD+]" means cached. Unknown -> treated as not cached (kept, ranked low).
function isCached(stream) {
    const name = `${stream.name || ""}`
    if (/⬇️|download|uncached/i.test(name)) return false
    if (/⚡|\[RD\+\]|\[RD\+|cached|instant/i.test(name)) return true
    return false
}

// --- Ranking ---------------------------------------------------------------

function allText(stream) {
    const bh = stream.behaviorHints || {}
    return `${stream.title || ""} ${stream.name || ""} ${bh.filename || ""}`
}

function resolutionScore(stream) {
    const text = allText(stream).toLowerCase()
    if (/(2160p|\b4k\b|uhd)/.test(text)) return 4
    if (/1080p/.test(text)) return 3
    if (/720p/.test(text)) return 2
    if (/480p/.test(text)) return 1
    return 0
}

// A release is "foreign-only" if it carries a non-English language tag (or
// non-Latin script) and no English/MULTi marker. Such a file would play with
// a foreign audio track by default, so we rank it to the bottom.
function isForeignOnly(stream) {
    const t = allText(stream)
    if (/[Ѐ-ӿ֐-׿฀-๿一-鿿]/.test(t)) {
        return true // cyrillic / hebrew / thai / CJK in the title
    }
    const foreign = /\b(truefrench|vostfr|french|ita|italian|spanish|espanol|castellano|latino|german|deutsch|hindi|tamil|telugu|dublado|dubbed|korean|japanese|rus|polish|nordic|swedish|turkish|arabic)\b/i
    const english = /\b(english|eng|multi|dual)\b/i
    return foreign.test(t) && !english.test(t)
}

// English-audio preference: clean English on top, MULTi/DUAL neutral,
// foreign-only sunk. Small weight vs cached/resolution — just a tiebreaker,
// except foreign-only which is pushed firmly down.
function languageScore(stream) {
    if (isForeignOnly(stream)) return -100
    if (/\b(multi|dual)\b/i.test(allText(stream))) return 0
    return 2
}

function score(stream) {
    return (
        (isCached(stream) ? 1000 : 0) +
        resolutionScore(stream) * 10 +
        languageScore(stream)
    )
}

// --- Dedup / language filter ----------------------------------------------

function dedupKey(stream) {
    const bh = stream.behaviorHints || {}
    const raw =
        bh.filename || (stream.title || "").split("\n")[0] || stream.name || ""
    return raw
        .toLowerCase()
        .replace(VIDEO_EXT, "")
        .replace(/[^a-z0-9]+/g, "")
}

function matchesPreferredLanguage(stream) {
    if (!config.PREFERRED_LANGUAGE_TAGS.length) return true
    const text = allText(stream).toUpperCase()
    return config.PREFERRED_LANGUAGE_TAGS.some(tag => {
        const t = tag.toUpperCase().replace(/[^A-Z0-9]/g, "")
        return new RegExp(`(^|[^A-Z0-9])${t}([^A-Z0-9]|$)`).test(text)
    })
}

// --- Liveness probe --------------------------------------------------------

const VIDEO_CT = /^(video\/|application\/(octet-stream|force-download|x-mpegurl|vnd\.apple\.mpegurl))/i

// Statuses that mean the file is definitively gone (not just slow). RD lazily
// preps files and 503s on the first hit before serving them, so 503 / 5xx /
// timeouts are TRANSIENT and must NOT be treated as dead. 451 = "Unavailable
// For Legal Reasons".
const DEAD_STATUS = new Set([403, 404, 410, 451])

// How elfhosted add-ons (Comet, Jackettio, MediaFusion) signal an unplayable
// file: instead of an error status they 302 to an error "slate" — a small
// video that just displays "Couldn't start this stream / INFRINGING_FILE".
// That slate is a valid 200 video, so the ONLY way to catch it is to notice
// the final URL landed on the slate host. This covers copyright takedowns and
// any other "couldn't get a playable link" failure.
const DEAD_FINAL_URL = /slate\.elfhosted\.com|INFRINGING|couldn.{0,3}t\+?(get|start)/i

// Verdict cache so re-opening a title (or binge-watching) doesn't re-probe.
// url -> { verdict, exp }. Only definitive verdicts are cached, not "unknown".
const livenessCache = new Map()

function cacheGet(url) {
    const e = livenessCache.get(url)
    if (e && e.exp > Date.now()) return e.verdict
    if (e) livenessCache.delete(url)
    return null
}
function cacheSet(url, verdict) {
    livenessCache.set(url, { verdict, exp: Date.now() + config.LIVENESS_CACHE_TTL_MS })
}

// Probe one resolved URL. Returns "alive" | "dead" | "unknown".
//
// We only inspect WHERE the link redirects — we do NOT download the file.
// A removed file redirects to the elfhosted error slate; a good one redirects
// to the real RD CDN. Reading just the redirect target (redirect: "manual")
// is ~10x faster than fetching bytes and — crucially — doesn't make RD lazily
// prep the file (the slow 503-then-206 behavior that was blowing the budget).
//   dead    -> Location is the error slate, or a definitive gone status
//   alive   -> redirects somewhere else, or serves content directly
//   unknown -> transient network/timeout error -> keep it
async function livenessProbe(stream) {
    const url = stream.url
    if (!url || !/^https?:/i.test(url)) return "unknown"

    const cached = cacheGet(url)
    if (cached) return cached

    const once = async () => {
        try {
            const res = await fetch(url, {
                method: "GET",
                headers: { Range: "bytes=0-1" },
                redirect: "manual",
                signal: AbortSignal.timeout(config.LIVENESS_TIMEOUT_MS),
            })
            const loc = res.headers.get("location") || ""
            if (DEAD_FINAL_URL.test(loc)) return "dead"
            if (DEAD_STATUS.has(res.status)) return "dead"
            // A redirect to a non-slate host, or content served directly, means
            // the link resolved to a real file.
            if (loc || res.status === 200 || res.status === 206) return "alive"
            return "unknown"
        } catch {
            return "unknown"
        }
    }

    let r = await once()
    if (r === "unknown") {
        await sleep(config.LIVENESS_RETRY_DELAY_MS)
        r = await once()
    }
    if (r !== "unknown") cacheSet(url, r)
    return r
}

// Probe the top N ranked streams in parallel (time-boxed) and drop the ones
// confirmed dead. Streams past N, and any whose probe times out, are kept.
async function pruneDead(ranked) {
    const n = config.LIVENESS_PROBE_COUNT
    if (!config.LIVENESS_CHECK || !n) return ranked

    const head = ranked.slice(0, n)
    const tail = ranked.slice(n)

    const verdicts = await Promise.all(
        head.map(stream =>
            Promise.race([
                livenessProbe(stream),
                sleep(config.VALIDATION_BUDGET_MS).then(() => "unknown"),
            ])
        )
    )

    const kept = head.filter((_, i) => verdicts[i] !== "dead")
    const dropped = head.length - kept.length
    if (dropped) console.log(`liveness: dropped ${dropped} dead of top ${n}`)
    return [...kept, ...tail]
}

// --- Friendly names --------------------------------------------------------

// Parse the useful tokens out of a release's filename + surrounding text.
function parseTokens(stream) {
    const bh = stream.behaviorHints || {}
    const fname = bh.filename || (stream.title || "").split("\n")[0] || ""
    const T = `${stream.title || ""} ${stream.name || ""} ${fname}`

    const res = /2160p|\buhd\b|\b4k\b/i.test(T)
        ? "2160p"
        : /1080p/i.test(T)
        ? "1080p"
        : /720p/i.test(T)
        ? "720p"
        : /480p/i.test(T)
        ? "480p"
        : ""

    const source = /remux/i.test(T)
        ? "REMUX"
        : /blu-?ray|bdrip|brrip|\bbd\b/i.test(T)
        ? "BluRay"
        : /web-?dl/i.test(T)
        ? "WEB-DL"
        : /web-?rip/i.test(T)
        ? "WEBRip"
        : /\bweb\b/i.test(T)
        ? "WEB"
        : /hdtv/i.test(T)
        ? "HDTV"
        : /\bhdrip\b/i.test(T)
        ? "HDRip"
        : /\b(hdcam|telesync|\bts\b|\bcam\b)\b/i.test(T)
        ? "CAM"
        : ""

    const hdr = []
    if (/dolby.?vision|\bdovi\b|\bdv\b/i.test(T)) hdr.push("DV")
    if (/hdr10\+|hdr10plus/i.test(T)) hdr.push("HDR10+")
    else if (/hdr/i.test(T)) hdr.push("HDR")

    const codec = /x265|h\.?265|hevc/i.test(T)
        ? "HEVC"
        : /x264|h\.?264|\bavc\b/i.test(T)
        ? "H.264"
        : /av1/i.test(T)
        ? "AV1"
        : ""

    const audio = /atmos/i.test(T)
        ? "Atmos"
        : /true-?hd/i.test(T)
        ? "TrueHD"
        : /dts-?hd|dts\.?hd/i.test(T)
        ? "DTS-HD"
        : /\bdts\b/i.test(T)
        ? "DTS"
        : /(ddp|eac-?3|dd\+)/i.test(T)
        ? "DD+"
        : /(ac-?3|dd5|\bdd\b|dolby.?digital)/i.test(T)
        ? "DD"
        : /aac/i.test(T)
        ? "AAC"
        : ""

    const lang = /\bmulti\b/i.test(T) ? "MULTi" : /\bdual\b/i.test(T) ? "DUAL" : ""

    const sizeM = T.match(/(\d+(?:[.,]\d+)?)\s*(gb|mb)\b/i)
    const size = sizeM ? `${sizeM[1].replace(",", ".")} ${sizeM[2].toUpperCase()}` : ""

    const seedM = T.match(/👤\s*(\d+)/) || T.match(/(\d+)\s*seeders?/i)
    const seeders = seedM ? seedM[1] : ""

    const grpM = fname.replace(VIDEO_EXT, "").match(/-([A-Za-z0-9]{2,})\s*$/)
    const group = grpM ? grpM[1] : ""

    return { res, source, hdr, codec, audio, lang, size, seeders, group, fname }
}

// Movie/show name + year, pulled from the filename and de-dotted.
function cleanTitle(fname) {
    let s = fname.replace(VIDEO_EXT, "")
    const y = s.match(/(19|20)\d{2}/)
    let year = ""
    if (y) {
        year = y[0]
        s = s.slice(0, y.index)
    }
    s = s
        .replace(/[._]+/g, " ")
        .replace(/[([{\s]+$/, "") // drop a dangling opening bracket/space
        .replace(/\s{2,}/g, " ")
        .trim()
    return year ? `${s} (${year})` : s
}

// Rebuild name/title into a consistent, readable layout. Preserves url and
// behaviorHints (needed for playback + binge auto-play).
function prettify(stream) {
    const t = parseTokens(stream)
    const cached = isCached(stream)
    const icon = cached ? "⚡" : "⬇️"

    const nameL1 = [`${icon} ${t.res || "SD"}`, t.source].filter(Boolean).join(" ")
    const nameL2 = [...t.hdr, t.codec].filter(Boolean).join(" · ")
    const name = nameL2 ? `${nameL1}\n${nameL2}` : nameL1

    const specs = [t.source, t.codec, ...t.hdr, t.audio, t.lang]
        .filter(Boolean)
        .join(" · ")
    const meta = [
        t.size && `💾 ${t.size}`,
        // Seeders only matter for uncached streams — a cached file is served
        // straight from RD, so its seeder count is irrelevant.
        !cached && t.seeders && `🌱 ${t.seeders}`,
        t.group && `🏷 ${t.group}`,
    ]
        .filter(Boolean)
        .join("   ")

    const lines = []
    const ct = cleanTitle(t.fname)
    if (ct) lines.push(`🎬 ${ct}`)
    if (specs) lines.push(specs)
    if (meta) lines.push(meta)

    return { ...stream, name, title: lines.join("\n") }
}

// --- Pipeline --------------------------------------------------------------

async function processStreams(candidates) {
    const filtered = candidates.filter(matchesPreferredLanguage)

    const byKey = new Map()
    for (const stream of filtered) {
        const key = dedupKey(stream)
        if (!key) continue
        const existing = byKey.get(key)
        if (!existing || score(stream) > score(existing)) {
            byKey.set(key, stream)
        }
    }

    let merged = [...byKey.values()].sort((a, b) => score(b) - score(a))
    merged = await pruneDead(merged)

    const limit = config.MAX_RESULTS || merged.length
    const final = merged.slice(0, limit)

    return config.PRETTIFY_NAMES ? final.map(prettify) : final
}

module.exports = {
    processStreams,
    isCached,
    isForeignOnly,
    dedupKey,
    resolutionScore,
    livenessProbe,
    matchesPreferredLanguage,
}
