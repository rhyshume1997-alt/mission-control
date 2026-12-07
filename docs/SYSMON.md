# Sysmon for Sys: owner-run install checklist

Status: **not installed.** Checked on the desktop on 7 December 2026: `Get-WinEvent -ListLog Microsoft-Windows-Sysmon/Operational`
returns "no matching logs", so Sys reports Sysmon as *not installed* and its two Sysmon rules as *not collected*. Nothing in
Mission Control installs, updates or removes Sysmon. Every step below is yours to run, with administrator rights.

## Why Sys wants it

Without Sysmon, Windows does not record which programs start or connect out unless the Security log's process auditing is
on (and that log needs administrator rights to read). With the reviewed configuration in
[`deploy/sysmon/sysmon-config.xml`](../deploy/sysmon/sysmon-config.xml), Sysmon records two things:

| Event | What | Sys rule |
| --- | --- | --- |
| 3 | a network connection made by a program in a user-writable folder (AppData, Downloads, Desktop, Documents, Public, Windows\Temp, ProgramData, PerfLogs, the Recycle Bin) | `sysmon.user_writable_program` (medium, unusual activity) against your approved programs list |
| 6 | a driver loaded | `sysmon.unsigned_driver` (high) when the driver is unsigned |

**Event 1 (process creation) is off by default.** Everything else is off too: file and registry activity, DNS queries,
pipes, WMI, image loads, process access, raw disk reads, clipboard capture and file-delete archiving.

### The trade-off: no process-start coverage unless you opt in

Sysmon writes every event 1 in full, **including the command line**, and it cannot leave that field out. A command line
can carry a password, a token or a key when a program is started with one (for example a script run with
`--password ...`). So the reviewed draft records no process starts at all. What that costs: Sys sees a program in a user
folder only when it **makes a network connection** (event 3). A program that runs and does its work without connecting
out is not seen.

### Opting in to process starts

If you decide the coverage is worth it, replace the empty `<ProcessCreate onmatch="include" />` in the configuration
with the commented block above it (the same user-writable folders as event 3), then run `Sysmon64.exe -c <file>`. What
that exposes: from then on the desktop's Sysmon log holds the **full command line, user and hashes** of every program
started from those folders, readable by administrators, SYSTEM and anyone in **Event Log Readers** (including your own
account, if you added it), and kept until Windows rotates the log. Mission Control's collector still renders only the
event ID, `Image` and `Signed` (through an event property selector, never the whole event), so command lines never
reach Mission Control. `collectors/sysmon_schema_check.py` reports an opted-in configuration as a problem on purpose,
so the choice is always visible; record it in your notes if you make it.

## What it records, and what Sys reads

- With the reviewed configuration, Sysmon writes events 3 (program path, user, both addresses and ports) and 6 (driver
  path, hashes, signature) to the desktop's own `Microsoft-Windows-Sysmon/Operational` log. No command lines.
