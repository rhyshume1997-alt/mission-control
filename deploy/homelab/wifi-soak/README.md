# Wi-Fi reliability soak monitor (read only)

A seven-day watch on the Lenovo's Wi-Fi, which carries the household AdGuard DNS (see `../adguard/README.md`, "Household (LAN) mode").
It answers one question with evidence: did the Wi-Fi hold for seven days in a row, and how much of that time were we actually looking?

**Status: code only. Nothing here is installed, enabled or running. Nothing was tested on the real Lenovo, router or PC.**
The tests use simulated logs, a fake DNS server on the local machine and a fake `/proc` and `/sys` (see "What is not proven").

## What it measures

| What | Where it runs | How often | Log file |
|---|---|---|---|
| Wi-Fi carrier and operating state (`/sys/class/net/wlp2s0`) | Lenovo | every 10 s | `lenovo-link.jsonl` |
| Signal level, noise and missed-beacon count (`/proc/net/wireless`) | Lenovo | every 5 min | `lenovo-link.jsonl` |
| Disconnect and reconnect events, with reason codes (wpa_supplicant, systemd-networkd, from the journal) | Lenovo | continuous | `lenovo-link.jsonl` |
| Whether the journal follower is actually working ("started", "failed", "stopped" records) | Lenovo | on every change | `lenovo-link.jsonl` |
| DNS answers from the Lenovo's Tailscale address `100.78.237.15`, over UDP and TCP | **the Windows desktop** | every 15 s | `pc-dns.jsonl` |
| Planned maintenance windows | wherever you run the summary | when you record them | `maintenance.txt` |

DNS is measured from another device on purpose (the desktop, and preferably also a tablet; see "Second observer"). The Lenovo asking itself proves nothing about whether the household can reach it.

`iw` is not installed on the Lenovo and is not needed. Association is read from the carrier file and the supplicant's own journal messages.

## What it never does

It never restarts, reconfigures or repairs anything. It does not call `networkctl`, `ip`, `iw`, `wpa_cli`, `systemctl`,
`netplan` or `tailscale`, and it does not touch drivers, power settings, routes, the router or AdGuard. The scripts only read
files and the journal, and append to their own log folder. A test checks the scripts for those commands.

## Privacy

- No DNS query log, AdGuard data, browsing data, SSID, MAC address or BSSID is read or stored.
- The Lenovo journal is read for three units only (systemd-networkd, the netplan wpa_supplicant unit and wpa_supplicant). Only the
  event name and reason code are kept, not the message.
- The PC probe asks one fixed name (`example.com` by default) once per protocol per round. Like any lookup, that name appears in AdGuard's own query log. Change it with `--name` if you prefer another.
- Logs stay on the machine that wrote them until you copy them yourself. Nothing is uploaded.
- The repository is public. Do not commit real logs.

## How the monitoring is made safe to read

- **Gaps are UNOBSERVED, never success.** If two samples are more than three intervals apart (45 s for the PC probe, 30 s for the Lenovo), the time between them is unobserved. This covers the PC sleeping, being off, the probe crashing or the Lenovo being down. A day is only counted as covered if at least 95% of it was observed.
- **Planned maintenance** (a router restart, say) is recorded separately and taken out of the failure count and out of the coverage sum.
- **Append only, bounded.** Each log is rotated at 8 MiB and five old copies are kept (`lenovo-link.jsonl.1` to `.5`), so each log is at most about 48 MiB. At the default cadence a Lenovo file fills in roughly twelve days and a PC file in roughly nine, so a seven-day soak stays within the kept files. The summary reads the live file and every kept copy. Change `--max-bytes` and `--keep` if you want more.

## Install on the Lenovo (owner, later, not done by this change)

**What needs root:** creating the `wifisoak` user, copying the unit file and starting it, once. The monitor itself runs as that
unprivileged user. The only extra permission it has is membership of `systemd-journal`, which lets it read (not write) the journal.

Review the unit first, then, from the AdGuard checkout in `/opt/homelab-adguard`:

```
sudo useradd --system --no-create-home --shell /usr/sbin/nologin --groups systemd-journal wifisoak
sudo cp deploy/homelab/wifi-soak/homelab-wifi-soak.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now homelab-wifi-soak.service
```

Logs go to `/var/lib/wifi-soak/`, readable by the `wifisoak` group. To copy them off, add your own login to that group or use `sudo`.
Two optional example files, `homelab-wifi-soak-size.service` and `.timer`, only report the log folder's size once a day. You do not need them.
There is no timer for the collector itself: it is one long-running process, which is lighter than starting a service every 10 seconds.

