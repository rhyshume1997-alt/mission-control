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

## Your energy file (tariff, assumptions, switches)

Set `MC_ENERGY_CONFIG_FILE` to a JSON file on the server. A worked example with **invented** numbers is in `docs/examples/energy-config.example.json`. No real price is stored in this repository, and nothing is ever fetched from a supplier. If the file is missing a required value, **nothing is assumed**: the page says Not configured, and a file that cannot be read is reported on the page and not half used.

| Field | Needed | Meaning |
| --- | --- | --- |
| `standingChargePencePerDay` | yes | Pence per day including VAT, as on your bill. |
| `import` | yes | The unit rate in pence per kWh. `{"kind":"flat","pencePerKwh":n}`, or `{"kind":"timeOfUse","bands":[{"from":"HH:MM","to":"HH:MM","pencePerKwh":n}]}` (London clock times; a band may cross midnight, for example 23:30 to 05:30, and the bands must cover the whole day once), or `{"kind":"halfHourly","slots":[{"start":"2030-01-01T00:00:00Z","pencePerKwh":n}]}` for agile-style prices you paste in (ISO time with a zone, on the half hour). |
| `export` | no | The export rate, same shapes. Without it, export revenue is Unavailable. |
| `tariffName` | no | A label for the page. |
| `devices.workstation`, `devices.server` | no | Your own watts at the wall (`idleWatts`, optional `loadedWatts` and `loadedHoursPerDay`) for a computer with no wall meter. Used only for an **estimate**, and labelled as one. |
| `battery` | no | `capacityKwh` and `installedCostGbp` for the what-if calculator (hypothetical). |
| `notify.ntfy` | no | `enabled` (off by default), `includePrices` (off by default), `quietFrom` and `quietTo` (London time). |

Prices only count where they are known. A half-hourly file knows prices only as far as you pasted them; a recommendation never uses a time with no price. On clock-change days a London day has 46 or 50 half-hour periods, and every calculation uses the real elapsed time.

## Advice (recommendations only)

`GET /api/v1/energy/recommendations` (operator only) returns plain-text forecasts such as "Cheapest 3 hours tonight: 01:00 to 04:00 (from your tariff file)", for Ozo and the briefing. The block length comes from the duration, or from the energy and charge rate (kWh divided by kW), and the cheapest **contiguous** stretch is chosen, not the cheapest single half hour. A flat tariff says no time is cheaper, but only when prices are known across the whole next day and at least two stretches can be compared. If your half-hourly file stops early, or only one stretch is priced, the text says how far prices are known and does not claim anything about the rest. The same response holds a **notification preview** built from your `notify.ntfy` switches. Energy for a job is costed half hour by half hour, with the last half hour only partly used (20 kWh at 7 kW is 2.857 hours), at the rate in force while it is drawn. When a window touches the hour that repeats when the clocks go back, each end shows GMT or BST. The page and this endpoint use one tariff: your file if there is one, otherwise the Home Assistant tariff entry, and the text says which. Mission Control builds the message but does not send it: there is no delivery channel yet (see `docs/HOME-INTEGRATIONS.md`). Nothing in this feature starts, stops or schedules the car, a battery, Home Assistant or the tariff.

Historical costs (measured readings at your tariff) are kept apart from forecasts (this month's bill with a range, the cheapest times, the battery what-if). The range is the average day moved by one standard deviation and needs five complete days.

## Digital twin (the Twin tab on /energy)

An **illustrative** model, labelled "Illustrative model, not your actual house layout". It is an original miniature (`art/twin/blender/gen_house.py` makes `public/twin/house.glb`; renders and the `.blend` are in `art/twin/renders`). It has solar panels, a meter and grid connection, an EV charger, a generic car, a server, a workstation, a router and a battery slot. A flat diagram with the same meaning is used when 3D is unavailable or reduced motion is on.

Each part and flow is one of five kinds, shown distinctly: **Measured** (a sensor reading with its observation time), **Derived** (arithmetic on named measurements), **Estimated** (stated assumptions and method), **Not measured** (unknown, drawn grey) and **Illustrative** (a labelled simulation, such as a battery slot with no battery).

- Lines **animate only for measured flows**: solar to house, grid import and export, EV charging, wall-metered computers, and a battery that is configured and readable.
- A flow with no usable reading is grey and says "Not measured". A reading that is too old is treated the same way, because the twin reads the already-checked values in the energy view and so keeps the per-sensor freshness rules.
- A source that is not connected (no solar, no battery installed) has no line.
- Battery sign convention is unchanged: positive is discharging into the house, negative is charging.
- The twin is separate from the tariff calculator: it shows power now and never prices anything.

## Owner checklist: what Mission Control needs from you

1. Your **supplier** and the **tariff type** (flat, time-of-use or half-hourly).
2. A **tariff file** (the fields above) with your own unit rates, standing charge and export rate.
3. Home Assistant entities, named in the home config (`docs/HOME-INTEGRATIONS.md`), for: **grid import power**, **grid export** (or a signed grid power), **solar generation**, and the **EV charger** power. Energy counters (kWh) for import, export and solar are needed for stored history.
4. For the EV charger: whether it is a **Zaptec** (through the Zaptec integration in Home Assistant) and the entity for its charging power.
5. For solar and any battery: the **inverter** make and its Home Assistant entities (generation power; battery power and charge level if you have a battery) and which sign your battery sensor uses.
6. Wall meters (smart plugs with power sensors) for the **workstation** and the **server**, or your own idle and loaded watts for the estimate.
7. Whether you want a **notification** (ntfy) preview, whether prices may appear in it, and your quiet hours.

Not yet wired to the page: Home Assistant entities for EV, wall meters and stored half-hourly history. Until they are, those parts of the twin show Not measured and the history sections say so.

## Tests

`node --test src/lib/mission/energy/*.test.ts src/lib/mission/host/energy-host.test.ts` now also covers the energy file (including a band crossing midnight), duration-aware cheapest windows, 23 and 25 hour days, computer cost without a meter, the bill forecast range, recommendation honesty, the notification builder and the twin state mapping (animation rule, grey links, stale sensors, battery sign).

## Battery what-if

The calculator sends your capacity and optional installed cost by POST (operator only), so they are not in a web address. They are not saved to your account or configuration. Bad values (capacity not above 0 and at most 100 kWh, cost not above 0 and at most 100000 pounds) are refused with the reason; nothing is filled in silently. Every figure you did not enter (usable share, round-trip efficiency, power limit, and the size when none is given) appears in the result as "Assumed: ...". The result stays Unavailable until there are at least seven days of stored import and export readings.

## Browser acceptance

`PW_CHROMIUM_EXE=<chromium or headless shell> node scripts/energy-browser-acceptance.ts <outDir>` starts a throwaway local host and checks Actual and Demo, in 3D and the flat diagram: the FIXTURE warning is visible above the model in Demo and absent in Actual, grey links say Not measured, beads move only for measured flows, and captions do not overlap.
