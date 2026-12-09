# Moving Mission Control to new hardware

A checklist for moving the server from the Lenovo to another Ubuntu machine. It uses only the scripts that already
exist (`deploy/volume-backup.sh`, `deploy/volume-restore.sh`, `deploy/install-host.sh`). You run every step yourself;
Mission Control does none of it.

**Status: written, not rehearsed.** Rehearse it once on a spare machine before you rely on it, and record the
result at the end of this file. The old machine is never changed, so you can always go back to it.

## What has to move

| Thing | Where it lives | How it moves |
|---|---|---|
| Mission Control's data (database, backups, settings, collector and worker enrolments) | Docker volume `mission-control_mission-data` | Cold archive with `volume-backup.sh`, restored with `volume-restore.sh` |
| Your settings file | The file `MC_ENV_FILE` points at (mode 0600, outside the checkout) | Copy it privately |
| Integration credential files | The folder `MC_SECRETS_HOST_DIR` points at (0700, files 0600, owner UID 1000) | Copy it privately, keep the modes |
| Ozo's relay certificates | The folder `MC_OZO_TLS_HOST_DIR` points at | Copy it privately, keep the modes |
| The private address | Tailscale Serve on the old machine | Set up again on the new one |
| The Lenovo collector | systemd unit `mission-collector` and its private `collector.json` | Install again on the new machine |
| Homelab services (Uptime Kuma, Jellyfin and the rest) | Their own Docker volumes | The same backup script, one volume at a time |

Passphrases and passwords never go into the archive. Keep the backup passphrase in your password manager.

## 1. On the old machine: back up

1. Sign in, open **Backups**, take an encrypted backup and verify it. The maintenance report at the top should show
   nothing that needs action.
2. Stop the service so the database is quiet: `docker compose -p mission-control stop`.
3. Take a cold archive of the volume: `deploy/volume-backup.sh ~/mc-move`. It writes a `.tgz` and its `.sha256`
   beside it, and refuses to run while the service is up.
4. For each homelab service you want to keep, stop it and run the same script with its volume, for example
   `MC_DATA_VOLUME=<kuma volume> deploy/volume-backup.sh ~/mc-move`. `docker volume ls` lists the names.
5. Start the service again if the old machine should keep running until the switch:
   `MC_ENV_FILE=<your env file> deploy/install-host.sh`.

## 2. Copy to the new machine

Copy `~/mc-move` (archives and checksum files), your env file, and the credential and certificate folders to the new
machine over Tailscale (for example `scp`), into folders only you can read. Do not use a cloud drive or email.

## 3. On the new machine: restore and start

1. Install Docker and the Compose plugin, and unpack the **same release** the old machine ran (check `SHA256SUMS`).
2. Restore the data into a new volume. The script checks the checksum and refuses a damaged archive:
   `deploy/volume-restore.sh ~/mc-move/<archive>.tgz mission-data-moved`.
3. Add `MC_DATA_VOLUME=mission-data-moved` to your env file, and set `MC_SECRETS_HOST_DIR` and
   `MC_OZO_TLS_HOST_DIR` to the copied folders if you use them.
4. Decide the address (next section), then run `MC_ENV_FILE=<your env file> deploy/install-host.sh`. Use
   `MC_DRY_RUN=1` first to see the settings it will use.
5. Publish it on your tailnet with `tailscale serve`, as on the old machine. Never with Funnel or port forwarding.

## 4. The address

Every client knows Mission Control by its address: the Windows desktop worker, the collectors, the tablet's kiosk,
the desktop companion and any bookmarks.

- **Keep the same address (simplest).** Turn the old machine off, remove it from the tailnet or rename it, then give
  the new machine the old machine's name in the Tailscale admin console. The MagicDNS name and `MC_PUBLIC_ORIGIN`
  stay the same, so nothing else changes.
- **Use a new address.** Set the new `MC_PUBLIC_ORIGIN`, then point each client at it: enrol the desktop worker again with
  `--server <new address>` (docs/DESKTOP-WORKER.md), update each collector's `collector.json`, the tablet's bookmark and the companion. Sign-in cookies do not carry over, so
  everyone signs in again.

## 5. The collector on the new machine

Install the Ubuntu collector there (`docs/INSTALL-UBUNTU.md`). You can reuse the old machine's `collector.json`, since
its enrolment came across in the database, or enrol a new collector and revoke the old one on the Devices page. The
second is cleaner if the old machine will stay on the network.

## 6. Check

- Settings: **System readiness** and the capability register look as they did.
- Backups: the maintenance report; take and verify a fresh backup on the new machine.
- Notifications: within a few minutes the health watch shows "Resolved" for anything that was only missing during the
  move. A "No reading from the Lenovo" notice means the collector is not reporting yet.
- The kiosk's Services panel shows each service's state.

Leave the old machine off but intact for at least a week before you wipe it.

## Rehearsal record

Not rehearsed yet.
