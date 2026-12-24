# Command Centre and hardware telemetry

Open `/kiosk?mode=command` (also `glance`, `ambient`, `universe`). Without `mode`, the original kiosk panels show. The mode is remembered on the tablet.

## Glance: the walk-in screen

`/kiosk?mode=glance` shows six things big enough to read from the doorway: electricity, what is coming up for renewal, what
needs your OK, anything wrong, the computers, and which AIs are working. It reads the same tablet feed as the other modes and
follows the rules below, so a missing reading is a dash and a reason. The wording is in `src/lib/mission/tablet/glance.ts`.

- **Electricity** says "Not set up" until Home Assistant supplies a usage reading (`docs/ENERGY.md`).
- **Coming up** is a list you type on the tablet: a name, a date, and once, monthly or yearly. It is kept in that browser only
  (`mc-glance-renewals-v1`) and is never sent to Mission Control, so the feed still carries no free text. Clearing the
  browser's data removes it. Nothing looks up renewal dates for you.

## Honesty rules

- Every reading carries a source, a unit, the time it was measured and an availability: live, stale, unavailable or unsupported.
- A stale or missing reading shows a dash and the reason. The number is never shown as current.
- Coolant is never a CPU temperature. A pump speed is only shown if HWiNFO labels a reading as a pump.
- No universal "safe temperature" is built in. Limits come from `telemetry-thresholds.json` in Mission Control's data folder; a sensor with no limit shows "No limit set". Unverified sensors can only warn.
- Security says "Nothing flagged" only from a current reading. VPN shows "not reported".
- Energy shows "Not configured" until a home or energy source is set up.
- Characters other than Ozo appear only when the feed says they are really working or waiting. Ozo's idle bob is decorative and has no work ring.

## Sources

| Reading | Source | Status on the build PC |
| --- | --- | --- |
| GPU use, temperature, power, memory, clocks, fan | `nvidia-smi` (rate limited to every 10 s) | Verified live |
| CPU use, memory, disks, network, uptime | Windows counters and CIM (existing collector) | Verified live |
| CPU temperature, package power, clocks, pump, coolant, fans, drive temperatures | HWiNFO shared memory `Global\HWiNFO_SENS_SM2`, read only | Unavailable: shared memory not enabled |
| GPU hotspot | none (nvidia-smi has no hotspot field; its `tlimit` is a margin, shown as such) | Unsupported |
| Resolve running, game running | Process names (`MC_GAME_PROCESSES`, comma separated, for games) | Resolve checked; game unknown unless set |
| Lenovo | What the existing Linux collector reports | Not connected on the build PC |

Owner step to enable HWiNFO readings: in HWiNFO64 Settings, tick "Shared Memory Support". (The tablet only says "HWiNFO readings unavailable"; the collector keeps the detailed reason.) This is the owner's setting; nothing here changes it.

## Thresholds file

`<data folder>/telemetry-thresholds.json`, at most 16 KB. Problems are reported on the screen and never stop the feed. Keys follow the sensor registry (for example `gpu.temp`). A temperature limit is only used if you set it.

## Collector overhead (measured, busy machine)

With `collectors/measure_overhead.py` over 5 cycles: the new readings (nvidia-smi plus HWiNFO read) cost a mean 0.05 s CPU and about 1 KiB of disk I/O per cycle. The legacy Windows cycle cost a mean 8.5 s CPU because it starts about eight PowerShell processes. Merging them into one call would cut that; not done here.

## Tablet feed scope: NEW SCOPE NEEDING CHATGPT REVIEW

`GET /api/v1/tablet/feed` is new. Design, after the first review:

- **Who may read it.** The operator, the tablet login, and a viewer account the owner has named. An ordinary viewer gets 403. No session gets 401. Collector, worker, companion and viewer-device tokens get 401. Any method but GET gets 405. Responses are `no-store`.
- **The tablet login (the usual way).** Settings, Tablet login: the owner chooses a password and types it on the tablet. No server setting or restart. It is one fixed, reserved account (`src/lib/mission/host/tablet-login.ts`), stored as a viewer but refused everywhere except the tablet feed, its own session, health, sign-in and sign-out, by one check at the top of the router, so a route added later is refused too. Changing or removing the password signs every tablet out. The owner's own password is refused. Restoring a server version from before this login leaves the account as an ordinary viewer that cannot read the feed: remove it first.
- **Authorising another viewer account.** Create a viewer account in Mission Control as usual, then set `MC_TABLET_VIEWERS` on the server to its email address (comma separated for up to eight) and restart. No database change is involved. Remove the address and restart to withdraw access.
- **No free text from other systems.** The feed is built field by field from an allowlist, never by spreading an upstream object. Every reason is a fixed code with a fixed message (for example `hwinfo_unavailable`: "HWiNFO readings unavailable."; `stale`; `unsupported`; `source_error`), and threshold results are fixed codes plus the owner's own numeric limit. A collector's own wording, such as the HWiNFO shared-memory hint, stays on the operator pages and in the collector log.
- **Fixed labels.** Disks, drives and fans are renumbered ("Disk used 1"), so no mount, path, drive name or serial is sent. Services use fixed names (n8n automation, Home Assistant, Notifications, Uptime Kuma) and category rows (Device collectors, Workers, Business integrations); everything else counts only. Energy keeps seven known sensor kinds with fixed labels and units and numeric values only; no entity IDs. Each energy reading is current only by its own sensor's update time from Home Assistant (15 minutes for power, 2 hours for energy and battery charge, 24 hours for on/off; a missing or future time is not current), and "not updated" is reported apart from "no update time". The fetch time is only an extra guard. Grouped service rows show the worst state, any stale flag and the oldest evidence time. All lookups use own properties only, so ids such as `constructor` or `__proto__` are grouped as "Other services". Security uses a fixed set of labels, fixed values and counts. Threshold file problems are a count.
- **Sys's findings.** An open finding of medium severity or above appears as its rule's fixed title (`src/lib/mission/sys/rules.ts`), such as "A device on the tailnet is not on the approved list". Only rule ids are read from the database, so no device, path or evidence is sent. Acknowledging it on the Security page takes it off the tablet. Low findings and "monitoring stopped" stay on the Security page.
- **What it omits.** Task, mission and conversation titles, approval text, container, monitor and workflow names, addresses, file paths, email addresses, tokens and drive serial numbers.
- It is read-only. The desktop companion's viewer-device token is not accepted here and was not widened. Unattended tablets never hold operator credentials; use the tablet login. The tablet cannot approve or change anything.
- Tests: `src/lib/mission/host/tablet-feed.test.ts` (who may read it) and the sentinel tests in `src/lib/mission/tablet/tablet.test.ts`, which plant a task title, address, Windows path, email, token-shaped string and container name in every upstream text field and check none appears in the feed or briefing.

## Testing status

Nothing here has been tested on the physical tablet. See `docs/TABLET-ACCEPTANCE.md`.
