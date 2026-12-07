# Uptime Kuma

Watches whether the homelab's services answer, and keeps the history. It is the first source Sys will report from:
until it runs, Sys shows as not connected.

**Status: prepared and tested here with stand-in commands, not yet installed.** Installing needs `sudo` on the
Lenovo, so only the owner can do it.

## Install (owner, once)

1. Connect to the Lenovo with a tunnel for the first setup: `ssh -L 3001:127.0.0.1:3001 <lenovo>`.
2. From the repository folder there, run `sudo deploy/homelab/uptime-kuma/install.sh`. Nothing is published yet.
3. On the desktop, open `http://localhost:3001` (it goes through the tunnel), choose **SQLite** and create your admin
   account. Until it exists, whoever reaches the page first could create it, which is why it is not published before.
4. Run `sudo deploy/homelab/uptime-kuma/install.sh --serve` to publish it to your tailnet at `https://<lenovo>:3443`.
5. In your tailnet access rules (grants), limit port 3443 on the Lenovo to your own devices.

`install.sh` without `--serve`:

1. refuses to run without `sudo`, or if a program other than Kuma already holds port 3001;
2. starts the pinned image (`louislam/uptime-kuma:2.5.13-slim-rootless`, digest in `compose.yml`), pulling it only if
   it is missing;
3. waits until it answers on `127.0.0.1:3001`;
4. checks every listener on port 3001, IPv4 and IPv6, is loopback, and stops it if not (even one that existed before);
5. checks the running image is the pinned digest, the restart policy is `unless-stopped` (so it returns after a reboot),
   no Docker socket is mounted, it runs as a non-root user, and it can write to its data volume;
6. reports whether an admin account exists yet.

With `--serve` it also:

1. refuses while no admin account exists. If the check cannot tell and you have created one, run
   `install.sh --serve --admin-account-exists`. That flag is your confirmation: no agent may pass it for you;
2. refuses if port 3443 on Tailscale Serve already carries anything else, and changes nothing if it already carries
   Kuma;
3. saves the current Serve setup to `/var/backups/uptime-kuma/tailscale-serve-before-<time>.json` (readable by root
   only), then publishes with `tailscale serve --bg --https=3443`, which adds one address and leaves the others alone;
4. withdraws that address again and stops if Funnel (public access) is on for the machine;
5. stops if any address that was published before (Mission Control's) is missing afterwards.

It is safe to run again: an existing install is re-checked, not recreated. If a check fails on a first install, it
removes only the container and network it created; the data volume is always kept, and an install that existed before
is never removed except when it listens beyond loopback. It never resets Tailscale Serve, uses Funnel, opens a router
port, or touches DNS, the firewall, or any other container, network or volume.

## Monitors to add first

| Name | Type | Address | Every |
|---|---|---|---|
| Mission Control | HTTP(s) - Keyword, keyword `"configured":true` | `http://127.0.0.1:8080/api/v1/health` | 60 s |
| Ollama on the desktop | TCP port | the desktop's tailnet name, port 11434 (only if it listens on the tailnet) | 60 s |
| Tailnet name for Mission Control | HTTP(s) | `https://homelab.tail2152e0.ts.net/api/v1/health` | 5 min |

Add Jellyfin and n8n when they are installed. Notifications are optional; none is set up by default, so nothing is sent
anywhere.

## How Sys reads it

Built and tested with fixtures; not yet connected to a live Kuma. The Lenovo's existing telemetry collector
(`mission-collector.service`) reads one status page from `127.0.0.1:3001` (the address is fixed in code, not taken from
configuration), checks the answer, counts the monitors itself and sends the result with its usual telemetry. Mission
Control checks every field again, recounts, and refuses a report whose counts disagree. No model counts anything, no
Kuma account is used, and nothing depends on the desktop being on. Qwen can be asked to interpret the figures; it never
fetches or counts them.

Each monitor is one of: online, offline, pending, maintenance, stale (no heartbeat within `staleAfterSec`, default
600 s), unknown (no readable heartbeat) or not monitored (named in `expect` but missing from the page). If Kuma does not
answer, answers with something else, or the Lenovo stops reporting for 3 minutes, Sys shows "Monitoring unavailable",
no figures, and the time of the last successful reading. Monitor names are shown as plain text only.

To switch it on, after Kuma is installed and the release with this change is deployed:

1. In Kuma, create a status page with the slug `homelab` and add the monitors above to it.
2. Add this to the collector's private settings, `/etc/mission-collector/collector.json` (edit with `sudo`):
   `"uptimeKuma": {"statusPage": "homelab", "expect": ["Mission Control", "Ollama on the desktop", "Tailnet name for Mission Control"]}`
3. Reinstall the collector so it gets `kuma.py`: `sudo deploy/install-ubuntu-collector.sh /etc/mission-collector/collector.json`.
4. Open the Office and select Sys: he lists each monitor within a minute. Stop one service on purpose and check that Sys
   shows it offline, then online again once it is back.

Kuma caches the status page for 5 minutes and the heartbeats for 1 minute, so a new monitor can take up to 5 minutes to
appear. A Kuma on the Lenovo cannot report the Lenovo itself being off; that needs a monitor somewhere else, later.

## Stop, back up or roll back

`install.sh --stop` stops and removes the container and keeps the data volume (`uptime-kuma_kuma-data`). Running
`install.sh` again brings it back with the same data. Removing the data is a separate, deliberate step, not offered here.

To back it up, stop it first so the database is not mid-write, then use the same backup script as Mission Control:

1. `sudo deploy/homelab/uptime-kuma/install.sh --stop`
2. `sudo MC_DATA_VOLUME=uptime-kuma_kuma-data deploy/volume-backup.sh`
3. `sudo deploy/homelab/uptime-kuma/install.sh`

## If a Serve address goes missing

`--serve` stops and names the address if one that was published before is gone afterwards. It does not try to repair
Tailscale itself. To put things back:

1. Look at what was there: `sudo cat /var/backups/uptime-kuma/tailscale-serve-before-<time>.json`, and what is there now:
   `tailscale serve status`.
2. Withdraw Kuma's address: `sudo tailscale serve --https=3443 off`.
3. Re-add Mission Control's address the way it was first published: `sudo tailscale serve --bg http://127.0.0.1:8080`.
4. Check `tailscale serve status` matches the saved copy, then open Mission Control from another device.

## Known limits

- Not run anywhere yet: the container start, the health answer and the user id are checked by `install.sh` when the
  owner runs it, and recorded then.
- Host networking is a deliberate exception for monitoring: Kuma shares the Lenovo's network so it can check
  loopback-only services such as Mission Control on `127.0.0.1:8080`. It is bound to `127.0.0.1` by
  `UPTIME_KUMA_HOST`, and `install.sh` checks that. Services added later (Jellyfin, n8n, AdGuard) get their own
  isolated networks.
- The admin-account check reads Kuma's own first-connection message; it is tested against stand-ins, not a live Kuma.
  If it cannot tell, `--serve` refuses until you confirm with `--admin-account-exists`.
- The root filesystem is not set read-only: whether Kuma 2.5 runs that way has not been verified.
- The slim image has no built-in browser, so "real browser" monitors are not available. Nothing planned needs them.
