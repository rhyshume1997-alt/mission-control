# Owner checklist: install, verify, upgrade, roll back

Everything is **off by default**. Nothing here connects an account, starts inference or changes any device except the commands you type. Do the steps in order and stop at the first one that does not give the expected result.

Marks: **[R]** rehearsed in a disposable environment before release (`npm run rehearse`); **[D]** needs Docker, validated as configuration only (no Docker daemon was available to the rehearsal); **[W]** Windows, written from the installer's source and not run on Windows.

## 0. Before you start (both machines)
| Do | Expected |
| --- | --- |
| Download the release archive and its `.sha256` file to the Lenovo. | Two files: `mission-control-<version>.tar.gz` and `.tar.gz.sha256`. |
| `sha256sum -c mission-control-*.tar.gz.sha256` **[R]** | `mission-control-<version>.tar.gz: OK` |
| `tar -xzf mission-control-*.tar.gz && cd mission-control-*/ && sha256sum -c SHA256SUMS --quiet && echo ALL-FILES-OK` **[R]** | `ALL-FILES-OK` and no other output |
| Open `README-FIRST.txt`. | Names the guides below. |

If a checksum fails: delete the download and fetch it again. Do not install a file that fails.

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

**Create the operator password file and install** (as root; the password never goes in the dashboard or the archive):
```bash
sudo -i
install -d -m 0700 /etc/mission-control
read -rsp 'New operator password (10 to 200 characters): ' mc_password; printf '\n'
(umask 077; printf '%s\n' "$mc_password" > /etc/mission-control/operator-password); unset mc_password
chown 1000:1000 /etc/mission-control/operator-password && chmod 0400 /etc/mission-control/operator-password
export MC_OPERATOR_SECRET_PATH=/etc/mission-control/operator-password
export MC_OPERATOR_EMAIL=operator@localhost
export MC_PUBLIC_ORIGIN=https://<name>.<tailnet>.ts.net
cd /path/to/mission-control-<version> && ./deploy/install-host.sh      # [D]
unset MC_OPERATOR_SECRET_PATH
```
| Check | Expected |
| --- | --- |
| `docker compose -f deploy/docker-compose.yml ps` **[D]** | service `running (healthy)` |
| `curl --fail http://127.0.0.1:8080/api/v1/health` **[R]** | JSON containing `"configured":true` |
| Open `MC_PUBLIC_ORIGIN` from another tailnet device. | The sign-in page, over HTTPS. |
| Sign in as `operator@localhost` with the password. **[R]** | The dashboard opens. |
| Delete the password file: `shred -u /etc/mission-control/operator-password` | File gone. Keep the password in your password manager. |
| From a device **not** on your tailnet, open the same address. | It does **not** load. If it loads, stop and fix Tailscale before anything else. |

**Confirm everything is off [R].** Open **Settings**: the capability register shows 0 configured and 0 commissioned. **AI Agents**: Register, Schedule and Run gates unchecked. **Business**: "host live switch is off". **Backups**: wake gate closed. Open `/commissioning`: step 1 *Installation verification* is **Verified**; everything else waits.

If it does not look like this: see section 5.

## 2. Collectors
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

## 3. Upgrade (every release)
1. Create and verify an **encrypted backup** (Backups page: Create, Verify with the passphrase, Rehearse). Copy it to a second device.
2. Stop the service and take a **cold rollback copy** of the data volume **[D]**:
```bash
cd /path/to/current/mission-control-<old>
docker compose -f deploy/docker-compose.yml stop
mkdir -p ~/mc-rollback && docker run --rm -v "$(docker volume ls -q | grep mission-data):/data:ro" -v ~/mc-rollback:/backup node:22.23.5-bookworm-slim tar czf /backup/mission-data-$(date +%F).tgz -C /data .
ls -l ~/mc-rollback                               # a non-empty .tgz
```
3. Unpack the **new** archive beside the old (verify checksums as in section 0), export the same `MC_PUBLIC_ORIGIN`, and run `./deploy/install-host.sh` from the new folder **[D]**. Without `MC_OPERATOR_SECRET_PATH` it reuses the existing operator.
4. Expect: health `"configured":true` **[R]**; you can sign in; your data is present; new migrations were applied once and a second start applies none **[R]**.

## 4. Roll back
The previous release **will not run on an upgraded database**: it stays up but every request returns 500 and Docker reports it unhealthy, and the database is left untouched **[R]**. So roll back by restoring the cold copy:
```bash
cd /path/to/mission-control-<new> && docker compose -f deploy/docker-compose.yml down          # stops, keeps volumes
VOL=$(docker volume ls -q | grep mission-data)
docker volume rm "$VOL" && docker volume create "$VOL"
docker run --rm -v "$VOL":/data -v ~/mc-rollback:/backup node:22.23.5-bookworm-slim sh -c 'tar xzf /backup/mission-data-<date>.tgz -C /data && chown -R 1000:1000 /data'
cd /path/to/mission-control-<old> && ./deploy/install-host.sh                                   # then check health and sign-in
```
Compose may warn that the recreated volume was not created by it; that is harmless. Rehearsed natively: restoring a cold copy lets the previous release start with its data, and the upgrade can be redone **[R]**. The volume commands themselves are **[D]** (not run: no Docker daemon was available).

## 5. Troubleshooting
| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `./deploy/install-host.sh` says `Export the private HTTPS origin` | `MC_PUBLIC_ORIGIN` not exported in this shell | `export MC_PUBLIC_ORIGIN=https://...` and rerun **[R]** |
| Compose says it needs a password path | Bootstrap run without `MC_OPERATOR_SECRET_PATH` on a new volume | Create the password file (section 1) and export the path |
| Container `unhealthy`, health returns 500 | Database newer than this release (you ran an older folder), or a corrupt data directory | Run the folder of the release that created the data, or restore the rollback copy **[R]** |
| Health OK but pages show sign-in loops or "origin" errors | You opened it by a different address than `MC_PUBLIC_ORIGIN` | Use the exact private address; restart after changing it |
| `/commissioning` step 1 failing | Preview/simulation left on, or data directory readable by others | Read the failing check; production refuses preview sessions **[R]** and the container entrypoint refuses `MC_PREVIEW_SESSION=1` |
| Data directory errors on start | Volume not owned by UID 1000 | Back up, then correct ownership of the volume contents to 1000:1000 |
| Collector not in Fleet | Wrong `baseUrl`, token already used, or device off the tailnet | `journalctl -u mission-collector.service`; reissue a token; test the address from that device |
| Windows script refuses to run | Execution policy for unsigned local scripts | For that run only: `powershell -NoProfile -ExecutionPolicy Bypass -File .\deploy\install-windows-collector.ps1 -ConfigPath ...` **[W]** |
| Windows task does not report | Not signed in (task runs at logon), Python missing from PATH | Sign in; `python --version`; run `python windows_collector.py --once` from the install folder with `MC_COLLECTOR_CONFIG` set **[W]** |
| Archive checksum fails | Corrupt or altered download | Re-download; never install it |
| Anything unexpected | | Press **Global stop** (tablet Controls or AI Agents), open an incident (Backups), restore the newest rehearsed backup (`docs/RECOVERY-V0.9.md`) |

## 6. Next
Work through `/commissioning` (`docs/COMMISSIONING-V1.4.md`). Do not set any `MC_*_LIVE` variable, open any gate or connect anything until its step.
