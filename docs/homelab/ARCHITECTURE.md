# Homelab architecture: one pattern for every service

Written 10 and 11 December 2026. Nothing here was checked on the Lenovo: the Lenovo has not been inspected (run
`deploy/homelab/inspect-lenovo.sh` there and keep its output). "Proved" below means shown with the real image in throwaway Docker on a
Windows PC (Docker Desktop 29.10.1), not on the Lenovo.

## The pattern

| Rule | How it is enforced |
|---|---|
| Image pinned by version and digest (Mission Control is built from an exactly versioned base) | `scripts/homelab-platform.test.mjs` |
| Persistent data in a named volume with a fixed name | same |
| `mem_limit`, `cpus`, `pids_limit`, bounded logs | same, plus the budget table below |
| Health check on every container | same |
| `restart: unless-stopped` | same; one exception (AdGuard) |
| Its own named network; nothing uses a shared default network | same; one exception (Uptime Kuma) |
| Ports published on `127.0.0.1` only (AdGuard's DNS: an address the installer must be given), reached over Tailscale Serve | same |
| `no-new-privileges`, `cap_drop: ALL`, no Docker socket, not privileged | same |
| `cap_add` only from a written allow-list | same; one entry (Stirling PDF) |
| `read_only: true` with a memory-backed `/tmp` where the image allows | Mission Control, SearXNG; **Jellyfin and Uptime Kuma added and proved**; others not yet |

Bound to loopback, not to the Tailscale address, on purpose: Tailscale Serve (HTTPS, tailnet only, never Funnel) is the only way in, so a
container never listens on an interface the router or the LAN could reach.

## Documented exceptions, with the reason

- **Uptime Kuma uses host networking.** It must check services that listen only on the Lenovo's loopback (Mission Control on 8080, then
  Jellyfin and n8n). It listens on `127.0.0.1:3001`, publishes nothing, has no socket. A bridge network would need every other service
  to listen on the bridge. Accepted; revisit if Kuma checks only Serve addresses.
- **AdGuard Home has `restart: "no"`.** DNS must not start before Docker and Tailscale's address are up and the reviewed checks have
  passed; `homelab-adguard.service` starts it at boot. A container that restarts alone could publish DNS on a wrong address.
- **Stirling PDF adds five capabilities.** The README rule said "no added capabilities"; the compose file added five. Decision: **fix the
  rule, not the file.** Reason: the image's entry script (`/scripts/init-without-ocr.sh`) must start as root to create folders and links
  (`/usr/local/bin/diagnostics`) and then drops to uid 10063 with `setpriv`; the Java process holds no capability. I tried the
  alternative on a PC (10 December 2026): as 10063 with every capability dropped it aborts at once (`ln: failed to create symbolic
  link ... Permission denied`), and starting `java -jar /app.jar` directly skips the script's settings setup and crashes reading a missing
  settings file. Running Java by hand would mean owning that setup for every upgrade, which is more risk than five named capabilities
  on a tailnet-only, account-less, read-in-memory service. Smaller later: a wrapper that prepares `/configs` and `/usr/local/bin`
  once as an init container. Not done.
