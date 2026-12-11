# Energy intelligence

Read only. Mission Control shows what the house, solar, EV charger and computers use and cost. It never switches a device on or off and never buys anything.

## What it shows (`/energy`, operator only)

- Current flows between solar, grid, house, EV charger, computers and a future battery. Lines are drawn only for readings that exist. With no reading a box says "no reading".
- History charts (hourly, daily, weekly, monthly), costs, recommended times, unusual use, and a home battery "what if".
- In production the page says **Not configured** until Home Assistant energy sensors exist. A button previews it with demonstration data. The demonstration is invented, carries a banner, is refused on a production host (needs `MC_ENERGY_DEMO=1` on a preview or simulated host), and gives Ozo no facts.

## Labels

Every figure is one of: **measured** (a sensor), **component telemetry** (CPU or GPU power: not wall consumption, never used as running cost), **estimate** (from readings plus assumptions), **forecast** (upcoming prices, recommended windows), **illustrative scenario** (a battery that is not installed). Each carries its method and assumptions ("How this was worked out"). Missing inputs give "Unavailable" with the reason, never a guess or a zero.

## Sources

Home Assistant entities from the home integration (`docs/HOME-INTEGRATIONS.md`): electricity power (treated as grid power, positive importing), solar, battery. Not yet wired to the page: EV charger (for example Zaptec through Home Assistant), wall-meter entities, and stored half-hourly history. Home Assistant gives current values only, so until a history store exists the history, cost, bill and battery sections say so. The pure library already handles all of them (`src/lib/mission/energy/`) and is tested with fixtures.

## Library (`src/lib/mission/energy/`)

- `time.ts`: Europe/London via the platform time zone data. Clock-change days have 23 or 25 hours (46 or 50 half-hour slots); a time in the skipped hour does not exist, one in the repeated hour has two instants.
- `tariff.ts`: flat, time-of-use (London wall-clock bands) and half-hourly rates, standing charge, export rate. Owner entered or supplier fixture; nothing is fetched or invented. Unknown rate gives null.
- `intervals.ts`: power samples to half-hour energy. Gaps over 15 minutes are not filled; a slot is complete at 95 percent coverage; incomplete slots are left out and counted.
- `flows.ts`: import, export, solar, house use, self-use, export revenue, EV cost, wall-metered workstation and server cost, CPU and GPU telemetry.
- `windows.ts`: cheapest windows, recommended EV, AI and render times with the saving from shifting.
- `unusual.ts`: median of the same London hour on earlier weekdays or weekends, plus a stated allowance; needs 7 comparable hours.
- `bill.ts`: monthly estimate from complete days so far (needs 3).
- `battery.ts`: replays history with a battery of a given size; payback needs an entered installed cost.
- `view.ts`: builds the page view and `energySummaryForOzo()` (facts with labels and freshness, the unavailable list, and a notice).

## Route

`GET /api/v1/energy` (operator only, 404 otherwise, 405 for other methods). `?demo=1` only where `MC_ENERGY_DEMO=1` on a preview or simulated host.

## Tests

`node --test src/lib/mission/energy/*.test.ts src/lib/mission/host/energy-host.test.ts`, including both clock-change days, tariff edges and missing data.

## Conventions and completeness

- **Battery power:** positive means discharging into the house, negative means charging. House load is grid plus solar plus battery. If your Home Assistant sensor reports the other way round, set `powerPositiveMeans: "charging"` on the battery entry in the home config and it is flipped on the server.
- **Completeness:** import, export and solar are counted separately. A bucket's expected slots come from the real timeline (46 on the spring clock change, 50 on the autumn one), so a missing timestamp counts as missing. Only days with a complete, priced import record enter the monthly bill projection. When both export readings and an export tariff are configured, a day with incomplete or unpriced export is excluded from the monthly projection. When export revenue cannot be stated at all, the projection and the so-far figure are labelled as import plus standing charge with export not deducted. Export revenue is worked out slot by slot at the export rate in force; an unknown rate makes it unavailable, never zero. Partial costs say how many slots were included and left out. The battery scenario starts empty again after any gap in the readings.
- **Ozo** only ever receives `energySummaryForOzo()`: labelled facts with period, method and assumptions, the unavailable list with reasons, and freshness. A demonstration view gives it no facts.
