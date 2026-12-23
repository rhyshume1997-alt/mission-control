# Sys: Windows security sources (Defender, Firewall, Event Logs)

Branch `claude/sys-windows-sources`, built on `claude/sys-kuma-monitoring` (release 2). Status: **built and tested; not
yet demonstrated through a running Mission Control.** The collector side was run live on the desktop (below); the host
side has only been tested with fixtures and with that live reading fed to its validator.

## What it reads

An optional section of the Windows collector (`collectors/windows_security.py`), off unless `collector.json` has:

```json
"windowsSecurity": { "intervalSec": 300 }
```

`intervalSec` is 60 to 3600 (default 300). Every reading runs one fixed PowerShell script, unelevated, bounded to
12 seconds and 16 KiB of output, and changes nothing. It reads:

| Source | Command | Sent to Mission Control |
| --- | --- | --- |
| Defender | `Get-MpComputerStatus` | real-time protection, running mode, antivirus and service enabled, tamper protection, signature date and out-of-date flag, last quick and full scan |
| Registered products | `Get-CimInstance -Namespace root/SecurityCenter2` (`AntiVirusProduct`, `FirewallProduct`) | product names only (untrusted text, cleaned, at most 4 each). Their status code is undocumented, so it is not read |
| Windows Firewall | `Get-NetFirewallProfile -PolicyStore ActiveStore`, `Get-NetFirewallSetting -PolicyStore ActiveStore` | for domain, private and public: on or off, default inbound and outbound action, and whether the profile is in use |
| Event logs | `Get-WinEvent -LogName … -Oldest -MaxEvents 1`, `Get-WinEvent -ListLog …` (is the log turned on), then `Get-WinEvent -LogName … -FilterXPath …` | counts only, over the last 24 hours, capped at 1,000. Event text is never read |

The fixed event set (same order at both ends):

| Log | ID | Meaning | Without admin |
| --- | --- | --- | --- |
| System | 7045 | a service was installed | readable |
| System | 104 | an event log was cleared | readable |
| System | 6008 | the previous shutdown was unexpected | readable |
| Defender Operational | 1116 | malware or unwanted software detected | readable |
| Defender Operational | 1117 | action taken against malware | readable |
| Defender Operational | 5001 | real-time protection turned off | readable |
| Firewall | 2083 | a firewall setting changed (not counting `SettingType` 2, below) | readable |
| Security | 4625 | a sign-in failed | **needs admin** |
| Security | 4740 | an account was locked out | **needs admin** |
| Security | 4720 | a user account was created | **needs admin** |
| Security | 4732 | a member was added to a local security group | **needs admin** |
| Security | 4719 | audit policy was changed | **needs admin** |
| Security | 1102 | the audit log was cleared | **needs admin** |

The six Security rows are attempted once per reading by opening the Security log; access is denied, so they are reported
as `needs_admin` with no number. Nothing elevates. If the owner ever chose to add the collector's account to the
built-in *Event Log Readers* group, they would be counted without code changes; that is a settings change and has not
been made or tested.

Windows also writes 2083 with `SettingType` 2 several times a day, only to record which network profile is in use. All 44
records on the desktop on 23 December 2026 were that, written by a Windows service. The count leaves them out, otherwise
"Windows security settings changed" would be raised every day. A firewall profile being turned off is read directly.

## How "not read" is kept apart from "nothing found"

- Each section has its own state: `ok`, `needs_admin`, `unavailable` or `invalid`. A section that was not read carries
  no values, and Mission Control refuses one that does.
- Each event row is `counted`, `partial` (the log does not reach back 24 hours, is empty, or could not be confirmed as
  turned on, so zero proves nothing), `disabled` (the log is turned off: old records remain but nothing new is written,
  so a zero would be false; Sys flags it), `needs_admin` or `unavailable`. Only `counted` and `partial` rows carry a
  number. A log dated in the future is not believed, and only its own rows become `unavailable`.