Check it: `systemctl status homelab-wifi-soak.service`, then `tail -n 3 /var/lib/wifi-soak/lenovo-link.jsonl`.

**Uninstall:**

```
sudo systemctl disable --now homelab-wifi-soak.service
sudo rm /etc/systemd/system/homelab-wifi-soak.service
sudo systemctl daemon-reload
sudo userdel wifisoak
sudo rm -r /var/lib/wifi-soak      # only when you no longer need the logs
```

## Install the DNS probe on the Windows desktop (owner, later)

You need Node 22 or later, which Mission Control already uses. The probe needs no administrator rights.

First try one round by hand (it writes one line per protocol and prints them):

```
node deploy\homelab\wifi-soak\pc-dns-probe.mjs --once
```

Then create a **new** scheduled task. Do not edit, reuse or restart the existing tasks "Mission Control Worker" or "Mission Control Collector".
This example makes a task called `Wifi Soak DNS Probe` that starts when you log on and keeps running. Adjust the two paths first. These
commands have **not** been run by the person who wrote them:

```
$node = (Get-Command node).Source
$probe = "C:\path\to\mission-control\deploy\homelab\wifi-soak\pc-dns-probe.mjs"
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$probe`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName "Wifi Soak DNS Probe" -Action $action -Trigger $trigger -Settings $settings -Description "Read-only DNS availability probe against the Lenovo (Wi-Fi soak)"
Start-ScheduledTask -TaskName "Wifi Soak DNS Probe"
```

Its log folder is `%LOCALAPPDATA%\wifi-soak` unless you pass `--log-dir`. To keep the soak honest, set the PC not to sleep during the seven days, or accept that sleep time shows as UNOBSERVED and the result may read NOT PROVEN.
A PC that cannot reach the Lenovo for its own reasons (its Tailscale is down, say) is recorded as a DNS failure, because from outside that cannot be told apart. The summary notes whether the Lenovo's own link was also seen failing at that time.

**Uninstall:** `Stop-ScheduledTask -TaskName "Wifi Soak DNS Probe"; Unregister-ScheduledTask -TaskName "Wifi Soak DNS Probe" -Confirm:$false`, then delete the log folder if you no longer need it.

## Recording planned maintenance

Do this before the work, from the machine where you run the summary:

```
node deploy\homelab\wifi-soak\wifi-soak-summary.mjs maintenance --for 30 --note "router restart"
node deploy\homelab\wifi-soak\wifi-soak-summary.mjs maintenance --start 2026-12-22T09:00:00Z --end 2026-12-22T09:30:00Z --note "firmware update"
```

Either appends one line to `maintenance.txt` (`START END note`). You can also edit that file by hand. Only list work that was truly planned: a window recorded afterwards to excuse a failure defeats the purpose.

## What counts as evidence

A day only counts towards the seven when the monitoring genuinely saw it. Unobserved time is never success, and nothing in the summary can turn missing data into a pass.

- **A DNS probe succeeds only if** the reply came from the address and port that was asked, repeats the same question (name, A, IN) and the same ID, is not truncated, has the NOERROR code and holds a well-formed A record. NXDOMAIN, SERVFAIL, REFUSED, an empty reply or a CNAME with no address are recorded as "responsive but unsuccessful" and count as a failure. The probe name must be one that always resolves, so it is not a test of filtering.
- **UDP and TCP are each judged on their own.** Each must be observed for at least 95% of every day. A week of UDP only, or of TCP only, or a probe started with `--no-tcp`, is NOT PROVEN.
- **Carrier readings** count only when the file says 0 or 1. An unreadable or empty reading is unobserved. A carrier that is down from the first reading, or after a long gap, is reported as an association loss even though no "up" reading came before it.
- **Journal capture** counts only between a "started" record and the next "stopped" or "failed" one. The collector writes "started" only after `journalctl` has stayed running for two seconds with no permission error, and writes "failed" with a reason if `journalctl` is missing, cannot read the journal or exits. A week with no journal evidence is NOT PROVEN, because disconnect reasons could not have been seen.
- **Maintenance cannot create a pass.** A day with no time left to observe has no coverage, and each day needs at least 16 hours of real observation outside maintenance (`--min-observed-hours`). If maintenance eats into a day beyond that, extend the soak: record more days until seven consecutive days are properly covered.
- **The reporting window is exact.** Only the seven days from `--start` count. A DNS interruption or loss that crosses either edge is clipped to the part inside the window; one wholly outside it is listed under "After the window" and does not change the result.

## Second observer: the Galaxy Tab A9

The Galaxy Tab A9 (Android, already an authorised Tailscale DNS client at 100.83.248.24) is preferred as the main overnight DNS observer, because it does not sleep like the desktop. The desktop stays as extra evidence. This needs **no Tailscale grant change**: the tablet already reaches the Lenovo as a client.

It runs the same probe under Termux (Node's `process.platform` is `android` there, which the log records):

```
pkg install nodejs git
termux-wake-lock
node ~/mission-control/deploy/homelab/wifi-soak/pc-dns-probe.mjs --device tablet --log-dir ~/wifi-soak
```

Give the tablet its own device name (`--device tablet`); two observers must never share one. In Android settings, turn off battery optimisation for Termux and keep Termux Wake Lock held. These steps were written from the documentation and have **not** been tried on the tablet.

Rules for using it:

1. **The tablet does not count until it passes a screen-off overnight trial.** Run it for a full 24 hours including a night with the screen off, copy `pc-dns.jsonl*` off it, and run `node wifi-soak-summary.mjs --pc-dir <tablet folder> --lenovo-dir <any folder with lenovo logs> --days 1 --start <trial start>`. Both UDP and TCP must show at least 95% coverage for the day with no Doze gaps in the list. If Android suspended it, the soak cannot lean on it.
2. Pass each observer's folder with its own `--pc-dir`. Per-device coverage, the sampling intervals actually achieved (median and longest) and each device's gaps are reported separately. Gaps on a tablet are labelled as Android sleep, an app stopped or no network, because the log cannot tell which.
3. Observers are never merged to hide a failure: UDP and TCP are judged on their own for each device, and a failure on any one device fails the week. Only coverage is pooled across the counted devices, so the tablet can cover a night the desktop slept through. `--devices pc,tablet` chooses which devices count towards coverage; before the trial passes, leave the tablet out of it (its failures are still reported and still count).

## Reading the summary

Copy the Lenovo's `lenovo-link.jsonl*` files to the PC (for example with `scp`), then (add one more `--pc-dir` for each other observer, and `--devices` as described above):

```
node deploy\homelab\wifi-soak\wifi-soak-summary.mjs --pc-dir "%LOCALAPPDATA%\wifi-soak" --lenovo-dir C:\path\to\copied-logs --start 2026-12-20T00:00:00Z
```

Use `--start` for the moment the soak began (the default is the first sample found). Times are UTC. A "day" is a 24-hour block from the start. `--json` prints the same figures for other tools.

The first line says the result:

- **PASS**: seven full consecutive days; UDP DNS, TCP DNS, the carrier readings and the journal capture each observed for at least 95% of every day (and at least 16 hours outside maintenance); no unexplained association loss; no unplanned DNS interruption over 60 seconds.
- **FAIL**: something observed broke the rules. It is listed under "Observed failures" and can appear before day seven.
- **NOT PROVEN**: no failure was seen, but the evidence is incomplete (fewer than seven full days, or a day whose evidence was too thin). This is not a pass; extend the soak. The reason names each thin day and why, and the "UNOBSERVED stretches" list shows where.

Exit codes: 0 PASS, 1 FAIL, 2 NOT PROVEN.

The table has one row per day: the share of DNS probes answered (UDP/TCP), how much of the day each part of the monitoring was watching (UDP seen, TCP seen, Carrier, Journal), association losses and how many were unexplained, the longest unplanned DNS interruption, the signal range in dBm, and the highest missed-beacon counter that day.

How the rules are applied:

- **DNS interruption length** runs from the first failed probe to the first good probe after it, for each protocol on its own. The real outage can differ by up to one probe interval (15 s) either way. 60 s exactly passes; more than 60 s fails. A run of failures that the monitoring lost sight of is shown as "not seen to recover".
- A probe counts as good only under the rules in "What counts as evidence". NXDOMAIN, SERVFAIL and REFUSED are failures.
- **Association loss** is a wpa_supplicant `CTRL-EVENT-DISCONNECTED`, a networkd "Lost carrier", or the carrier file reading 0. Events within 30 s are one episode. It is unexplained unless it started inside a recorded maintenance window. The reason code is printed in words (for example 4, disassociated due to inactivity; 3, deauthenticated). "Started by this host" means the supplicant reported it was locally generated.
- A Lenovo restart the collector saw that was not in a maintenance window is listed as UNPLANNED.

## What is not proven

- Whether the real journal messages on this Lenovo match the patterns used (they follow wpa_supplicant's and networkd's documented wording; this has not been checked on the machine).
- Whether `systemd-journal` access, the sandbox options and the `wifisoak` user behave as written on Ubuntu with systemd 259.
- The scheduled task commands on Windows 11, the PC's sleep behaviour, and Tailscale routing from the PC to the Lenovo.
- Anything about the router, guest isolation or filtering. This monitor only watches the link and DNS reachability.
