# Command Centre and hardware telemetry

Open `/kiosk?mode=command` (also `ambient`, `universe`). Without `mode`, the original kiosk panels show. The mode is remembered on the tablet.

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

Owner step to enable HWiNFO readings: in HWiNFO64 Settings, tick "Shared Memory Support". This is the owner's setting; nothing here changes it.

## Thresholds file

`<data folder>/telemetry-thresholds.json`, at most 16 KB. Problems are reported on the screen and never stop the feed. Keys follow the sensor registry (for example `gpu.temp`). A temperature limit is only used if you set it.

## Collector overhead (measured, busy machine)

With `collectors/measure_overhead.py` over 5 cycles: the new readings (nvidia-smi plus HWiNFO read) cost a mean 0.05 s CPU and about 1 KiB of disk I/O per cycle. The legacy Windows cycle cost a mean 8.5 s CPU because it starts about eight PowerShell processes. Merging them into one call would cut that; not done here.

## Tablet feed scope: NEW SCOPE NEEDING CHATGPT REVIEW

`GET /api/v1/tablet/feed` is new. Design:

- Needs a signed-in viewer or operator session. No session gives 401. Any method except GET gives 405. Responses are `no-store`.
- It is read-only and holds counts, states, readings and short ranked briefing text. It omits task titles, reasons that can carry task text, message content, credentials, addresses, file paths and drive serial numbers.
- The desktop companion's viewer-device token is not accepted here and was not widened.
- Unattended tablets never hold operator credentials: use a viewer account. The tablet cannot approve or change anything; Ozo's sheet points to the normal assistant sign-in.
- Tests: `src/lib/mission/host/tablet-feed.test.ts`.

## Testing status

Nothing here has been tested on the physical tablet. See `docs/TABLET-ACCEPTANCE.md`.
