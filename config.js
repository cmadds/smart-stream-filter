// Fill these in before running.
// UPSTREAM_ADDONS: base URLs of your existing add-ons (no trailing slash, no /manifest.json)
// e.g. "https://torrentio.strem.fun" style base URLs

const defaults = {
    UPSTREAM_ADDONS: [
        // "https://addon1.example.com",
        // "https://addon2.example.com",
    ],

    // Real-Debrid API key (Settings -> API in your Real-Debrid account).
    // Only used by the dormant fallback path (resolve.js) for non-debrid
    // upstream add-ons that return raw magnets. Not needed when your upstreams
    // are already RD-integrated (they resolve on their own).
    REAL_DEBRID_API_KEY: process.env.RD_API_KEY || "",

    // Cap on the final merged list returned to Stremio (0 = no cap).
    MAX_RESULTS: 50,

    // Rewrite each stream's name/title into a clean, consistent layout parsed
    // from the filename (resolution, source, HDR, codec, audio, size, group).
    PRETTIFY_NAMES: true,

    // Liveness: probe the top-ranked resolved links and drop ones that are
    // actually dead (e.g. a "[RD+]" file RD removed for copyright, which plays
    // back as an error). Only the top N are probed to stay within Stremio's
    // request timeout; streams past N and any that only fail with a network
    // error are kept.
    LIVENESS_CHECK: true,
    LIVENESS_PROBE_COUNT: 12,
    // Probes now only read the redirect target (no file download), so they're
    // fast — tight timeouts are fine. Dead (slate) redirects resolve in ~400ms;
    // only genuinely-alive links are slow, and those are KEPT on timeout, so a
    // tight budget stays safe.
    LIVENESS_TIMEOUT_MS: 2200,
    LIVENESS_RETRY_DELAY_MS: 400,
    // Overall wall-clock cap for the liveness pass (Stremio times out ~10-20s).
    VALIDATION_BUDGET_MS: 2000,
    // Cache liveness verdicts this long, so re-opening a title is instant.
    LIVENESS_CACHE_TTL_MS: 10 * 60 * 1000,

    // Cache the whole processed stream list per title, so repeat requests
    // (going back and re-opening, a second device, binge next-episode) return
    // instantly instead of re-fanning-out and re-probing. 0 = disabled.
    RESPONSE_CACHE_TTL_MS: 5 * 60 * 1000,

    // Preferred language tags. Whole-token matched against title/name/filename.
    // Empty = keep everything (recommended: your RD upstreams already filter
    // by language, and most English releases carry no literal "EN"/"ENG" token,
    // so a non-empty list here would wrongly drop them).
    PREFERRED_LANGUAGE_TAGS: [],

    // --- Fallback-path knobs (resolve.js) — only used for non-debrid upstream
    // add-ons that return raw magnets. Ignored for an all-RD setup. ---

    // Max magnet candidates to resolve through RD per request.
    MAX_TORRENT_RESOLVES: 5,
    // Timeout per individual Real-Debrid API call.
    RD_TIMEOUT_MS: 5000,
}

// Local overrides (real add-on URLs, keys) live in config.local.js, which
// stays out of the template. It just exports the fields it wants to override.
let local = {}
try {
    local = require("./config.local")
} catch {
    /* no local overrides */
}

module.exports = { ...defaults, ...local }
