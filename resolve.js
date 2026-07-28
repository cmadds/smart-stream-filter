// FALLBACK PATH — dormant for a Real-Debrid-integrated add-on setup.
//
// The user's upstream add-ons (Torrentio RD, Comet RD, Jackettio RD,
// MediaFusion RD) already resolve torrents through Real-Debrid and return
// finished playback URLs — no magnets, no infohashes. So none of this runs
// for that setup.
//
// It only matters if a NON-debrid upstream add-on is added later (e.g. raw
// ThePirateBay, or Torrentio without an RD key) that returns actual magnet /
// infohash streams. In that case index.js can route those through
// resolveTorrent() to turn them into cached, playable direct links.

const config = require("./config")

const RD_BASE = "https://api.real-debrid.com/rest/1.0"
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const VIDEO_EXT = /\.(mkv|mp4|avi|mov|wmv|flv|webm|m4v|mpg|mpeg|ts|m2ts)$/i

// Pull an infohash out of a stream object.
function extractInfohash(stream) {
    if (stream.infoHash) return stream.infoHash.toLowerCase()
    const match = (stream.url || "").match(/btih:([a-fA-F0-9]{40})/i)
    return match ? match[1].toLowerCase() : null
}

function magnetFor(stream, infohash) {
    if (typeof stream.url === "string" && stream.url.startsWith("magnet:")) {
        return stream.url
    }
    return `magnet:?xt=urn:btih:${infohash}`
}

function rdHeaders() {
    return { Authorization: `Bearer ${config.REAL_DEBRID_API_KEY}` }
}
function rdSignal() {
    return AbortSignal.timeout(config.RD_TIMEOUT_MS)
}

async function rdAddMagnet(magnet) {
    const res = await fetch(`${RD_BASE}/torrents/addMagnet`, {
        method: "POST",
        headers: rdHeaders(),
        body: new URLSearchParams({ magnet }),
        signal: rdSignal(),
    })
    if (!res.ok) return null
    const data = await res.json()
    return data.id || null
}

async function rdSelectFiles(id, fileIds) {
    await fetch(`${RD_BASE}/torrents/selectFiles/${id}`, {
        method: "POST",
        headers: rdHeaders(),
        body: new URLSearchParams({ files: fileIds }),
        signal: rdSignal(),
    })
}

async function rdInfo(id) {
    const res = await fetch(`${RD_BASE}/torrents/info/${id}`, {
        headers: rdHeaders(),
        signal: rdSignal(),
    })
    if (!res.ok) return null
    return res.json()
}

async function rdUnrestrict(link) {
    const res = await fetch(`${RD_BASE}/unrestrict/link`, {
        method: "POST",
        headers: rdHeaders(),
        body: new URLSearchParams({ link }),
        signal: rdSignal(),
    })
    if (!res.ok) return null
    const data = await res.json()
    return data.download || null
}

async function rdDelete(id) {
    try {
        await fetch(`${RD_BASE}/torrents/delete/${id}`, {
            method: "DELETE",
            headers: rdHeaders(),
            signal: rdSignal(),
        })
    } catch {
        /* best-effort cleanup */
    }
}

// Pick the id of the largest video file, so RD hands back a single direct link
// to just that file (selecting "all" bundles everything into a .rar instead).
function pickVideoFileId(files) {
    if (!Array.isArray(files)) return null
    const videos = files.filter(f => VIDEO_EXT.test(f.path || ""))
    const pool = videos.length ? videos : files
    let best = null
    for (const f of pool) {
        if (!best || (f.bytes || 0) > (best.bytes || 0)) best = f
    }
    return best ? best.id : null
}

const RD_DEAD = ["error", "magnet_error", "virus", "dead"]
const RD_DOWNLOADING = ["queued", "downloading", "compressing", "uploading"]

// Resolve one magnet/infohash stream through RD. Returns the stream annotated
// with a direct playback URL if cached, else null. "Cached" = torrent reports
// status "downloaded" almost immediately after we select the video file.
async function resolveTorrent(stream) {
    const infohash = extractInfohash(stream)
    if (!infohash) return null

    let id = null
    try {
        id = await rdAddMagnet(magnetFor(stream, infohash))
        if (!id) return null

        // Wait for the magnet to convert so the file list is available.
        let info = await rdInfo(id)
        for (let i = 0; i < 4; i++) {
            if (!info || Array.isArray(info.files) && info.files.length) break
            if (info && RD_DEAD.includes(info.status)) break
            await sleep(300)
            info = await rdInfo(id)
        }
        const fileId = info ? pickVideoFileId(info.files) : null
        if (!fileId) {
            await rdDelete(id)
            return null
        }

        await rdSelectFiles(id, String(fileId))

        // Poll: cached torrents flip to "downloaded" fast; a downloading state
        // means it was not cached, so bail.
        info = await rdInfo(id)
        for (let i = 0; i < 4; i++) {
            if (!info) break
            if (info.status === "downloaded") break
            if (RD_DEAD.includes(info.status)) break
            if (RD_DOWNLOADING.includes(info.status)) break
            await sleep(400)
            info = await rdInfo(id)
        }

        if (!info || info.status !== "downloaded") {
            await rdDelete(id)
            return null
        }

        const link = Array.isArray(info.links) ? info.links[0] : null
        const direct = link ? await rdUnrestrict(link) : null

        return {
            ...stream,
            url: direct || stream.url,
            _validated: true,
            _cached: true,
            _resolved: !!direct,
        }
    } catch {
        if (id) await rdDelete(id)
        return null
    }
}

module.exports = { resolveTorrent, extractInfohash }