- **SearXNG fetched rule lists at start-up.** Seen in the pinned image's logs: `cdn.jsdelivr.net` and `rules1/2.clearurls.xyz`, from the
  "Tracker URL remover" plugin, whose `init()` runs even when its `active` flag is false because every plugin named in `plugins` is
  loaded. Fixed in `settings.yml.template`: a `plugins:` section replaces the default list (`settings_loader.py`) and omits that plugin
  (and `tor_check`); Tor-only engines `ahmia` and `torch` removed. **Proved:** with every DNS lookup made to fail, the start-up log shows no
  TRACKER_PATTERNS lines, and `/healthz` answers 200. Cost: tracking parameters in result links are no longer stripped. Still seen: the
  Wikipedia, Wikidata and OpenStreetMap engines refuse to load until `general.contact_url` is set (an address that engine operators may
  contact; the owner's choice, not set here). Search results themselves were not tested.
- **Mission Control** gained its own network (`mission-control_mission-control`) in `deploy/docker-compose.yml`. Taking effect needs the owner to
  run the installer again; a rollback is the previous file. Not proved on the Lenovo.
- **Not yet read-only:** Umami, n8n, AdGuard, Stirling PDF. AdGuard's stock binary does not even start with every capability dropped
  (seen again), which is why the repo builds `compose.nocap.yml`'s image; the others were not tried read-only.
- **Home Assistant does not use its image's start system.** That needs root. Starting `python3 -m homeassistant` directly works as id 10064 with a read-only
  root and no capability (proved with the pinned image, 21 December 2026). Cost: integrations that install Python packages at run time cannot.
- **Jellyfin phones home for its plugin catalogue** at start-up (a failed request to the plugin repository showed in the log). Not
  disabled; plugins are not used. Owner decision whether to block it at the firewall.

## Resource budget (limits are worst case; disk figures are estimates)

| Service | Memory limit | Expected in use | Disk (estimate) | Notes |
|---|---:|---:|---:|---|
| Mission Control | 768 MB | ~300 MB | 2 GB | |
| Uptime Kuma | 384 MB | ~105 MB seen | 0.5 GB | 104 MiB seen on a PC just after start |
| Jellyfin | 2048 MB | ~155 MB idle seen; more while transcoding | 3 GB + media | media on its own disk, checked separately |
| n8n | 1024 MB | ~450 MB | 2 GB | |
| AdGuard Home | 512 MB | ~120 MB | 0.5 GB | |
| Umami + PostgreSQL | 1152 MB | ~550 MB | 3 GB | |
| SearXNG | 512 MB | ~200 MB | 0.8 GB | |
| Stirling PDF | 1536 MB | ~700 MB | 1.2 GB | uploads in memory |
| **All eight** | **7936 MB** | | **~13 GB** | |
| Home Assistant (added 21 December 2026) | 640 MB | ~235 MB seen on a PC | 4.5 GB | 3.7 GB of it is the image |

`deploy/homelab/resource-budget.tsv` is the machine-readable copy (a test keeps its memory column equal to the compose files).
`check-fits.sh <inspection.txt> <services...>` refuses if (RAM in use now + the limits asked for) passes 80% of RAM, or Docker's disk
(used + estimates) passes 85%; Jellyfin also needs its media disk reported and under 85%. All eight limits together are 7.75 GB: on a
16 GB machine that is 48% on top of whatever is already running; on 8 GB it will refuse. Run it with the inspection from the Lenovo.
It makes **two** memory estimates and both must pass: *current usage* (RAM in use now + the limits asked for) and *capacity budget* (the limits of the containers
already running + the limits asked for, as if every container reached its limit). A running container with no limit makes the capacity unknown, so it is refused unless you
set `HOMELAB_ASSUME_UNLIMITED_MB`. It also refuses, as bad input, an inspection with a missing fact, facts that contradict each other (available RAM above total, disk used
above capacity), Docker absent, a Docker query that failed (never read as "no containers"), or a disk figure that fell back to the root filesystem.

## What was proved here, and what was not

Proved with real images on a PC: Kuma and Jellyfin healthy with a read-only root and a working health check; Jellyfin's `/media` mount
read-only; SearXNG's start-up fetches gone; backup and restore scripts (see `docs/BACKUP-AND-RESTORE.md`). Not proved: anything on
the Lenovo, any Tailscale Serve entry, Quick Sync (no `/dev/dri` on that PC), the hardware transcode overlay, real Live TV.

## Added 11 December 2026 (prepared, not installed)

| Service | Memory limit | Doc |
|---|---:|---|
| ntfy | 128 MB | `deploy/homelab/ntfy/README.md` |
| Nextcloud (app, PostgreSQL, cache) | 1536 MB | `docs/homelab/PERSONAL-CLOUD.md` |
| Immich (server, PostgreSQL, cache; no machine learning) | 2432 MB | same |
| Paperless-ngx (app, PostgreSQL, cache) | 1920 MB | same |

All eleven services' limits together are 14.0 GB: the fits check will refuse that on a 16 GB machine already using memory. Enable only what you use.
Added capabilities beyond Stirling's: the Nextcloud and Paperless apps and the three PostgreSQL containers add the small sets listed in
`scripts/homelab-platform.test.mjs` (the test fails on any other), for the same reason as Stirling: the images start as root, prepare
their folders, then drop to an unprivileged user. Considered and not prepared: Dockge, Dozzle, Beszel (`MONITORING-TOOLS.md`). Network and VPN design:
`NETWORK.md`. Remote desktop (design only): `REMOTE-DESKTOP.md`.
