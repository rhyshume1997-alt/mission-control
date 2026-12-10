# Backup and restore

Two kinds of backup, for two jobs. Both already exist; this page puts them in one place and adds a real restore into a
separate folder. Background and design: [RECOVERY-V0.9.md](RECOVERY-V0.9.md).

| Kind | Made by | Holds | Use it for |
|---|---|---|---|
| Encrypted backup (`bk-….bak`) | Backups page (`/storage`, under Machines), **Create backup** with a passphrase | The whole database, AES-256-GCM with an scrypt key | Everyday safety, copies to another device |
| Cold volume backup (`mission-data-….tgz`) | `deploy/volume-backup.sh` with the service stopped | The whole data volume | Before every upgrade, for rollback |

## The passphrase

- At least 12 characters. Keep it in your password manager. Mission Control never stores it.
- Type it only into Mission Control's own page, or at the hidden prompt of `scripts/restore-backup.mjs` on the server.
- Never paste it into an AI chat, a ticket, an email or a commit. No agent needs it; none is ever given it.
- The restore script refuses it on the command line or as an environment value (those end up in shell history,
  process lists and logs). For unattended use, put it in a file only you can read (`chmod 600`) and name the file with
  `MC_BACKUP_PASSPHRASE_FILE`. Delete that file afterwards.

## Restore into a separate folder (proves the backup works; changes nothing)

On the Lenovo, Node runs only inside Docker, so use the pinned helper image with the release checkout mounted read-only.

```bash
# 1. Copy the backup out of the volume (read-only mount), into a folder only you can read.
mkdir -p ~/mc-restore && chmod 700 ~/mc-restore
sudo docker run --rm -v mission-control_mission-data:/data:ro -v ~/mc-restore:/out node:22.23.5-bookworm-slim \
  cp /data/backups/<bk-id>.bak /out/

# 2. Restore it into a NEW folder. You are asked for the passphrase; it is not shown.
sudo docker run --rm -it -v "$PWD":/app:ro -v ~/mc-restore:/work -w /app node:22.23.5-bookworm-slim \
  node scripts/restore-backup.mjs /work/<bk-id>.bak /work/restored-1
```

The script checks the passphrase, writes `mission.sqlite` into the new folder only (it refuses a folder that already
exists), runs SQLite's integrity check, and prints the migrations and row counts (users, chats, messages, memories,
imports, executions, agent tasks). Compare them with the live server. The live data is never touched.

## Use a restored copy (recovery)

1. Stop the service: `docker compose -p mission-control stop`.
2. Make a cold backup of the current volume first (`deploy/volume-backup.sh`), even if it is damaged.
3. Create a new volume from the restored folder, or restore a cold backup with `deploy/volume-restore.sh <file.tgz>
   <new-volume>`. Neither overwrites the current volume.
4. Set `MC_DATA_VOLUME=<new-volume>` in your environment file and run `deploy/install-host.sh`.
5. Sign in, check the dashboard, chats and the Execution Centre, then record an incident with what happened.

Companion credentials (the desktop companion's interactive tokens) are bound to the machine by `companion-host.key` in
the data volume. Neither kind of backup holds that file: the encrypted backup is the database only, and the cold backup
leaves it out on purpose, together with `companion-revoked`, the list of revoked and rotated secrets. After restoring
into a new volume, revoke the old companion credentials on the Agents page and issue new ones. Rolling back on the same
machine, you may copy **both** `companion-host.key` and `companion-revoked` from the current volume into the new one
yourself to keep them working: the list is what stops a credential you revoked after the backup from working again with
the older database. A key without its list is not used (nothing is issued or accepted), so copy both or neither. Never
copy them to another machine: that machine would then accept the tokens.

## Upgrades and rollback

Before an upgrade: stop the service, run `deploy/volume-backup.sh`, copy the `.tgz` and its `.sha256` to a second device,
then upgrade. This cold backup is the only pre-migration copy: the host does not make one itself. On start, the host runs
every pending migration in one `begin immediate` transaction and rolls the whole set back on any error, so a failed
upgrade leaves the database exactly as it was (tested against a populated schema-0026 database with a forced failure
part-way, `src/lib/mission/host/migration-upgrade.test.ts`). An older release does not work on a database a newer one has migrated: it reports "Database has unsupported
migrations", every request fails and the database is left untouched (tested; also in `d4b4cc5`), so rollback always means the pre-upgrade backup. To roll
back, restore the
pre-upgrade backup into a new volume (step 3 above) and run the **old** release's `install-host.sh`. The upgraded volume
is left intact until you remove it by hand.

## Evidence

| Check | Result |
|---|---|
| Unit tests (`src/lib/mission/resilience/restore.test.ts`) | An encrypted backup restores and reports its contents; a wrong or missing passphrase writes nothing; an existing folder is refused; a non-database is refused |
| Live rehearsal, desktop dev server, 6 December 2026 | Encrypted backup `bk-2e8ba1969fd9` (2,154,545 bytes) made from the Resilience API with a throwaway test passphrase. Restored with the script into a new folder: integrity ok, 22 migrations, and every count matched the live database (1 user, 32 chats, 71 messages, 17 executions, 41 agent tasks). The file's SHA-256 matched the server's record. A second app instance started on the restored folder and its health check answered `ok`. An existing folder was refused |
| Same rehearsal on the Lenovo | **Not run.** Needs `sudo` for Docker on the Lenovo and the owner's own passphrase, typed there |
