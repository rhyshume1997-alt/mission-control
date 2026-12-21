# Stirling PDF

Private PDF tools on the Lenovo (merge, split, rotate, compress, convert images, add or remove pages, redact), so
documents never go to a website's server. Reached only from your own devices through the tailnet.

**Status: prepared and tested here with stand-in commands, not yet installed.** It has also been run once for real on a Windows test PC's Docker Desktop, not on the Lenovo (see "Known limits"). Installing needs `sudo` on the Lenovo, so
only the owner can do it. Nothing in this folder has run on the Lenovo, and the install script has run for real only on a Windows test PC ("Known limits").

## What it is

| | |
|---|---|
| Image | `stirlingtools/stirling-pdf:3.5.0-ultra-lite`, pinned by digest in `compose.yml` |
| Address on the Lenovo | `http://127.0.0.1:8081` (container port 8080), loopback only |
| Address on the tailnet | `https://<lenovo>:9443` after `--serve` (Mission Control 443, Kuma 3443, Jellyfin 8920, n8n 5443, AdGuard 4443, Umami 6443, SearXNG 7443) |
| Network | its own Docker network, `stirling-pdf_stirling-pdf`; not host networking |
| Uploads | memory-backed, size-bounded temporary folders (`/tmp` 192 MB, `/storage` 64 MB and others small): they never reach the Lenovo's disk and vanish when the container stops |
| Data | volume `stirling-pdf_configs`: Stirling's settings only (a few MB) |
| Accounts and secrets | none. It keeps no accounts, no database and no keys; the tailnet is its only gate |
| Calls home | the analytics and metrics settings are switched off (see "Known limits" for how that is checked) |

Why the **ultra-lite** image: it is the smallest official variant (Java and the core PDF tools only), which suits a 7 GB
server that also runs Mission Control, Kuma and Jellyfin. The price: **no OCR and no LibreOffice-based conversions** (Word,
Excel and PowerPoint to PDF). If you need those, switch to the `3.5.0` image: a reviewed change that also raises the memory
limit, and, because that image has a login module, one that needs an admin-account step in this README.

Why 8081 and 9443: 8080 is Mission Control's; 9443 is free on Serve and is not one of the three ports Funnel can use (443,
8443, 10000).

### A different privilege model from the other services

Stirling's own start script **must begin as root** (it writes helper links into `/usr/local/bin`, hands folders to a runtime
user, then drops privileges with `setpriv`). It does not run as an arbitrary unprivileged user. So, unlike n8n or Umami:

- the container is given back exactly five capabilities after `cap_drop: ALL`: `CHOWN`, `FOWNER`, `DAC_READ_SEARCH`, `SETUID`,
  `SETGID`, which the script uses and no others; `no-new-privileges` stays on;
- the root filesystem is **not** read-only;
- the Java process that does all the real work runs as `PUID`/`PGID` **10063**, an id that is no account on the Lenovo, and
  `install.sh` proves it (`docker top`: every Java process must be uid 10063) and stops it if not.

This was worked out from the image's own start script (`/scripts/init-without-ocr.sh`), read from the registry on 7 December
2026, not from a run. Nothing is bind-mounted from the host, there is no Docker socket, and the five capabilities are held
only by the short-lived start script, not by the Java process.

## Before you start

1. Docker Engine 28.0 or newer (`sudo docker version --format '{{.Server.Version}}'`); `install.sh` refuses older engines.
   `python3` must be installed (it is on Ubuntu Server).
2. Free memory: the container may use up to 1.5 GB while it works on large files (idle it should sit near 300-500 MB).
   Check `free -h` first. Jellyfin is paused, so there is room; if Jellyfin is running, a large conversion could be killed
   by the limit (it restarts; the work is lost).

## Install (owner, once)

1. From the repository folder on the Lenovo: `sudo deploy/homelab/stirling-pdf/install.sh`. Nothing is published yet.
2. To try it first, `ssh -L 8081:127.0.0.1:8081 <lenovo>`, then open `http://localhost:8081`, and run a PDF through one tool.
3. `sudo deploy/homelab/stirling-pdf/install.sh --serve` publishes it at `https://<lenovo>:9443`.
4. In your tailnet access rules (grants), limit port 9443 on the Lenovo to your own devices. **Do this:** with no login it
   has no other protection.
5. In Uptime Kuma add the monitor below.
6. Run the "Measurements" below, the telemetry one especially.

