# Install order for the homelab (nothing here has been run on the Lenovo)

Written 11 December 2026. This is the order to do things in, with the check that lets you move on. **Every step is OWNER APPROVAL REQUIRED**: no
agent installs anything on the Lenovo. Do one thing at a time; if a check fails, stop and roll that step back before going on. Install only the
services you actually want (phases 2 and 3 are pick-and-choose). The household VPN, subnet routing, the exit node and replacing anyone's DNS stay
**disabled** throughout (`NETWORK.md`).

## Phase 0: look before you touch anything

1. **SSH and Tailscale first.** From a second device on mobile data, prove you can `ssh` to the Lenovo over its Tailscale name (`NETWORK.md` section 4).
   Keep that session open while you work. If this does not work, do not continue.
2. **Inspect, read-only.** Run `deploy/homelab/inspect-lenovo.sh > ~/lenovo-inspection.txt` on the Lenovo and read the file. It changes nothing.
3. **Does it fit?** On a copy of that file: `deploy/homelab/check-fits.sh ~/lenovo-inspection.txt <service> ...` for everything you plan to run. It refuses above 80%
   of RAM or 85% of disk, counting the services together. If it says no, install fewer things or add RAM or disk; do not argue with it.
4. **A backup before the first change**, and a **restore proved**: `deploy/homelab/backup/homelab-backup.sh` for what exists, with the passphrase file kept *off* the backup
   folder (`docs/BACKUP-AND-RESTORE.md`, key recovery). Restore it into a **new** volume and look at it. A backup you have not restored is a hope.

## Phase 1: the base

1. **Backups and restic.** Set up `homelab-backup.sh` (encrypted cold copies) and `restic-backup.sh` (versioned copies, never pruned by these scripts). Run a backup
   and a restore into a fresh volume on something unimportant. Run `restic-backup.sh --check <repo>` once: opening the repository with the password proves the
   *password works*; only `--check` proves the *data is intact*. A restored volume is usable only when its state file under `/var/lib/homelab/restore-state/` says `complete`; every installer refuses one that does not.
2. **Uptime Kuma** (`deploy/homelab/uptime-kuma/`). Loopback, then Tailscale Serve. Add monitors for what exists so far.
3. **ntfy** (`deploy/homelab/ntfy/`): private, deny-all, categories and severity. **Leave the iOS relay off** (`upstream-base-url` stays commented out): turning it
   on is its own decision (it makes an outside call to wake the iPhone app). Test a notification to your own phone. Notifications carry no secrets and only link to
   pages that need you to sign in.
4. **The reviewed Mission Control release**, in this order: deploy the **Ozo containment hotfix first**, check it, and only **then** turn on delegation to agents. Do not
   enable delegation on a build without the hotfix.
5. **n8n** (`deploy/homelab/n8n/`), after Mission Control is on its reviewed release. Back up its key file with the volume: the data cannot be read without it.

## Phase 2: optional tools (one at a time; skip what you do not want)

- **SearXNG** (private search; no start-up fetches since the settings template was fixed).
- **Stirling PDF** (documents are processed in memory; nothing is stored; it needs its five documented capabilities).
- **Umami** (analytics). Its database backup is encrypted at the source (`umami/backup-db.sh` needs a passphrase file; no readable dump is written to disk).
- **Jellyfin**: start with a **test library** (a few files you do not mind), media mounted **read-only**. Check direct play first; only add the Intel overlay if
  `/dev/dri/renderD128` exists. Live TV only with sources you are licensed for (`docs/homelab/JELLYFIN-IPTV.md`). Add the real library last.
- **Home Assistant** (`deploy/homelab/home-assistant/`): electricity and gas on a tablet. Needs a smart meter that already shows in the Bright app. Make your
  account through SSH before `--serve`; the installer insists.

Each: install, read its README's checks, add a Kuma monitor, take a backup, then move on.

## Phase 3: personal cloud (one at a time, in this order, with an acceptance test each)

Use `deploy/homelab/personal-cloud.sh <service> personal up` (see `PERSONAL-CLOUD.md`); business data gets its own `business` instance. **No real documents or photos
go in until an isolated recovery test has passed**: back up the instance, restore it into a new volume (or a throwaway copy of the stack), start that, and see your test
data in it.

1. **Paperless-ngx.** Acceptance with a **test document** (not a real one): upload it, let OCR read it, find it by a word in its text (search), export it
   (the export volume), then restore the instance's volumes into new ones and find the same document there.
2. **Nextcloud.** Acceptance: sign in, upload a test file, sync it from one device and see it arrive on another, delete it, then restore from backup and find it back.
   Run the two `occ` commands that switch off External storage and the app store.
3. **Immich** (machine learning stays **off**). Acceptance with a test **photo and a test video**: upload both, play the video, check the machine-learning setting
   really is off in the admin page (the keys in `immich-config.json` were not confirmed on a running server, so look), then restore and see both again.

## Phase 4: AdGuard Home, last

AdGuard changes how names resolve, so it goes last. Stage 1 is **loopback only** on the Lenovo (`dig @127.0.0.1 example.com`); no other device is affected. Then one device by
hand over Tailscale, as in `NETWORK.md` 6.3 and `deploy/homelab/adguard/INTEGRATION-CHECKLIST.md`. **Household-wide DNS is not part of this plan** (it conflicts with the rule that AdGuard
never listens on the LAN address, and needs its own reviewed design).

## Between every step

SSH over Tailscale still works from your second device; Kuma shows everything green; the backup from the last step restores. If any of those is not true, you go back, not forward.
