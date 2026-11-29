# Owner checklist: install, verify, commission, upgrade, roll back

Everything is **off by default**. Nothing here connects an account, starts inference or changes any device except the commands you type. Do the steps in order and stop at the first one that does not give the expected result.

Marks: **[R]** rehearsed in a disposable environment before release (`npm run rehearse`); **[C]** checked by automated tests that render the Docker configuration and run the deployment scripts against a stand-in `docker` (`npm test`); **[D]** needs a Docker daemon and was **not** run (none was available to the release process); **[W]** Windows, written from the installer's source and not run on Windows.

## 0. Get the software
No downloadable release archive is published. Use **one** of these two routes. Both start from the exact commit recorded in the handover message and in `planning/MASTER-BUILD-STATUS.md` (the *validated SHA*).

### Route A: source checkout (recommended)
On the Lenovo, signed in to GitHub (for example `gh auth login`), with `git` installed:
```bash
git clone https://github.com/rhyshume1997-alt/mission-control.git
cd mission-control
git checkout --detach <validated-sha>
test "$(git rev-parse HEAD)" = "<validated-sha>" && git status --porcelain --untracked-files=no | wc -l   # prints 0
```
Expected: the last line prints `0`. If the `test` fails or the count is not `0`, stop. Do not install a checkout you cannot match to the validated SHA. `./deploy/install-host.sh` then builds the image inside Docker from this checkout **[D]**.

### Route B: build the archive yourself, then install from it
Run on any machine with Node 22 and GNU tar, from a clean checkout of the validated SHA (steps above):
```bash
npm ci
npm run build
node scripts/package-release.mjs v1.4.2
```
The version label is required; the script refuses to run without one, with a malformed one, or with uncommitted changes **[C]**. It writes `release/mission-control-v1.4.2.tar.gz` and `.tar.gz.sha256`, and records the label and commit in the archive's `VERSION` file. Rebuilding from a clean build of the same commit and label gives a byte-identical archive **[R]**. Across different machines the archive digest matches only with the same Node major version, the committed lockfile and the same zlib; the per-file `SHA256SUMS` inside the archive is the check that does not depend on that.