- **Trap found on this desktop:** `Get-WinEvent -FilterHashtable @{LogName='Security'; Id=4625}` without admin does not
  fail with *access denied*; it says **NoMatchingEventsFound**, which a naive collector would report as zero failed
  sign-ins. The script never uses `-FilterHashtable`; it opens each log first and counts with `-FilterXPath`, both of
  which fail honestly. A test fails if `FilterHashtable` ever appears in the script.
- **Second trap, found in review and verified:** Windows PowerShell 5.1 writes redirected output in the OEM code page,
  not UTF-8, so one product name with a character such as ™ or é made the whole reading unreadable. The script now
  escapes everything beyond ASCII as `\uXXXX` before printing, and formats dates with the invariant culture (on some
  language settings `:` and the year change otherwise).
- Sys never says "secure". The view lists measured things to look at, then what was not read, and ends with "This is
  what could be read, not a security verdict."

## Checks at both ends

- Collector (`windows_security.py`): validates every field PowerShell returns (types, enums, UTC times, nothing in the
  future, exactly three known firewall profiles), counts in code, caps counts at 1,000 and flags the cap (exactly
  1,000 is a real count), says when a fifth registered product was left out, and keeps the report within 4 KiB by
  dropping product names first (never event rows).
- Transport (`transport.py` `SecurityCycle`): takes a reading on its own cadence *after* a cycle's telemetry has been
  posted and sends it with the next request, so PowerShell never delays core telemetry. It is attached only while the
  whole request stays under `REQUEST_BUDGET_BYTES` (30,000); otherwise a short "did not fit" report, or nothing. Any
  failure leaves the core telemetry untouched. `windows_security.py` is imported only when the section is present, so
  the Ubuntu collector (which does not ship it) and an older Windows install are unaffected. A malformed
  `windowsSecurity` section stops the collector at start-up, as a malformed `uptimeKuma` section does.
- Mission Control (`src/lib/mission/sys/windows-security.ts`): exact keys everywhere, the fixed event list in order,
  section states consistent with their values, capped flag consistent with the count, re-computed summary counts
  (a mismatch is refused), 4 KiB size limit, future-dated readings refused. The reason on a failed reading must be one
  the collector can actually write, so a collector's free text never becomes Sys's words. Accepted only from a Windows
  collector, never from a preview or simulation.
- Storage (`src/lib/mission/host/windows-security-store.ts`, migration `0024_sys_windows_security.sql`): its own table
  and savepoint after the core telemetry commits, so a refused or failed write never touches core telemetry. A refused
  reading is stored as `invalid` with the reason. 2,000 rows per collector; the newest successful reading is always
  kept. A reading is current for twice its interval plus a minute (at least three minutes). Sys's view takes both its
  latest and its last successful reading from the one collector that reported most recently, and names it, so two
  PCs' readings are never mixed.

## Probe on the real desktop, 7 December 2026

Windows 11 Home build 26300, Windows PowerShell 5.1.26100. Run from an unelevated shell: medium integrity, the
account's Administrators membership "used for deny only" (the same limited token the collector's scheduled task gets,
`-RunLevel Limited`). Only `Get-*` commands were run. No setting was changed; Defender exclusions, firewall rules and
audit policy were not touched or read. A real standard (non-administrator) account was not tested.

