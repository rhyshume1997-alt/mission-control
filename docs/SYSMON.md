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

## The radar and the observatory (Security page, owner only)

The Security page has three views: Incidents (the page as it was), **Radar** and **Observatory**. Both new views only read
records Mission Control already holds. They scan nothing, probe nothing and collect nothing new, and they make no network
calls. Only the signed-in operator can see them (the same rule as every other Sys route; anyone else gets "not found"),
and the tablet viewer feed is unchanged: no device identity goes to it.

### What is on the radar

Every contact is a real record: a registered collector, a desktop worker, a tailnet device that Sys's inventory reading
lists, or an open or acknowledged Sys incident. The angle comes from a hash of the record's id, so a contact never moves.
The ring comes from recorded fields, not from a guess about what the device is: Windows collectors and workers are
*Mission Control hosts*, Ubuntu collectors are the *home lab*, a tailnet device you have approved is *network* (or *IoT
and other* when Tailscale reports a phone or an unfamiliar operating system), and a tailnet device you have not approved
is *unknown*. An incident sits on the ring for the source of its rule. A collector's own machine is not listed a second
time as a tailnet device. Revoked collectors and workers are left out.

The sweep is decoration. It is drawn from no data, it cannot create, move or light up a contact, and it stops when your
system asks for reduced motion. With no records the radar says "No devices recorded yet". There is no sound.

### The five states, kept apart

| State | Marker | What it means | What it does not mean |
| --- | --- | --- | --- |
| Reporting | filled circle | A fresh record exists (telemetry within three reporting intervals, a worker contact in the last two minutes, or a current inventory reading). | Not that the device is healthy or secure. |
| Stale | dashed circle | No recent telemetry. The last seen time is shown. | Not that the device is offline. |
| Offline (recorded) | square | A current reading explicitly says so: Tailscale's own online flag is false. | Silence never produces this. An old reading that says offline is shown as stale. |
| Unknown device | diamond | A tailnet device that is not on your approved list (or you have not reviewed that list yet). | Not that it is hostile. |
| Unresolved incident | triangle | A Sys incident that is open or acknowledged but not resolved, with its severity. The details panel and the table say which. | Not that the related device is compromised. |

Colour is never the only signal: each state has its own shape, a text label and a row in the table below the radar. An
unknown device that is also offline is shown as unknown, and its details say it is offline too.

Tailnet devices come from the **last successful** tailnet inventory. If a later reading could not read the tailnet
(unavailable or invalid), the devices stay on the radar, shown as stale from their last observation, and the observatory
counts that reading as a failure. Only a successful reading with an empty list removes them.
Sys's own retention now also keeps the latest reading whose tailnet was read successfully (one extra row per collector,
no migration), so a long run of failed readings cannot push it out. If no such reading is kept at all, the radar says
"Inventory history no longer available" for that collector instead of dropping its devices. A successful reading whose
list was cut short (`truncated`) is shown with a note that devices not listed may still exist. "Last" and "later" are
both ordered by the time Mission Control received the reading, then its id.

A banner at the top of both views says when the data is not real: **FIXTURE DATA** (a preview host, or the dev-only
`?fixture=1`) or **SIMULATED DATA** (a simulation host). It comes from the `provenance` field of the response
(`real`, `fixture` or `simulated`), not from how the page was opened. Real data shows no banner. Acknowledge is offered
only for real data.

### Details and actions

The details panel shows the id, kind, first seen, last seen, the source of the record, why it has that state and related
incidents (incidents whose recorded subject names that collector or device). The only action is the existing
**Acknowledge incident** button on an incident contact; it uses the same call as the incident list. There is nothing to
scan, ping or approve here. Approving a tailnet device is still done under "Known tailnet devices" in the Incidents view.
First seen for a tailnet device is the time Tailscale records for adding it, or "not recorded".

### The observatory

- Incidents first recorded in the last 24 hours and 7 days, by severity, and how many are open or acknowledged now. These are counts of retained records (counted in the database with no row limit): Sys keeps a bounded number of resolved incidents, so ones it no longer holds are not counted.
- For every collector: when it last sent telemetry and a 24-hour strip of how many records arrived each hour. Each hour is
  one of four things: it has records; it is **missing telemetry** (a confirmed gap inside the history Mission Control
  keeps); it is **not retained** (older than that history, shown as ?, never counted as missing); or it is before the host
  was registered. Failures are counted separately: records that say a reading **failed** (a Windows security reading, or
  an inventory reading, marked unavailable or invalid, including an inventory whose tailnet or ports part could not be
  read). A gap is not a failure and a failure is not a gap; the two are never added.
- What each host reports, from its latest telemetry sample: CPU use and temperature, memory, storage, network traffic,
  GPU, coolant temperature, pump speed, fans and containers. Anything not in the sample says **Not reported**. Nothing is
  substituted: a CPU temperature is never shown as coolant. A host with no sample says nothing is known.

Limits to know about: Mission Control keeps only the newest 200 telemetry samples, 600 inventory readings and 2,000
Windows security readings per collector. Once a stream has reached its limit, hours before the oldest of its newest kept
rows are marked not retained instead of missing. Inventory readings are kept to at most 602 per collector: the newest 600
plus the latest successful reading and the latest reading whose tailnet was read, which may be old. Those two protected
rows are single observations and never count as continuous history. The fixtures behind `/security?view=radar&fixture=1` (dev
server only, labelled FIXTURE DATA) are made up and never stored.

The two read routes are `GET /api/v1/sys/radar` and `GET /api/v1/sys/observatory`. They accept no query (anything else is
refused with 400), read only, and never run Sys's evaluation.
