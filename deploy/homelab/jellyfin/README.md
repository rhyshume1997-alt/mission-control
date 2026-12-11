# Jellyfin

The homelab's media server: films, series and music from a folder on the Lenovo, played on your own devices through
the tailnet.

**Status: prepared and tested here with stand-in commands, not yet installed.** It has also been run once for real on a Windows test PC's Docker Desktop, not on the Lenovo (see "Known limits"). Installing needs `sudo` on the
Lenovo, so only the owner can do it. Nothing in this folder has run on the Lenovo, and install scripts have not run against a real Docker or a real Jellyfin yet.

## What it is

| | |
|---|---|
| Image | `jellyfin/jellyfin:12.4.20261026-211555`, pinned by digest in `compose.yml` (upgrades are a reviewed change to that file) |
| Address on the Lenovo | `http://127.0.0.1:8096`, loopback only |
| Address on the tailnet | `https://<lenovo>:8920` after `--serve` (Mission Control has 443, Uptime Kuma 3443) |
| Network | its own Docker network, `jellyfin_jellyfin`; not host networking |
| User | `1000:1000`, every capability dropped, `no-new-privileges`, no Docker socket |
| Settings | volume `jellyfin_jellyfin-config` (users, watch history, library database, artwork) |
| Cache | volume `jellyfin_jellyfin-cache` (thumbnails, transcodes in progress; rebuilt if lost) |
| Media | your folder, mounted read-only at `/media`: Jellyfin can never change or delete a file in it |
| Intel GPU | `/dev/dri/renderD128` passed in as a device with its group when present (`compose.intel-gpu.yml`), never privileged |

## Before you start

1. Pick the media folder, for example `/srv/media` with `films`, `series` and `music` inside. It must be readable by
   user 1000 (on Ubuntu that is normally your own account: check with `id -nu 1000`). A folder that is world-readable
   (`ls -ld` shows `r-x` in the last three places) is fine. `install.sh` refuses `/`, a folder that is or holds a home
   folder, a hidden folder (such as `.ssh`), system folders (all of `/var` included), a folder that is, holds or sits
   inside Docker's data, and broad roots such as `/srv` or `/mnt` on their own. A folder inside your home, such as
   `/home/<you>/Videos`, is fine.