There is no account to create; nothing here ever creates one.

### What `install.sh` does

Without `--serve` it:

1. refuses without `sudo`, with an unknown option, while another run holds the lock, on a Docker older than 28.0, or if id
   10063 is an account or group on the machine;
2. validates `compose.yml` (`docker compose config -q`) before creating anything, pulls the pinned image only if missing,
   creates the network, volume and container, starts it;
3. reads `docker inspect` and checks: ownership label; published port exactly `127.0.0.1:8081`; one network, its own; not
   privileged; every capability dropped and exactly the five above added; `no-new-privileges`; no devices; the exact mounts
   (one volume, the memory-backed folders) with no Docker socket and no host path; limits and a log size set; restart
   policy; the running image is the pinned digest; every listener on port 8081 is loopback;
4. waits up to four minutes for `/api/v1/info/status`, then checks with `docker top` that the Java process runs as 10063.

A failed first install is removed (only the container and network that run created, found by label and recorded IDs; the
volume is kept). An install that existed before is **stopped**, never removed. Never `docker compose down`; nothing removes a
volume.

`--serve` works exactly as for Umami: Serve read as JSON, refused untouched if Funnel is on anywhere or port 9443 is in use,
the setup before saved to `/var/backups/homelab-stirling-pdf/`, one handler published, the result required to equal the old
setup plus that entry, and on failure only its own entry withdrawn. `--stop` stops only containers carrying its label.

## Uptime Kuma monitor (instructions, not applied)

**HTTP(s) - Keyword**, name `Stirling PDF`, URL `http://127.0.0.1:8081/api/v1/info/status`, keyword `UP`, interval 60 s,
retries 2. Optionally the same path on `https://<lenovo>.<tailnet>.ts.net:9443` every 5 minutes.

## Backup and restore

Nothing you create lives here: your PDFs are processed in memory and never stored. Only the settings volume has anything,
and it is recreated by the defaults. If you change Stirling's settings in its web page, back that volume up with the same
script as the other services, with the container stopped:

1. `sudo deploy/homelab/stirling-pdf/install.sh --stop`
2. `sudo MC_DATA_VOLUME=stirling-pdf_configs deploy/volume-backup.sh ~/stirling-backups`
3. `sudo deploy/homelab/stirling-pdf/install.sh`

**Restore:** `sudo deploy/homelab/stirling-pdf/install.sh --stop`, then
`sudo MC_RESTORE_OWNER=10063:10063 MC_DATA_VOLUME=stirling-pdf_configs deploy/volume-restore.sh ~/stirling-backups/<backup>.tgz stirling-pdf_configs_restored`
(it restores into a NEW volume and never overwrites). Stirling's start script re-owns the folder when it starts. To use the
restored volume, change the volume `name:` in `compose.yml` in a reviewed change, or simply copy the one setting you need by
hand: the file is small and readable.

## Upgrade

A reviewed change to `compose.yml`, never automatic: pick a newer tag from Docker Hub (`stirlingtools/stirling-pdf`), read its
digest from the registry, change both on the image line, read the release notes (settings and environment names change between
major versions), review the diff, run `install.sh`, and repeat the telemetry measurement below.

## Removal (keeping data)

`sudo deploy/homelab/stirling-pdf/install.sh --stop`, then withdraw the address with `sudo tailscale serve --https=9443 off`
(only that port). To remove the container and network: `sudo docker rm stirling-pdf && sudo docker network rm stirling-pdf_stirling-pdf`.
The settings volume `stirling-pdf_configs` stays; nothing here deletes it.

## Resource expectations

Estimates, **not measurements** (about 5.5 GB free when this was written). The limits are a ceiling, not a reservation.

| | Expected | Limit |
|---|---|---|
| Memory | 300-500 MB idle (a Java program); more while a large file is processed. The memory-backed upload folders count against the limit | 1.5 GB (`mem_limit`) |
| CPU | near zero idle; bursts while a tool runs | 1.5 CPUs |
| Processes | well under 100 | 512 |
| Storage | settings volume a few MB; uploads use memory only | `/tmp` 192 MB, `/storage` 64 MB, others 16-32 MB |
| Logs | at most 30 MB (3 x 10 MB) | |

Largest file: a PDF bigger than about 150 MB may fail because the upload folder is bounded; raise `size=` on `/tmp` and
`mem_limit` together in a reviewed change if you need that.

## Measurements to take after install

