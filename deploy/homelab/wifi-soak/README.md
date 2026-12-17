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
| DNS answers from the Lenovo's Tailscale address `100.78.237.15`, over UDP and TCP | **the Windows desktop** | every 15 s | `pc-dns.jsonl` |
| Planned maintenance windows | wherever you run the summary | when you record them | `maintenance.txt` |

DNS is measured from another device on purpose. The Lenovo asking itself proves nothing about whether the household can reach it.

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

## Reading the summary

Copy the Lenovo's `lenovo-link.jsonl*` files to the PC (for example with `scp`), then:

```
node deploy\homelab\wifi-soak\wifi-soak-summary.mjs --pc-dir "%LOCALAPPDATA%\wifi-soak" --lenovo-dir C:\path\to\copied-logs --start 2026-12-20T00:00:00Z
```

Use `--start` for the moment the soak began (the default is the first sample found). Times are UTC. A "day" is a 24-hour block from the start. `--json` prints the same figures for other tools.

The first line says the result:

- **PASS**: seven full consecutive days; at least 95% of each day observed by both monitors; no unexplained association loss; no unplanned DNS interruption over 60 seconds.
- **FAIL**: something observed broke the rules. It is listed under "Observed failures" and can appear before day seven.
- **NOT PROVEN**: no failure was seen, but the evidence is incomplete (fewer than seven full days, or too much unobserved time). This is not a pass. Find out why from the "UNOBSERVED stretches" list.

Exit codes: 0 PASS, 1 FAIL, 2 NOT PROVEN.

The table has one row per day: the share of DNS probes answered (UDP/TCP), how much of the day each monitor was watching ("DNS seen", "Link seen"), association losses and how many were unexplained, the longest unplanned DNS interruption, the signal range in dBm, and the highest missed-beacon counter that day.

How the rules are applied:

- **DNS interruption length** runs from the first failed probe to the first good probe after it, for each protocol on its own. The real outage can differ by up to one probe interval (15 s) either way. 60 s exactly passes; more than 60 s fails. A run of failures that the monitoring lost sight of is shown as "not seen to recover".
- An answer counts as good if it is a reply to that query with NOERROR or NXDOMAIN. SERVFAIL and REFUSED count as failures.
- **Association loss** is a wpa_supplicant `CTRL-EVENT-DISCONNECTED`, a networkd "Lost carrier", or the carrier file reading 0. Events within 30 s are one episode. It is unexplained unless it started inside a recorded maintenance window. The reason code is printed in words (for example 4, disassociated due to inactivity; 3, deauthenticated). "Started by this host" means the supplicant reported it was locally generated.
- A Lenovo restart the collector saw that was not in a maintenance window is listed as UNPLANNED.

## What is not proven

- Whether the real journal messages on this Lenovo match the patterns used (they follow wpa_supplicant's and networkd's documented wording; this has not been checked on the machine).
- Whether `systemd-journal` access, the sandbox options and the `wifisoak` user behave as written on Ubuntu with systemd 259.
- The scheduled task commands on Windows 11, the PC's sleep behaviour, and Tailscale routing from the PC to the Lenovo.
- Anything about the router, guest isolation or filtering. This monitor only watches the link and DNS reachability.