2. Check Docker Engine is 28.0 or newer: `sudo docker version --format '{{.Server.Version}}'`. Older engines let
   another device on the home network reach a port bound to 127.0.0.1 (Mission Control's too), so `install.sh` refuses
   them. Leave the daemon's `allow-direct-routing` option and the `DOCKER_INSECURE_NO_IPTABLES_RAW` setting off: either
   switches that protection off again, and `install.sh` cannot see them. If the Lenovo ever uses firewalld (Ubuntu uses
   ufw by default), use 28.3.3 or newer.
3. Optional, for hardware transcoding: check the GPU device is there with `ls -l /dev/dri/`. You should see
   `renderD128` owned by the `render` group. If it is missing, Jellyfin still works and transcodes in software.

## Install (owner, once)

1. Connect to the Lenovo with a tunnel for the first setup: `ssh -L 8096:127.0.0.1:8096 <lenovo>`.
2. From the repository folder there, run
   `sudo JELLYFIN_MEDIA_DIR=/srv/media deploy/homelab/jellyfin/install.sh`. Nothing is published yet.
3. On the desktop, open `http://localhost:8096` (it goes through the tunnel) and finish the setup wizard: create your
   admin account with a strong password and add a library for each folder under `/media`. Do it straight away: until
   the wizard is finished, whoever reaches the page first could take the server over. That includes any program on the
   Lenovo itself, Mission Control's agents among them, which is also why it is not published before.
4. In **Dashboard > Users**, open your account and tick **Hide this user from login screens**, so the sign-in page
   does not list account names.
5. Run `sudo deploy/homelab/jellyfin/install.sh --serve` to publish it to your tailnet at `https://<lenovo>:8920`.
6. In your tailnet access rules (grants), limit port 8920 on the Lenovo to your own devices.
7. In Uptime Kuma, add a monitor: **HTTP(s) - Keyword**, `http://127.0.0.1:8096/health`, keyword `Healthy`, every 60 s.
   Kuma shares the Lenovo's network, so it reaches Jellyfin's loopback port directly.

The media folder is remembered (in `/etc/homelab-jellyfin/media-dir`, root only), so later runs need no
`JELLYFIN_MEDIA_DIR`. To change it, run again with the new one; the script says it is changing it.

### Hardware transcoding

If `install.sh` reports `Intel GPU: usable by Jellyfin's user; VA-API lists N profiles`, turn it on in
**Dashboard > Playback > Transcoding**: hardware acceleration **Intel QuickSync (QSV)** (or **VA-API** if QSV fails),
device `/dev/dri/renderD128`, then tick the codecs the measurements below show working. Leave **Enable hardware
encoding** on. Do not tick low-power encoding until it is measured: it needs firmware that not every Intel chip loads.

### What `install.sh` does

Without `--serve` it:

1. refuses to run without `sudo`, with an unknown or extra option, if Docker does not answer or is older than 28.0, or
   if a program other than Jellyfin already holds port 8096;
2. refuses a media folder that is missing, not a full path, hidden, a system folder, a home folder or one holding
   homes, Docker's data, or a broad root (links are followed first, so a link to `/etc` or a linked `/home` is caught);
3. looks at `/dev/dri/renderD128` (read-only) and adds `compose.intel-gpu.yml` only if it is a device owned by a
   group other than root;
4. starts the pinned image, pulling it only if it is missing, and waits up to 3 minutes for `/health` to answer;
5. checks Docker publishes only `127.0.0.1:8096`, every listener on port 8096 (IPv4 and IPv6) is loopback, and it is
   attached to its own network and no other, shared with no other container (running or stopped);
6. checks it is not privileged, has every capability dropped and none added, has `no-new-privileges` set to true, has
   no device but the render device (and that only with the GPU), has exactly three mounts (settings, cache, media: so
   no Docker socket under any path), runs as a non-root user, and has the right media folder mounted read-only and
   unwritable. If any check in this step or the one before fails, it takes the container down (never the volumes),
   even one that existed before, because running it again may just have recreated it from a changed file; it checks
   the container really went: if it cannot be removed it is stopped, and if it cannot be stopped the script says so;
7. checks it runs the pinned digest, restarts after a reboot (`unless-stopped`), has its settings on the expected
   volume, can write its settings and cache, and can read the media folder;
8. reports whether the GPU is usable by Jellyfin's user and how many VA-API profiles it lists (reported, not required);
9. records the verified settings volume and media folder in `/etc/homelab-jellyfin/` (root only);
10. reports whether the setup wizard is finished.

With `--serve` it also:

1. refuses while the setup wizard is not finished, or if Tailscale's setup cannot be read. If the check cannot tell and you have finished it, run
   `install.sh --serve --admin-account-exists`. That flag is your confirmation: no agent may pass it for you. It never
   overrides Jellyfin itself saying the wizard is still open;
2. refuses while Funnel (public access) is on anywhere on the machine, and withdraws Jellyfin's address if it was
   already published;
3. refuses if port 8920 on Tailscale Serve already carries anything else, and changes nothing if it already carries
   Jellyfin;
4. saves the current Serve setup to `/var/backups/homelab-jellyfin/tailscale-serve-before-<time>.json` (root only),
   then publishes with `tailscale serve --bg --https=8920`, which adds one address and leaves the others alone;
5. withdraws that address again and stops if Funnel has been switched on meanwhile, or if the setup cannot be read
   back to check;
6. stops if anything published before is missing afterwards: each address (host and port, such as Mission Control's on
   443 and Kuma's on 3443), each port, each raw TCP forward, and each path with its target; and checks Jellyfin's own
   address is there.

It is safe to run again: an existing install is re-checked, not recreated. If a check fails on a first install, it
removes only the container and network it created; the volumes are always kept, and an install that existed before is
never removed except when it is exposed beyond loopback, off its own network, or fails a privilege or mount check. It never resets Tailscale Serve, uses
Funnel, opens a router port, writes to the media folder, or touches DNS, the firewall, or any other container, network
or volume.

## Resource expectations

These are estimates from how Jellyfin usually behaves, **not measurements** on the Lenovo. The limits in `compose.yml`
are a ceiling, not a reservation.

| | Expected | Limit |
|---|---|---|
| Memory | about 250-500 MB idle; more during a library scan | 2 GB (`mem_limit`) |
| CPU | near zero idle; a library scan or a software transcode can use both CPUs it is allowed | 2 CPUs (`cpus`) |
| Processes | well under a hundred threads | 512 (`pids_limit`) |
| Settings volume | tens of MB at first, growing with artwork and thumbnails (can reach several GB for a large library) | none |
| Cache volume | grows during transcodes (a few GB for a long film); Jellyfin cleans old transcodes | none |
| Logs | Docker's log at most 30 MB (3 x 10 MB); Jellyfin's own logs in the settings volume, rotated by Jellyfin | |

With the Intel GPU in use, a 1080p transcode should cost a small share of one CPU; in software it can take both
allowed CPUs, and two software transcodes at once may stutter. Direct play (no transcode) costs almost nothing.

## Measurements to take after install

Record each result, with the date, wherever the homelab's measurements are kept. Until then every row is NOT MEASURED.

| What | How | Result |
|---|---|---|
| Health | `curl -s http://127.0.0.1:8096/health` answers `Healthy` | NOT MEASURED |
| Not on the LAN | from another device on the home network (not the tailnet), `http://<lenovo LAN address>:8096` must fail | NOT MEASURED |
| Tailnet only | from a tailnet device, `https://<lenovo>:8920` signs in; with Tailscale off on that device it must fail | NOT MEASURED |
| Idle use | `sudo docker stats --no-stream jellyfin-jellyfin-1` a few minutes after start | NOT MEASURED |
| Library scan | the same during the first scan, and how long the scan took | NOT MEASURED |
| VA-API | `sudo docker exec jellyfin-jellyfin-1 /usr/lib/jellyfin-ffmpeg/vainfo --display drm --device /dev/dri/renderD128` lists the H.264, HEVC (and AV1 if the chip has it) profiles | NOT MEASURED |
| Hardware transcode | play a file at a lower quality to force a transcode; **Dashboard** shows the session as transcoding with hardware, and `docker stats` CPU stays low | NOT MEASURED |
| Software transcode | the same with hardware acceleration off, to know the fallback cost | NOT MEASURED |
| Volume sizes | `sudo docker system df -v \| grep jellyfin` | NOT MEASURED |
| After a reboot | `sudo reboot`, then Jellyfin answers again without being started by hand | NOT MEASURED |
| Backup and restore | the rehearsal under "Restore" below | NOT MEASURED |

## Stop, back up or roll back

`install.sh --stop` stops the container and keeps it, its settings and its cache. It works even when the record in
`/etc/homelab-jellyfin/` is missing or disagrees with the container, and prints the backup command for the volume the
container actually uses. Running `install.sh` again starts it
with the same data. Removing the data is a separate, deliberate step, not offered here.

Only the settings volume is backed up: the cache rebuilds itself, and your media is your own files, which this does not
copy. Back up the media folder separately if it is not already. Stop Jellyfin first so its database is not mid-write,
then use the same backup script as Mission Control. The backup is checked (gzip and file count) and checksummed before
it is kept:

1. `sudo deploy/homelab/jellyfin/install.sh --stop`. It prints the backup command for the volume Jellyfin is on now,
   which is `jellyfin_jellyfin-config` unless you have restored. Run that command, not one from memory.
2. `sudo MC_DATA_VOLUME=jellyfin_jellyfin-config deploy/volume-backup.sh ~/jellyfin-backups` (the printed command)
3. `sudo deploy/homelab/jellyfin/install.sh`

The backups folder is readable by root only: list it with `sudo ls -l ~/jellyfin-backups`. With a large library the
backup can be several GB, mostly artwork.

## Restore

A restore goes into a NEW volume; the current one is never overwritten, so you can always go back to it.

1. `sudo deploy/homelab/jellyfin/install.sh --stop`
2. `sudo MC_DATA_VOLUME=<the volume step 1 named> deploy/volume-restore.sh ~/jellyfin-backups/<backup>.tgz jellyfin_jellyfin-restored`
   (that is `jellyfin_jellyfin-config` unless you have restored before; it checks the checksum, the archive and its paths first, refuses a volume name already in use, and hands the files
   to user 1000, which is Jellyfin's user). Ignore the "Next" steps it prints: those are Mission Control's.
3. `sudo JELLYFIN_CONFIG_VOLUME=jellyfin_jellyfin-restored deploy/homelab/jellyfin/install.sh` moves Jellyfin onto the
   restored copy and runs every check above. Before moving, it refuses a volume that does not exist (a typo), one that
   holds no Jellyfin settings (`config/system.xml` and `data/jellyfin.db`, so a half-finished restore), one that belongs
   to another Compose project, or one used by another container. Nothing changes when it refuses.
4. Open Jellyfin and check your account, libraries and watch history are there.

Once the checks pass, the volume Jellyfin is on is recorded in `/etc/homelab-jellyfin/config-volume` (root only). Later
runs, and `--stop`, use that volume, even if the container is removed or pruned. If the container and the record ever
disagree, `install.sh` stops and asks you to name the volume. To go back:
`sudo JELLYFIN_CONFIG_VOLUME=jellyfin_jellyfin-config deploy/homelab/jellyfin/install.sh`.

**Rehearse it once**, right after the first library scan: back up, restore into `jellyfin_jellyfin-rehearsal`, move
onto it, check your account and libraries are there, then go back to `jellyfin_jellyfin-config`. Remove the rehearsal
volume by hand later (`sudo docker volume rm jellyfin_jellyfin-rehearsal`) once you have seen it work.

## If a Serve address goes missing

`--serve` stops and names the address if one that was published before is gone afterwards. It does not try to repair
Tailscale itself. To put things back:

1. Look at what was there: `sudo cat /var/backups/homelab-jellyfin/tailscale-serve-before-<time>.json`, and what is
   there now: `tailscale serve status`.
2. Withdraw Jellyfin's address: `sudo tailscale serve --https=8920 off`.
3. Re-add the missing address the way it was first published: Mission Control with
   `sudo tailscale serve --bg http://127.0.0.1:8080`, Uptime Kuma with
   `sudo tailscale serve --bg --https=3443 http://127.0.0.1:3001`.
4. Check `tailscale serve status` matches the saved copy, then open Mission Control from another device.

## Known limits

- **Run for real once, on 10 December 2026, on a Windows test PC (Docker Desktop 29.10.1), not on the Lenovo.** From `compose.yml`, with a generated test video, a generated test login and a throwaway project and volumes. The pinned image (`jellyfin/jellyfin:12.4.20261026-211555@sha256:fea863d0cd9ec445985d9c75fc6ed64e38a1d2766cf0c250a33d553f4fc1b771`) started and went healthy as 1000:1000 with every capability dropped, `no-new-privileges`, restart `unless-stopped` and the port on 127.0.0.1 only. The wizard ran through its API (`StartupWizardCompleted` went to true), a library on the read-only media folder found the clip, a direct-play request returned the file's first bytes (HTTP 206, an MP4 header), a software transcode returned data, and after restarting the container the account, the library and the item were still there. Everything was removed afterwards. **Not run:** `install.sh` itself (it needs Linux, sudo and Tailscale), Tailscale Serve, and hardware transcoding (Docker Desktop has no `/dev/dri`, so `HardwareAccelerationType` stayed `none`; the Intel overlay was only checked to render with a made-up render group). Seen on 12.4: `/Users/AuthenticateByName` only answered when the `Authorization: MediaBrowser ...` header was used (the older `X-Emby-Authorization` header got HTTP 400), and the wizard flag was `/System/Info/Public`'s `StartupWizardCompleted`.
- Version 12.4 is the newest stable tag on Docker Hub on 7 December 2026. The settings layout the restore check relies
  on (`config/system.xml`, `data/jellyfin.db`) and the wizard flag (`StartupWizardCompleted` in
  `/System/Info/Public`) are Jellyfin's long-standing ones, but are not yet seen on 12.4 itself. If the wizard check
  cannot tell, `--serve` refuses until you confirm with `--admin-account-exists`; if the restore check ever refuses a
  good backup, nothing has changed and the original volume is still in use.
- Jellyfin sees every visitor as coming from Docker's network gateway, because the port is published through Docker
  and Tailscale Serve sits in front. So it treats everyone as "local" and its own per-address limits and logs show the
  gateway, not the device. The tailnet access rules are what limit who can reach it. Telling Jellyfin to trust the
  proxy's forwarded address (**Dashboard > Networking > Known proxies**) is possible later but not set up or tested.
- Only the HTTP port is published. Discovery on the home network (UDP 7359) and DLNA are not available, by design:
  apps connect by the tailnet address instead. Every device that plays from Jellyfin must be on the tailnet.
- It can reach the internet for artwork and film details. Its network is not internal, because Docker cannot publish
  a port from an internal network. Its own network keeps other containers away from it, not it away from the Lenovo's
  neighbours: if Jellyfin were ever compromised, it could reach whatever the Lenovo can reach, the home network and the
  tailnet included (as far as the tailnet access rules let the Lenovo), and any service on the Lenovo listening on an
  address other than 127.0.0.1.
- The cache volume has no size limit and sits on the same disk as Docker's other data, Mission Control's included. A
  long transcode can use several GB there until Jellyfin cleans it up; keep an eye on free space after the first
  transcodes (`df -h /var/lib/docker`).
- The media folder must be readable by user 1000. If your media belongs to another account, make it readable (for
  example a shared group, or `chmod o+rx` on folders and `o+r` on files) rather than changing the user in
  `compose.yml`: the restore script hands restored files to 1000.
- The GPU check passes only `renderD128`, the first GPU. A second GPU, or one that appears under another name, is not
  used. If the GPU is added or removed later, running `install.sh` again changes the container to match.
- The root filesystem is not set read-only: whether Jellyfin 12.4 runs that way has not been verified.
- The media folder is mounted read-only, and `install.sh` checks that at its top level. A disk mounted further inside
  it (for example `/srv/media/usb` as its own mount) is also read-only only with a 5.12 or newer kernel (Docker 25 or
  newer is already required), which has not been checked on the Lenovo. Keep other disks' mount points outside the
  media folder, or check with `sudo docker exec jellyfin-jellyfin-1 touch /media/usb/x` (it must fail).
- The Serve checks read `tailscale serve status --json` as text (no `jq` on the Lenovo). They are tested against
  stand-in JSON in the shape Tailscale writes today, not against a live Tailscale. A change to that format could make
  them miss something (Funnel, or a lost address), so after `--serve` read `tailscale serve status` yourself and check
  Mission Control, Kuma and Jellyfin are all listed and Funnel is off.
- `JELLYFIN_STATE_DIR`, `JELLYFIN_DRI_DIR` and `JELLYFIN_SERVE_BACKUP_DIR` exist so the tests can run without root.
  `sudo` does not pass them through unless you name them, so leave them unset.
- Hardware tone mapping (HDR to SDR) uses OpenCL on Intel, which needs the same render device and is included in the
  image, but it is not measured. Low-power encoding is left off until measured.
