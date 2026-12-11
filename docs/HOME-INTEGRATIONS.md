# Home integrations

Home Assistant, electricity usage and tariff, solar and battery, the Sunshine/Moonlight host, and central notifications are entries in the five-state model (see `docs/INTEGRATIONS.md`). Each shows **Not configured** until real configuration exists on the server. Nothing is read from a vendor cloud, and no new external provider is called.

**Status: built and tested against recorded-shape fixtures only.** The fixtures (`src/lib/mission/integrations/fixtures/ha-states.fixture.json`, `home-config.fixture.json`) follow Home Assistant's documented `GET /api/states` shape and are named as fixtures. They are not recordings of your Home Assistant. Fixture data can never make an entry Connected or Operational, and a fixture-backed host shows no readings at all. The client has not been run against a real Home Assistant.

## How it works

* One read-only call: `GET <address>/api/states` with `Authorization: Bearer <token>`. The client refuses every other method, path or query before connecting (tested).
* Solar and battery come from the Home Assistant entities you name, so any inverter or battery that Home Assistant already understands works without a vendor cloud.
* The tariff is typed in by you. It is never fetched. The screen shows an estimate of today's cost only when it has both a real "used today" reading and your tariff, and says it is an estimate.
* Strict checks on every reading: the entity must exist, must not be `unavailable` or `unknown`, must be a number in an expected unit (power W or kW, energy kWh or Wh, charge %) and in a sensible range. An entity that fails gives no value and a failed check, so its group is Degraded with the reason. Other groups are unaffected.
* Freshness comes from the time Mission Control last read Home Assistant (a Home Assistant sensor that has not changed keeps its old timestamp, so the entity's own time is not used). If the last read is older than five minutes the entries are Degraded and marked stale.
* States: Home Assistant itself is Operational once the state list has been read and validated. Each group (electricity, solar and battery, Sunshine) is Operational only when every entity you mapped for it reads correctly.

## What you must supply

1. **Home Assistant address.** `https://...`, or `http://` to a private or Tailscale address literal such as `http://192.168.1.20:8123`. A name over plain `http` (for example `homeassistant.local`) is refused. Reach it over your LAN or tailnet only.
2. **A long-lived access token**, made for this alone (your Home Assistant profile, Security, Long-lived access tokens). Put it alone in a file readable only by the Mission Control service account (mode 0600), for example `/etc/mission-control/ha-token`. **Use a dedicated Home Assistant user for this token, never your own account or an administrator.** A token acts as the user who made it. Be clear about what a non-admin user can do: in a standard Home Assistant setup a user in the default Users group can read **and control every entity**, and a user in the Read-only group can read every entity. Neither is limited to the few entities Mission Control uses. Put the dedicated user in the **Read-only group at the least**. Limiting it to specific entities needs a custom permission policy in Home Assistant, which is set there, not here. Mission Control only ever sends GET to `/api/states`, but the token's real reach is whatever Home Assistant grants it. Make the token while signed in as that user, and revoke it if unused. Mission Control only ever sends GET to `/api/states`, but the token's real reach is set in Home Assistant, not here.
3. **A configuration file** (no secrets), for example `/etc/mission-control/home.json`:

```json
{
  "haUrl": "https://homeassistant.tailnet.ts.net:8123",
  "entities": {
    "electricity": { "power": "sensor.house_power", "energyToday": "sensor.house_energy_today" },
    "solar": { "power": "sensor.solar_power", "energyToday": "sensor.solar_energy_today" },
    "battery": { "stateOfCharge": "sensor.battery_charge", "power": "sensor.battery_power" },
    "sunshine": { "status": "binary_sensor.sunshine_running" }
  },
  "tariff": { "currency": "GBP", "unitRatePencePerKwh": 25.5, "standingChargePencePerDay": 45.2 }
}
```

Every group and every entity is optional; leave out what you do not have. Entity ids must be `sensor.`, `binary_sensor.`, `switch.` or `input_boolean.`. Unknown keys are refused. The tariff numbers above are an example only: use your own.
4. **Environment:**

```
MC_HOME_CONFIG_FILE=/etc/mission-control/home.json
MC_HA_TOKEN_FILE=/etc/mission-control/ha-token
```

Preview and simulation hosts ignore both. A bad configuration file stops the host starting, with a message that never contains the token.

## Per entry

| Entry | What you supply | Not configured until |
|---|---|---|
| Home Assistant | address and token file | both are set |
| Electricity usage and tariff | entities for power and/or energy used today; the tariff | at least one electricity entity is named |
| Solar and battery | entities for solar power or energy, battery charge or power | at least one is named |
| Sunshine and Moonlight host | a Home Assistant `on`/`off` entity that says Sunshine is running (for example a process sensor on the host) | the entity is named |
| Central notifications | a delivery channel decision. **No external channel exists to configure yet**, so it stays Not configured. Mission Control's in-app notifications are separate and are not an integration. | a channel is built and you set it up |

## How fresh a reading must be

Freshness comes from Home Assistant's own times for each sensor, never from when Mission Control fetched it. **Fetching `/api/states` does not refresh any sensor's times**: a fetch of an old state is still an old state.

* The page shows `last_updated` as "sensor last changed" (and `last_reported`, when Home Assistant provides it).
* Freshness is judged on `last_reported` when it is present, because a steady sensor (for example solar power reporting 0 W overnight) keeps reporting while `last_updated` does not move. If `last_reported` is absent, the cautious fallback is `last_updated`, and the reason says so. If neither is recent enough, the reading is stale.
* A reading older than its limit is not shown as current and counts as a failed check (so that group goes Degraded, never Operational): power 15 minutes, energy counters and battery charge 2 hours, on/off states 24 hours. A time more than 5 minutes in the future is refused.
* On the energy page each reading is judged on its own time, so one old sensor never hides the fresh ones.

A missing or unusable token file means no request is sent, so Home Assistant shows "Configured but unverified" with the reason, not Degraded.

## Checks once you have a token

1. Open Integrations. Home Assistant should read Operational, and each group you mapped too.
2. Check the readings against Home Assistant's own dashboard.
3. Rename an entity in the file to one that does not exist: that group should go Degraded, naming the reading, while the others stay Operational.
4. Revoke the token in Home Assistant: everything should go Degraded with "Home Assistant refused the token".
