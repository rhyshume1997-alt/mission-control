# Solar and energy

## What is known

Panels are on the house. Nothing else is known: capacity, inverter maker and model, battery, import tariff, export tariff, smart meter access, or existing monitors. Those fields stay empty. The commissioning list is in [14-commissioning.md](14-commissioning.md).

## Integration order

1. Read the nameplate or the app you already use. That chooses the integration.
2. Prefer a documented Home Assistant integration or a documented local read-only API.
3. If the only option is a vendor cloud, it stays disabled until you accept that account.
4. Mission Control reads sensors. It does not log into the inverter and change limits, schedules, or battery mode.

Home Assistant documents integrations for SolarEdge (site API key, and a separate portal login for module layout), Fronius Solar API on devices that expose it, SMA Webconnect for devices that library supports (not every SMA product), and SolaX local HTTP for supported models. GivEnergy, FoxESS, Solis, Growatt, Huawei, Enphase, and Sunsynk are names to check after identification, not a menu to enable.

Modbus is a last resort, and only from a published map for that model. No guessed registers.

## Dashboard

Show, when a sensor exists: current generation in kW, energy in kWh for the period, grid import, grid export, site consumption, self-consumption, and inverter health. Savings and export income appear only after you enter a tariff, and they are labelled estimates. A forecast is a different series from the meter.

Battery state of charge, charge rate, and capacity stay off the page until a battery is confirmed.

## Flow diagram

Nodes: solar, house, homelab, grid import, grid export, and battery only if present. Arrows move only from a fresh measurement, or they are drawn as an estimate with the word estimate. Homelab watts are a slice of the house, not a second house. If only whole-home power exists, the homelab node shows unavailable rather than a copy of the house total.

Stale readings freeze the diagram and show the timestamp. A meter reset must not look like negative generation. Gaps stay gaps.

## Money

You enter import rate, export rate, standing charge, and the date each rate starts. The Smart Export Guarantee is a possible scheme, not your rate. Using surplus solar can reduce export income. The UI must not call that electricity free.

Projections use your history and your tariff. They are estimates.

## Scheduler

Recommendation only.

Inputs, each optional and each labelled missing when absent: solar now, house load, import, export, forecast, tariffs, battery, a workload's expected watts and duration, desktop reachability, GPU temperature if reported, and your deadline.

A single high sample is not enough. Require a minimum surplus duration, a cooldown, and hysteresis so the advice does not flap. It never starts the job by itself in this phase. It never wakes the desktop, never powers the Lenovo or the desktop from a plug, and never changes the inverter.

Flexible work that may later be advised: batch inference, image generation, indexing, large downloads, and non-urgent builds. Not gaming, not a render you are watching, and not the backup that is your only copy in flight.

## Plugs

A UK smart plug is for lamps and small IT, after you confirm BS 1363, the amp rating, and a Home Assistant integration. A 13 A domestic plug is not the plan for an RTX 5080 system. Measure that machine with a meter rated for the load, or with a whole-home meter, not with a plug behind the PC.