- The log stays on the desktop. Windows lets only administrators, SYSTEM and the **Event Log Readers** group read it.
- Mission Control's collector reads the log through `EventLogReader` with an `EventLogPropertySelector` for exactly
  three values: the event ID, `Image` and `Signed`. It never renders an event's XML or message, so other fields (a
  command line, if you opted in) are never read into the collector. Last 24 hours, at most 2,000 events. It replaces `C:\Users\<name>\` with `%USERPROFILE%\` and sends counts plus at most
  eight program paths. It never reads command lines, hashes, users, addresses or ports.

## Before you start

1. Decide how the collector will read the log. It runs as your normal account, which **cannot** read the Sysmon log by
   default; Sys will then show Sysmon as *needs admin*. Your choices:
   - leave it like that (Sysmon still records locally, Sys says it cannot read it), or
   - add your account to the local **Event Log Readers** group. Be aware that this also lets your account read the
     Security log, which Sys's existing Windows reading will then count (failed sign-ins, lockouts, new accounts, group
     changes, audit policy changes). Sys asks for nothing more than that.
2. Read `deploy/sysmon/sysmon-config.xml` yourself. It is short on purpose.
3. Note the current state, so you can compare afterwards: in Mission Control, Security page, "What Sys watches" shows
   Sysmon as *Unavailable*.

## Install (administrator PowerShell)

1. Download Sysmon only from Microsoft Sysinternals: <https://learn.microsoft.com/sysinternals/downloads/sysmon>. Extract
   it to a folder of your choice, for example `C:\Tools\Sysmon`.
2. Check the signature before running anything:
   ```powershell
   Get-AuthenticodeSignature C:\Tools\Sysmon\Sysmon64.exe | Format-List Status, SignerCertificate
   ```
   `Status` must be `Valid` and the signer must be Microsoft Corporation. Stop if it is not.
3. **Check the schema** (acceptance check, before installing). Save the schema the download expects and check the
   configuration against it, in the Mission Control repository folder:
   ```powershell
   C:\Tools\Sysmon\Sysmon64.exe -s > $env:TEMP\sysmon-schema.xml
   python collectors\sysmon_schema_check.py $env:TEMP\sysmon-schema.xml
   ```
   It must print `ok`. It checks that every element in the configuration is an event tag this Sysmon knows, that the
   configuration's schema (4.90, Sysmon 15) is not newer than the download's, and that only events 3 and 6 record
   anything. If the download is older than schema 4.90, update Sysmon instead of editing the file. Optionally, save the
   real event list over the transcribed one so the repository's test uses it:
   `python collectors\sysmon_schema_check.py $env:TEMP\sysmon-schema.xml --write-fixture deploy\sysmon\sysmon-schema-<version>.events.txt`.
   The fixture in the repository (`deploy/sysmon/sysmon-schema-4.90.events.txt`) was **transcribed from Microsoft's
   documentation**, not taken from `sysmon -s` output; it says so in its header.
4. Copy the configuration from this repository to the desktop, for example `C:\Tools\Sysmon\sysmon-config.xml`.
5. Install:
   ```powershell
   C:\Tools\Sysmon\Sysmon64.exe -accepteula -i C:\Tools\Sysmon\sysmon-config.xml
   ```
   This installs the Sysmon64 service and its driver. Running `-accepteula` accepts the Sysinternals licence on your behalf.

## Verify

1. `Get-Service Sysmon64` shows `Running`.
2. `Sysmon64.exe -c` prints the active configuration; check that only NetworkConnect and DriverLoad have rules
   (ProcessCreate is an empty include).
3. Acceptance: after an hour of normal use, count what the log holds by event ID, unelevated if you are in Event Log
   Readers, otherwise in an administrator PowerShell:
   ```powershell
   Get-WinEvent -LogName Microsoft-Windows-Sysmon/Operational -MaxEvents 5000 | Group-Object Id | Select-Object Name, Count
   ```
   Only IDs 3 and 6 should appear, plus Sysmon's own 4 (service state), 16 (configuration change) and 255 (error), if
   any. Any 1 means process creation is on; anything else means the configuration is not the reviewed one.
4. As your normal (not elevated) account: `Get-WinEvent -LogName Microsoft-Windows-Sysmon/Operational -MaxEvents 1`.
   - If it prints an event, the collector can read it.
   - "Attempted to perform an unauthorized operation" means it cannot (see "Before you start", step 1).
5. On the desktop, in the collector folder: `python windows_collector.py --security-dry-run`. The `sysmon` part should
   read `"state": "ok"` (or `needs_admin`). It sends nothing.
6. Within one reading interval (five minutes by default), Mission Control's Security page shows Sysmon as *Receiving*.
7. Review the programs Sys has seen under **Expected programs in user folders** and approve the ones you recognise.
   Until you have reviewed that list once, the program rule reports *could not check* rather than guessing.

## Change or remove

- Change the configuration: edit the file, then `Sysmon64.exe -c C:\Tools\Sysmon\sysmon-config.xml`.
- Remove Sysmon completely: `Sysmon64.exe -u`. The log and its events stay until Windows rotates them; clear them in Event
  Viewer if you want them gone. Sys will then report Sysmon as *not installed* again (a monitoring gap, not silence).
- Removing yourself from Event Log Readers: `Remove-LocalGroupMember -Group "Event Log Readers" -Member <your account>`,
  then sign out and in again.

## Not done by Mission Control

No agent, worker or collector in Mission Control installs Sysmon, changes its configuration, adds anyone to a group or
reads the Security log with elevated rights. If any of that is ever proposed, it needs your explicit approval and is
done by you.
