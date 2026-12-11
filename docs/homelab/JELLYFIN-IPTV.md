# Jellyfin: media layout, private streaming, transcoding and Live TV

Written 11 December 2026. Design and guidance; Jellyfin itself was started once in throwaway Docker on a PC (healthy, read-only root, `/media` read-only).
Not installed on the Lenovo; Quick Sync and Live TV were **not tested** (that PC has no `/dev/dri` and no tuner). The install steps are in `deploy/homelab/jellyfin/README.md`.

## Library layout and storage

Put media on its own disk or folder, mounted read-only into the container (`JELLYFIN_MEDIA_DIR`, bound at `/media`; Jellyfin can never change or delete a file).
Jellyfin's naming rules: one folder per kind, one folder per title.
```
/srv/media/
  Movies/   Film Name (2019)/Film Name (2019).mkv
  Shows/    Show Name (2015)/Season 01/Show Name - S01E01.mkv
  Music/    Artist/Album (2020)/01 - Track.flac
  Home videos/ (a separate library; no online lookups)
```
Plan storage from what you own: roughly 8 to 15 GB per hour for 1080p remuxes, 2 to 4 GB per hour for efficient 1080p encodes, 0.4 GB per hour for FLAC-sized music per album
(estimates; measure your own). Jellyfin's config (users, watch history, database) needs a few hundred MB to a few GB and is the only part backed up here
(`deploy/homelab/backup/homelab-backup.sh jellyfin`); the media is **not** backed up by these scripts. `check-fits.sh` refuses Jellyfin if the media disk is past 85%.

## Private remote streaming, and who may use it

- Reached only through Tailscale Serve (HTTPS on the tailnet; never Funnel, no router port forward). Away from home, a phone with the Tailscale app streams over the tailnet.
- Give each person their own Jellyfin account, with a strong unique password, no admin rights, and access only to the libraries they need. Turn off "Allow remote connections"
  nuance is not needed: the container is not reachable except through Serve. For someone outside the household, share the tailnet device (Tailscale's own sharing) rather
  than exposing Jellyfin. Review accounts every few months; disable rather than share one login.
- Do not install Jellyfin plugins you have not reviewed; the plugin catalogue is an outside call (seen failing at start-up in the test run).

## Transcoding: direct play first, Quick Sync only when present

Direct play (no transcode) uses almost no CPU: prefer clients and files that match (H.264/H.265 in MKV/MP4, AAC/AC3 audio). Transcoding happens when the client cannot play the file
or the bandwidth is limited. The Intel hardware overlay `deploy/homelab/jellyfin/compose.intel-gpu.yml` is added **only if `/dev/dri/renderD128` exists** (the installer checks; `inspect-lenovo.sh`
prints `dri_render_device=yes|no`). It maps that one device and adds the render group; no privilege, no extra capability. After install, in the Jellyfin admin page
(Dashboard > Playback > Transcoding) choose "Intel QuickSync (QSV)" or "VAAPI", enable only the codecs your CPU lists, and **tick "Prefer OS native DXVA or VA-API hardware decoders" only if tests show it works**.
Rollback: choose "None" there; remove the overlay. Test with one file: play it at a forced lower quality and watch `docker stats` (CPU should stay low) and the transcoding log.
Limits: the container has 2 CPUs and 2 GB; software 4K transcoding will not keep up, so keep 4K files direct-play only.

## Live TV with an M3U tuner and an XMLTV guide

- **UK TV Licence:** in the UK you need a TV Licence to watch or record live TV broadcasts as they are shown, on any device, including streams like this. Check the licence terms for your situation.
- Use **legitimate, authorised sources only**: a tuner you own (for example a network tuner at your home), or a playlist from a provider you are licensed by. No playlist or address is in this repository.
- Treat the playlist and the guide as untrusted input. Before adding them in Jellyfin (Dashboard > Live TV), check them:
  `node deploy/homelab/jellyfin/iptv/iptv-validate.mjs --m3u playlist.m3u --xmltv guide.xml [--allow-host <tuner-ip>]`.
  It rejects non-http(s) addresses (including `file:`), credentials in addresses, private/loopback/link-local hosts unless you allow-list that exact host (for a home tuner), oversized files,
  and guides with DOCTYPE or ENTITY. It never fetches anything and never prints a whole address. It cannot see what a name resolves to; the fetching side must still be a Jellyfin on a private network.
- A tuner on your LAN is on a *private* address, so the container (on its own network, outbound allowed) can reach it only if the Lenovo can; that is a design point to settle at install, with the tuner's address allow-listed in the validator.

## Monitoring hook for Mission Control

Jellyfin's health endpoint is `http://127.0.0.1:8096/health` (returns `Healthy`); the compose health check uses it. Add an Uptime Kuma monitor of type HTTP(s) - Keyword on that URL with keyword `Healthy`
(Kuma runs on host networking, so loopback works), interval 60 seconds; Mission Control reads Kuma. No token is needed. A failed check should go to ntfy topic `mc-warning` (`deploy/homelab/ntfy/README.md`).

## Phone, tablet and desktop

Install the Tailscale app and sign in to your tailnet on each device first. Then:
- **iPhone/iPad:** the official Jellyfin app (App Store) or Swiftfin; server address is the Serve HTTPS address, for example `https://<lenovo>.<tailnet>.ts.net:8920`.
- **Android / Android TV:** the Jellyfin app (Google Play or F-Droid).
- **Windows, Mac, Linux:** a browser at the same address, or Jellyfin Media Player / Jellyfin Desktop.
- Smart TVs without Tailscale cannot reach it: use a streaming stick or the TV's browser through a device that is on the tailnet. Tell people to download for offline viewing before travel only if the app supports it for the file type.