| What | How | Result |
|---|---|---|
| Starts | `sudo docker ps` healthy; `sudo docker logs stirling-pdf` shows no abort in the start script | NOT MEASURED |
| Java user | `install.sh` prints it; also `sudo docker top stirling-pdf -eo pid,uid,args` | NOT MEASURED |
| **No telemetry** | `sudo docker logs stirling-pdf` shows no analytics or update-check calls; for proof, while using the tools list the container's outgoing connections with `sudo nsenter -t $(sudo docker inspect -f '{{.State.Pid}}' stirling-pdf) -n ss -tn`: only your own browser's connection should appear, nothing to the project's servers | NOT MEASURED |
| Not on the LAN | from another LAN device, `http://<lenovo LAN address>:8081` must fail | NOT MEASURED |
| Tailnet only | from a tailnet device `https://<lenovo>:9443` works; with Tailscale off it must fail | NOT MEASURED |
| A real file | merge two PDFs and compress one; the result opens | NOT MEASURED |
| Uploads stay in memory | `sudo docker exec stirling-pdf df -h /tmp /storage` shows `tmpfs`; the Lenovo's disk use does not change | NOT MEASURED |
| Idle and busy use | `sudo docker stats --no-stream stirling-pdf` idle, and during a large compression | NOT MEASURED |
| After a reboot | `sudo reboot`, then it answers again without being started by hand | NOT MEASURED |

## Known limits

- **Run for real once, on 10 December 2026, on a Windows test PC (Docker Desktop 29.10.1), not on the Lenovo.** From `compose.yml`. The pinned image (`stirlingtools/stirling-pdf:3.5.0-ultra-lite@sha256:352d0e8cbaca82ac59989875456935a33a554882f15466b5d6f93142ff9b0043`) went healthy with every capability dropped except the five listed in `compose.yml` (CHOWN, FOWNER, DAC_READ_SEARCH, SETUID, SETGID), `no-new-privileges`, restart `unless-stopped` and the port on 127.0.0.1 only; the page answered 200, `/api/v1/info/status` said `UP`, a generated two-page PDF was rotated through `/api/v1/general/rotate-pdf` (HTTP 200, a PDF back), and it was healthy again after restarting the container. The root filesystem is not read-only (the file says why). The outbound-telemetry measurement was **not** made. Everything was removed afterwards. **Not run then:** `install.sh`, Tailscale Serve. **21 December 2026:** `install.sh` itself ran to the end on that PC, as root in a throwaway Linux container (`ss` was a small stand-in and the state folder was not `/etc`). That first real run showed two faults, now fixed: its mounts check did not see memory-backed folders, and `docker top` needs a `pid` column. Everything was removed afterwards; `--serve` and the Lenovo itself are still not run.
- **Telemetry names are unverified.** `SYSTEM_ENABLEANALYTICS`, `METRICS_ENABLED`, `DISABLE_ADDITIONAL_FEATURES` and
  `SECURITY_ENABLELOGIN` are the names in Stirling's documentation; whether 3.5.0-ultra-lite honours each was not seen. The
  container is not cut off from the internet (a Docker network that can publish a port cannot be made internal), so the
  measurement above is the real proof. If it shows outbound calls, the fix is a reviewed change (a firewall rule for the
  container, or an image without the feature).
- **The start script's behaviour as a non-root runtime user, and its five capabilities, were read from the script,
  not seen.** If the first start aborts, `install.sh` removes what it created and prints the logs. The set of capabilities
  could be too small for some step (for example changing a mounted folder's owner); that would show in the logs as a
  permission message and is fixed by a reviewed change, not by adding capabilities ad hoc.
- No login: anyone on a tailnet device the access rules allow can use it. Documents are processed in memory and not
  stored, but they pass through the container. A tool that fetches a web page and turns it into a PDF could reach other
  addresses the Lenovo can reach (the home network); it is Stirling's own feature and was not disabled here.
- No OCR or Office conversions (ultra-lite).
- The Serve checks need `python3`, and require Serve's JSON to equal the previous setup plus the one entry; a Tailscale
  that adds fields to its own output makes the check fail safe (it withdraws its own entry and says why).
- The stand-in tests run on Windows and cannot prove Linux permissions or a real Stirling. `HOMELAB_STATE_DIR`,
  `HOMELAB_LOCK_DIR` and `HOMELAB_SERVE_BACKUP_DIR` exist for the tests; leave them unset.