Copy the two files to the Lenovo, then:
```bash
sha256sum -c mission-control-v1.4.2.tar.gz.sha256                                            # ...: OK
tar -xzf mission-control-v1.4.2.tar.gz && cd mission-control-v1.4.2
sha256sum -c SHA256SUMS --quiet && echo ALL-FILES-OK                                          # ALL-FILES-OK
cat VERSION                                                                                   # v1.4.2 and the validated SHA
```
If a checksum fails, delete the download and rebuild or fetch it again. `./deploy/install-host.sh` detects the archive layout and builds from the prebuilt server **[R]**/**[D]**.

## 1. Ubuntu Server 24.04 (Lenovo): the dashboard
**Prerequisites.** Docker Engine and the Compose plugin from Docker's official Ubuntu repository; Tailscale from its official instructions; AC power. Check:
```bash
docker --version && docker compose version     # both print a version
tailscale status                               # lists this machine
df -h /                                        # at least 10 GB free
```
**Choose the private address** (MagicDNS and HTTPS certificates enabled in your tailnet, Funnel off), then:
```bash
sudo tailscale serve --bg http://127.0.0.1:8080
tailscale serve status                         # shows https://<name>.<tailnet>.ts.net -> 127.0.0.1:8080
```
Copy that exact address without a trailing slash.

**Create the settings file.** One file holds every `MC_*` setting, so there is a single source of truth. It must be outside the checkout, readable only by you:
```bash
sudo install -d -m 0700 /etc/mission-control
sudo sh -c 'umask 077; cat > /etc/mission-control/mc.env' <<'EOF'
MC_PUBLIC_ORIGIN=https://<name>.<tailnet>.ts.net
MC_OPERATOR_EMAIL=operator@localhost
EOF
sudo ls -l /etc/mission-control/mc.env         # -rw------- 1 root root
```
Do **not** add any `MC_*_LIVE` line yet. Without them every live switch is explicitly passed to the container as `0` **[C]**.

**Create the operator password file and install** (as root; the password never goes in the dashboard, the archive or `mc.env`):
```bash
sudo -i
read -rsp 'New operator password (10 to 200 characters): ' mc_password; printf '\n'
(umask 077; printf '%s\n' "$mc_password" > /etc/mission-control/operator-password); unset mc_password
chown 1000:1000 /etc/mission-control/operator-password && chmod 0400 /etc/mission-control/operator-password
cd /path/to/mission-control[-v1.4.2]
export MC_ENV_FILE=/etc/mission-control/mc.env
MC_DRY_RUN=1 ./deploy/install-host.sh                                   # validate first: prints the switches, starts nothing [C]
export MC_OPERATOR_SECRET_PATH=/etc/mission-control/operator-password
./deploy/install-host.sh                                                # [D]
unset MC_OPERATOR_SECRET_PATH
```
The dry run must print every `MC_*_LIVE` as `"0"`, empty `MC_HARDWARE_COLLECTORS`, and `Data volume: mission-control_mission-data`. If you had installed an earlier release, read section 5 step 1 before the real run.

| Check | Expected |
| --- | --- |
| `docker compose -f deploy/docker-compose.yml ps` **[D]** | service `running (healthy)` |
| `curl --fail http://127.0.0.1:8080/api/v1/health` **[R]** | JSON containing `"configured":true` |
| Open `MC_PUBLIC_ORIGIN` from another tailnet device. | The sign-in page, over HTTPS. |
| Sign in as `operator@localhost` with the password. **[R]** | The dashboard opens. |
| Delete the password file: `shred -u /etc/mission-control/operator-password` | File gone. Keep the password in your password manager. |
| From a device **not** on your tailnet, open the same address. | It does **not** load. If it loads, stop and fix Tailscale before anything else. |

**Confirm everything is off [R].** Open **Settings**: the capability register shows 0 configured and 0 commissioned. **AI Agents**: Register, Schedule and Run gates unchecked. **Business**: "host live switch is off". **Backups**: wake gate closed. Open `/commissioning`: step 1 *Installation verification* is **Verified**; everything else waits.

If it does not look like this: see section 7.

## 2. Credential files for read-only integrations (Docker)
Read-only business integrations (GitHub, Vercel, n8n, Supabase, Google Workspace, Microsoft 365) read credentials from **files you place on the host**. They are never typed into the dashboard, stored in the database, logged or returned by any API. Skip this section until the commissioning step that connects an integration.

The container sees them at `/run/integration-secrets`, mounted **read-only** from a host directory only when you ask for it **[C]**:
```bash
sudo install -d -m 0700 -o 1000 -g 1000 /etc/mission-control/integrations
# one file per workspace and integration: <workspace>.<integration>
#   integrations: github  vercel  n8n  supabase  google_workspace  microsoft_365      (a token, or for Google/Microsoft the OAuth JSON shown in the dashboard)
sudo install -m 0600 -o 1000 -g 1000 /dev/null /etc/mission-control/integrations/<workspace>.github
sudoedit /etc/mission-control/integrations/<workspace>.github          # paste the least-privilege, read-only token; save
```
Rules the installer enforces before starting anything **[C]**: the directory is a real directory, mode `700`, owned by UID 1000; every file is a regular file, mode `600`, owned by UID 1000, and named `<workspace>.<integration>`. Anything else stops the install with the exact command to fix it. Use the narrowest read-only token each vendor offers.

Tell the installer about the directory in the **shell** (not in `mc.env`) when you run it:
```bash
export MC_SECRETS_HOST_DIR=/etc/mission-control/integrations
MC_DRY_RUN=1 MC_ENV_FILE=/etc/mission-control/mc.env ./deploy/install-host.sh      # validates the directory and files
```
A credential file alone does nothing: the integration also needs `MC_BUSINESS_LIVE=1` (stage 5 below), your approval in the dashboard, and its own gate. To remove access, delete the file; the integration reports "secret missing" on its next use.

## 3. Commissioning stages: switching capabilities on, and back off
Each stage is one edit to `/etc/mission-control/mc.env`, validated, then applied. Do a stage only when `/commissioning` says it is that step. The dashboard's commissioning page generates the exact lines for your devices; paste them into the file, replacing any earlier switch lines. Stages are cumulative:

| Stage | Lines added to `mc.env` |
| --- | --- |
| 1. Hardware | `MC_HARDWARE_LIVE=1`, `MC_HARDWARE_COLLECTORS=<desktop collector id>`, `MC_AI_HARDWARE_DEVICE=<desktop collector id>` |
| 2. AI runtime inspection | `MC_AI_RUNTIME_LIVE=1` |
| 3. AI actions | `MC_AI_ACTIONS_LIVE=1` |
| 4. Agents | `MC_AGENTS_LIVE=1` |
| 5. Business integrations | `MC_BUSINESS_LIVE=1` (plus section 2) |
| 6. Network measurements | `MC_NETWORK_LIVE=1` |

For every stage, and for the revert:
```bash
sudoedit /etc/mission-control/mc.env
MC_ENV_FILE=/etc/mission-control/mc.env MC_DRY_RUN=1 ./deploy/install-host.sh     # shows exactly what the container will receive [C]
MC_ENV_FILE=/etc/mission-control/mc.env ./deploy/install-host.sh                  # applies it: recreates the container [D]
```
Read the dry-run output before applying: only the switches for stages you have reached may be `"1"`. The settings file is the single source of truth: if the same `MC_*` name is also exported in your shell with a different value, the installer stops instead of guessing **[C]**. Collector ids are read only while `MC_HARDWARE_LIVE=1`; naming collectors without the switch grants nothing **[C]**. Setting a switch commissions nothing by itself; the commissioning record and gates in the dashboard are your decisions.

**Revert everything to off [C].** Replace the file with the origin only, validate, apply:
```bash
sudo sh -c 'umask 077; printf "MC_PUBLIC_ORIGIN=%s\nMC_OPERATOR_EMAIL=%s\n" "https://<name>.<tailnet>.ts.net" "operator@localhost" > /etc/mission-control/mc.env'
MC_ENV_FILE=/etc/mission-control/mc.env MC_DRY_RUN=1 ./deploy/install-host.sh      # every MC_*_LIVE is "0", collectors empty
MC_ENV_FILE=/etc/mission-control/mc.env ./deploy/install-host.sh
```
Reverting needs no data change. Global stop in the dashboard remains the emergency control.

## 4. Collectors
Create a one-time token per device in the dashboard (Fleet), then copy `collectors/collector.json.example` to a private file and fill in `baseUrl` (the private address) and `token`.

**Lenovo (Ubuntu)**
```bash
sudo ./deploy/install-ubuntu-collector.sh /path/to/private/collector.json
sudo systemctl status mission-collector.service   # active (running)
sudo journalctl -u mission-collector.service -n 30 --no-pager
```
Expected: the device appears in Fleet within a minute with CPU, memory and disk. Before installing, you can see what it will send with no network call **[R]**: `cd collectors && MC_COLLECTOR_CONFIG=/tmp/none.json python3 ubuntu_collector.py --dry-run`.

**Windows 11 desktop (RTX 5080) [W]**
```powershell
python --version        # 3.11 or later
nvidia-smi              # lists the RTX 5080
.\deploy\install-windows-collector.ps1 -ConfigPath "$env:LOCALAPPDATA\collector.json"
Get-ScheduledTask -TaskName "Mission Control Collector"
```
Expected: the script verifies one post, then registers a task that runs at your logon; the device appears in Fleet. Delete the original token file afterwards. Hardware collection stays off until you commission it (`docs/COMMISSIONING-V1.4.md`).

## 5. Upgrade (every release)
The data lives in one **named** Docker volume, `mission-control_mission-data` by default. The scripts below always act on a volume you can see by name; they never pick one by pattern.

1. **Identify the volume.** Releases from this handover onward always use `mission-control_mission-data`, whatever the folder is called. An **earlier** release named it after its folder. If you installed one, find its volume and keep using it:
   ```bash
   docker volume ls --filter label=com.docker.compose.volume=mission-data --format '{{.Name}}'
   ```
   One line `X` that is not `mission-control_mission-data`: add `MC_DATA_VOLUME=X` to `mc.env` before upgrading. No lines: this is a first install. More than one: stop and work out which one your running service uses (`docker inspect <container> --format '{{range .Mounts}}{{.Name}}{{end}}'`) before going on. The installer prints `Data volume: ...` in its dry run so you can confirm it **[C]**.
2. **Encrypted backup.** Backups page: Create, Verify with the passphrase, Rehearse. Copy it to a second device.
3. **Stop the service and take a verified cold backup [D]:**
   ```bash
   cd /path/to/current/mission-control-<old>
   docker compose -f deploy/docker-compose.yml stop
   MC_DATA_VOLUME=<volume from step 1> ./deploy/volume-backup.sh ~/mc-rollback        # omit MC_DATA_VOLUME for the default
   ```
   The script refuses if the service still runs, if the named volume does not exist (it lists the volumes it can see), or if the volume is empty **[C]**. It writes to a partial file, checks the archive, writes `.sha256` beside it, and only then gives it its final name. Expected last lines: `Verified: N files, gzip intact.` and the backup path. Copy both files to a second device. Do not continue without them.
4. **Install the new release** (Route A or B above), with the same `mc.env`, then `MC_DRY_RUN=1` and the real run **[D]**. Without `MC_OPERATOR_SECRET_PATH` it reuses the existing operator.
5. Expect: health `"configured":true` **[R]**; you can sign in; your data is present; new migrations were applied once and a second start applies none **[R]**.

## 6. Roll back
The previous release **will not run on an upgraded database**: it stays up but every request returns 500 and Docker reports it unhealthy, and the database is left untouched **[R]**. Roll back by restoring the verified backup into a **new** volume. The upgraded volume is never deleted or changed, so you can return to it or redo the upgrade.

1. Stop the new release: `cd /path/to/mission-control-<new> && docker compose -f deploy/docker-compose.yml stop`
2. Restore into a new, unused volume name **[D]**:
   ```bash
   ./deploy/volume-restore.sh ~/mc-rollback/<backup>.tgz mission-control_rollback
   ```
   It verifies the `.sha256` and the archive first; refuses if the target volume already exists, if it equals the current volume, or if the service is still running **[C]**; and prints what to do next. If extraction fails, it tells you to remove only the incomplete new volume.
3. Start the older release on that volume:
   - **Older release from this handover onward:** add `MC_DATA_VOLUME=mission-control_rollback` to `mc.env`, then in the old folder `MC_ENV_FILE=/etc/mission-control/mc.env ./deploy/install-host.sh`.
   - **Release before this handover** (its compose file ignores `MC_DATA_VOLUME` and names the volume after the project): restore into `mcrollback_mission-data` instead and start it as `COMPOSE_PROJECT_NAME=mcrollback ./deploy/install-host.sh` from the old folder, following that release's own checklist for the origin.
4. Check health and sign-in. To return to the newer release later, remove the `MC_DATA_VOLUME` line (or restore your earlier value) and install the newer release again: its data is exactly as you left it.
5. Delete the unneeded volume **only later, by hand**, once you are sure: `docker volume rm <name>` (permanent). Never delete the upgraded volume while rolled back.

Rehearsed natively: restoring a cold copy lets the previous release start with its data, and the upgrade can be redone **[R]**. The volume scripts' decisions (which volume, refusals, verification, no overwrite) are **[C]**; the container runs inside them are **[D]**.

## 7. Troubleshooting
| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `install-host.sh` says `Export MC_PUBLIC_ORIGIN or put it in MC_ENV_FILE` | Origin not set | Put `MC_PUBLIC_ORIGIN=https://...` in `mc.env` and set `MC_ENV_FILE` **[C]** |
| `MC_ENV_FILE must not be readable by group or others` | File mode too open | `sudo chmod 600 /etc/mission-control/mc.env` **[C]** |
| `MC_x is exported in this shell and differs from MC_ENV_FILE` | A stale `export` | `unset MC_x`; the file decides **[C]** |
| `... must be mode 700 and owned by UID 1000` (or the 600 equivalent) | Credential directory/file permissions | Run the `chown`/`chmod` command the message prints **[C]** |
| Compose says it needs a password path | Bootstrap run without `MC_OPERATOR_SECRET_PATH` on a new volume | Create the password file (section 1) and export the path |
| Container `unhealthy`, health returns 500 | Database newer than this release (you ran an older folder), or a corrupt data directory | Run the folder of the release that created the data, or roll back (section 6) **[R]** |
| Health OK but pages show sign-in loops or "origin" errors | You opened it by a different address than `MC_PUBLIC_ORIGIN` | Use the exact private address; edit `mc.env` and rerun the installer |
| `/commissioning` step 1 failing | Preview/simulation left on, or data directory readable by others | Read the failing check; production refuses preview sessions **[R]** and the container entrypoint refuses `MC_PREVIEW_SESSION=1` |
| Data directory errors on start | Volume not owned by UID 1000 | Back up (section 5 step 3), then correct ownership of the volume contents to 1000:1000 |
| An integration says "secret missing" or "secret permissions" | Credential file absent, or mode not `600`, or no `MC_SECRETS_HOST_DIR` when installing | Section 2; rerun the installer with `MC_SECRETS_HOST_DIR` exported |
| Collector not in Fleet | Wrong `baseUrl`, token already used, or device off the tailnet | `journalctl -u mission-collector.service`; reissue a token; test the address from that device |
| Windows script refuses to run | Execution policy for unsigned local scripts | For that run only: `powershell -NoProfile -ExecutionPolicy Bypass -File .\deploy\install-windows-collector.ps1 -ConfigPath ...` **[W]** |
| Windows task does not report | Not signed in (task runs at logon), Python missing from PATH | Sign in; `python --version`; run `python windows_collector.py --once` from the install folder with `MC_COLLECTOR_CONFIG` set **[W]** |
| Archive checksum fails | Corrupt or altered download/build | Rebuild or re-fetch; never install it |
| `package-release.mjs` refuses | No label, malformed label, or uncommitted changes | Give a label such as `v1.4.2`; use a clean checkout of the validated SHA **[C]** |
| Anything unexpected | | Press **Global stop** (tablet Controls or AI Agents), open an incident (Backups), restore the newest rehearsed backup (`docs/RECOVERY-V0.9.md`) |

## 8. Next
Work through `/commissioning` (`docs/COMMISSIONING-V1.4.md`). Do not add any `MC_*_LIVE` line, open any gate or connect anything until its step.
