// Copy this file to `config.local.js` and fill in your own values.
//   cp config.local.example.js config.local.js
//
// config.local.js is git-ignored so your Real-Debrid key never gets committed.
// Anything you set here overrides the defaults in config.js.

module.exports = {
    // Base URLs of the stream add-ons you already use — the manifest URL with
    // "/manifest.json" removed. The fan-out calls `${base}/stream/:type/:id.json`
    // on each. These are typically already Real-Debrid-configured add-ons, so
    // their URLs embed YOUR RD key — which is exactly why this file is private.
    //
    // Find them in Stremio: Settings -> Add-ons -> (the add-on) -> the manifest
    // URL. Or export your add-ons and copy the transportUrl values.
    UPSTREAM_ADDONS: [
        // "https://torrentio.strem.fun/qualityfilter=scr,cam%7Crealdebrid=YOUR_RD_KEY",
        // "https://comet.elfhosted.com/<your-base64-config>",
        // "https://jackettio.elfhosted.com/<your-base64-config>",
        // "https://mediafusion.elfhosted.com/<your-token>",
    ],

    // Only needed if you add a NON-debrid upstream that returns raw magnets
    // (the dormant fallback in resolve.js resolves those through RD). If all
    // your upstreams are already RD-integrated, leave this blank — you can also
    // set it via the RD_API_KEY environment variable instead.
    // REAL_DEBRID_API_KEY: "",

    // Optional overrides (see config.js for the full list and defaults):
    // MAX_RESULTS: 50,
    // PREFERRED_LANGUAGE_TAGS: [],   // e.g. ["ENG", "MULTI"] to hard-filter
}
