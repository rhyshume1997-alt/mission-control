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

## Encrypted backups and key recovery

`deploy/volume-backup.sh` can encrypt a backup as it is made. Set one of these (never on a command line):

- `MC_BACKUP_PASSPHRASE_FILE=<path>`: a regular file, mode 600 or 400, first line is the passphrase (12 characters or more). It must not sit
  in the backup folder (the script refuses) and should live on a different device or in your password manager's export.
- `MC_BACKUP_PASSPHRASE=<text>`: an environment variable, for unattended runs where the file is awkward.
- `MC_BACKUP_ENCRYPT=required` makes the script refuse to write an unencrypted backup.

The result is `<name>.tgz.enc` plus its `.sha256`. How it is made: `tar` streams straight into encryption, so no unencrypted archive ever
exists on disk (not even a `.partial` file). AES-256-CBC with a key from PBKDF2-SHA256 (600000 rounds, random salt), then an HMAC-SHA256
tag (separate derived key) over the whole file. Restore checks that tag before it decrypts, lists or extracts anything, so a changed
file or a wrong passphrase fails with "authentication failed" and nothing is written. Restore still only ever goes into a NEW volume
(`deploy/volume-restore.sh <backup.tgz.enc> <new-volume-name>`), and `companion-host.key` and `companion-revoked` are still left out.

Limits, stated plainly: the passphrase is the only key. Lose it and the backups cannot be read by anyone, including us. The HMAC
stops tampering without the passphrase; someone who knows the passphrase can make a valid file. Existing backups are never deleted or
re-encrypted by these scripts.

### Restore reads one copy, and its state is kept outside the data

A restore first copies the encrypted file into a private (0700) temporary folder, and the checksum, the HMAC tag, the listing and the extraction all read **that
copy**; the original is never opened again. If someone swaps the original after it was authenticated, the swapped bytes are never decrypted or restored (a test swaps
it mid-run to prove this). The temporary folder is removed on success, on failure and on interruption. The same applies to `deploy/homelab/umami/restore-db.sh`.

Every restore into a new volume (`volume-restore.sh`, `restic-restore.sh`) also: takes a lock (one restore at a time); refuses if a Docker query fails (a failed
`docker volume ls` is never read as "it does not exist"); creates the volume itself with a per-operation label (`homelab.restore.op`), reads the label back and checks
the volume is empty before writing; and records the volume as `incomplete` in `/var/lib/homelab/restore-state/<volume>.state` (outside the data, so it cannot
collide with restored files), changing it to `complete` only as the very last step. **Every installer refuses a volume made by a restore that is not `complete`.** To
use a volume whose restore failed, inspect it, and remove it (`docker volume rm`) and restore again; do not edit the state file unless you have checked the contents yourself.

**Rollback with an older release's installer.** An older installer does not know about restore state. Before using one on a restored volume, run
`deploy/restore-check.sh <volume>` from the **current** release: it uses the current guard and exits non-zero unless the volume is complete. The state folder
must be a real directory owned by root and not writable by group or others, or every check refuses. Installers that check (all of them, in this release):
`install-host.sh` (Mission Control), `personal-cloud.sh` (Nextcloud, Immich, Paperless-ngx), Jellyfin, Uptime Kuma, n8n, AdGuard, SearXNG, Stirling PDF and Umami.

Supported OpenSSL: **3.0 or newer only.** Verified here with OpenSSL 3.0.22 (Linux, in the CI-equivalent container) and 4.1.0 (Git for Windows); an independent Node check
(PBKDF2-HMAC-SHA256, HMAC-SHA256 and AES-256-CBC from `node:crypto`, not OpenSSL) confirms the tag and the content of a backup made by it, as a permanent test, and
the Linux CI job runs the script tests on the runner's OpenSSL and prints its version. OpenSSL 1.1.1 is **refused**, not claimed: it and 3.x differ in whether `enc -salt -S`
writes the `Salted__` header, and creating on one and restoring on the other was not proved. LibreSSL (the macOS system `openssl`) is refused too. A backup made on 3.x
should be restored on 3.x.

### Key recovery procedure

1. Keep two copies of the passphrase, on two different devices, neither of them the machine being backed up, and neither inside a backup folder.
   Write down which backups were made with which passphrase (a passphrase change does not re-encrypt old files).
2. To rotate: make a new backup with the new passphrase and keep the old passphrase until the last old backup is no longer needed.
3. Check a backup is readable before you rely on it, with a throwaway restore:
   `MC_BACKUP_PASSPHRASE_FILE=<file> deploy/volume-restore.sh <backup.tgz.enc> rehearsal-copy`, look at the files, then remove only that
   `rehearsal-copy` volume by hand (`docker volume rm rehearsal-copy`).
4. If "authentication failed": try each passphrase you have recorded; confirm the `.sha256` matches (`sha256sum -c`); try the second copy of
   the backup. If every passphrase fails, the data in that backup is unrecoverable by design. Fall back to an older or unencrypted backup,
   or rebuild from the project files.
5. Rehearsed on a PC with real Docker: `bash scripts/rehearse-encrypted-backup.sh` (throwaway volumes only).

## Homelab service data, and versioned backups with restic

- **One service at a time, encrypted, cold:** `deploy/homelab/backup/homelab-backup.sh <service>` (encryption is required; uses the passphrase rules above) and
  `homelab-restore.sh <service> <backup.tgz.enc> <new-volume>`, which refuses any live service volume, any volume a variable points at, and any existing volume.
  Services and their volumes: `deploy/homelab/backup/volumes.tsv`. Umami uses its own `pg_dump` scripts.
- **Versioned and de-duplicated: restic** in a pinned container: `restic-backup.sh <repository-folder> <volume>...` (new snapshot each run; sources
  mounted read-only; password file kept outside the repository; **never deletes or prunes**), `restic-backup.sh --check <repository-folder>`, and
  `restic-restore.sh <repository-folder> <snapshot|latest> <source-volume> <new-volume>` (into a new, empty volume only). Retention (`forget`/`prune`) is
  deliberately not scripted: it is a separate decision, to be run by you with the repository's password.
- Rehearsals with real Docker on a PC, throwaway volumes only: `scripts/rehearse-encrypted-backup.sh` (15 checks) and `scripts/rehearse-restic-backup.sh` (16 checks).
- The restic repository password has the same key-recovery rule as above: lose it and the repository cannot be opened. Keep it apart from the repository.
- What is NOT backed up by these: Jellyfin's media folder and cache, container images, anything outside the named volumes, and hot (running) databases.
