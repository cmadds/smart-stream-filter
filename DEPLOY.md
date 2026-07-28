# Deploy — homelab Docker (LAN only)

Runs on your Proxmox Docker host, reachable from any device on the home LAN.
The Real-Debrid key stays on this host (mounted at runtime, not baked into the
image). No public exposure, no tunnel.

## Steps (on the Docker host)

1. Copy the `files1/` directory onto the host (scp, git, shared folder — any
   way). Include `config.local.js` (it holds your add-on URLs + RD key).

2. Build and start:
   ```bash
   docker compose up -d --build
   ```

3. Confirm it's up:
   ```bash
   curl -s http://localhost:7010/manifest.json | head -c 200
   ```

4. Find the host's LAN IP:
   ```bash
   hostname -I | awk '{print $1}'      # e.g. 192.168.1.50
   ```

5. In Stremio on each device (Add-ons → Add add-on / paste URL):
   ```
   http://<host-lan-ip>:7010/manifest.json
   ```

## Notes

- **HTTP over LAN:** native Stremio apps (Desktop, Android, Android TV) accept
  `http://` add-ons on the local network. Stremio **Web** (https) and possibly
  iOS block http (mixed content) — use the native apps at home.
- **Restart policy** is `unless-stopped`, so it survives host reboots.
- **Updating the add-on (fast path):** the app dir is bind-mounted, so code
  changes need only a copy + restart, NOT a rebuild:
  ```bash
  scp *.js root@<host>:/root/smart-stream-filter/
  ssh root@<host> 'cd smart-stream-filter && docker compose restart'
  ```
  Restart is ~1s (the app handles SIGTERM). Only run `docker compose up -d
  --build` again if you change `package.json` (new dependency) or the
  Dockerfile.
- **Changing add-on URLs / RD key:** edit `config.local.js` on the host and
  `docker compose restart` (it's mounted, no rebuild needed).
- The key is never in the image (`.dockerignore` excludes `config.local.js`);
  it's bind-mounted read-only by `docker-compose.yml`.