| Command | Result |
| --- | --- |
| `([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)` | `False`; `whoami /groups`: Medium Mandatory Level |
| `Get-MpComputerStatus` | readable in 351 ms. `AMRunningMode` "Passive Mode", `RealTimeProtectionEnabled` False, `IsTamperProtected` True, signatures updated that day, `QuickScanAge`/`FullScanAge` 4294967295 and scan end times empty (no scan on record) |
| `Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct` | readable: Windows Defender, Norton 360 for Gamers |
| `Get-CimInstance -Namespace root/SecurityCenter2 -ClassName FirewallProduct` | readable: Norton 360 for Gamers |
| `Get-NetFirewallProfile` (default store) | readable, but default actions show `NotConfigured`: this is the persistent store, not what is in force |
| `Get-NetFirewallProfile -PolicyStore ActiveStore` | readable in 12 ms: all three profiles on, inbound Block, outbound Allow |
| `Get-NetFirewallSetting -PolicyStore ActiveStore` | `ActiveProfile` "Private, Public" |
| `Get-WinEvent -LogName Security -MaxEvents 1` (also `-Oldest`, also `-FilterXPath`) | `UnauthorizedAccessException`: **needs admin** |
| `Get-WinEvent -ListLog Security` | fails (`LogInfoUnavailable`) |
| `Get-WinEvent -FilterHashtable @{LogName='Security'; Id=4625}` | **NoMatchingEventsFound** (misleading; see the trap above) |
| `Get-WinEvent -LogName System -MaxEvents 1` | readable; oldest record 20 Oct 2026 |
| `Get-WinEvent -LogName 'Microsoft-Windows-Windows Defender/Operational' -MaxEvents 1` | readable; oldest record 19 Aug 2026 |
| `Get-WinEvent -LogName 'Microsoft-Windows-Windows Firewall With Advanced Security/Firewall' -MaxEvents 1` | readable; oldest record 4 Dec 2026 (1 MB circular log: only about 3 days kept) |
| Counts over 24 hours for the readable rows | 7045: 1; all others 0. Seven queries took 235 ms |

Event IDs were chosen after grouping a week of each readable log. Rejected as too noisy to count usefully: firewall
rule added, deleted and modified (2097, 2052, 2099: hundreds a week) and Defender configuration changed (5007: about
350 a week).

Then the collector's own path, unelevated:

```text
python windows_collector.py --security-dry-run
```

First run: `state: ok`, 1.5 seconds, 1,890 bytes; Defender passive with real-time protection off; firewall on for all three
profiles (private and public in use); counts `{"counted": 7, "partial": 0, "needsAdmin": 6, "unavailable": 0,
"seen": 1}`. That output, passed to Mission Control's `parseSecurityReading`, was accepted, and Sys's view read:
"Desktop security: 3 things to look at. 1 part not read." (Defender passive, no scan on record, one service installed;
six Security event types need administrator rights.)

After the review fixes it was run again the same way: still `state: ok` (1.6 s for the script), 1,903 bytes, every log
`enabled: true`, the same counts, accepted by Mission Control, and Sys's Defender line now names what else is
registered ("Also registered: Norton 360 for Gamers").

What the reading means on this desktop: Norton 360 is the primary antivirus and is registered as the firewall product,
which is why Defender is passive. Sys cannot read Norton's own status (Security Center's status code is undocumented),
so it says so rather than guessing.

## Tests

FIXTURES, NOT LIVE DATA: the tests use hand-written PowerShell answers and one shared report
(`src/lib/mission/sys/fixtures/windows-security-reading.json`) built from the shape recorded above. The Python suite
checks that the collector still produces exactly that report; the TypeScript suites validate it.

```text
python -I -m unittest discover -s collectors
node --test src/lib/mission/sys/*.test.ts src/lib/mission/host/monitoring.test.ts src/lib/mission/host/windows-security.test.ts src/lib/mission/characters/office-state.test.ts src/lib/mission/host/hardware-history.test.ts
node node_modules/typescript/bin/tsc --noEmit -p .
```

## Not yet done or verified

- Not demonstrated through a running Mission Control with the desktop's collector posting to it. To do that: add
  `"windowsSecurity": {}` to the desktop's `collector.json`, re-run `deploy/install-windows-collector.ps1` (it now copies
  `windows_security.py`), and open Sys's profile.
- Not tested under a true standard user account, or on a PC where Defender is the primary antivirus or is turned off.
- Security log counts stay unread without admin, by design.
- Sys's profile section has not been seen in a browser; it typechecks and its view logic is unit-tested.
