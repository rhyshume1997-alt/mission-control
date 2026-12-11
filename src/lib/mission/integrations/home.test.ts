import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { checkHaRequest, estimateTodayPence, evaluateHome, homeConfigSchema, parseStates, readEntity, statesUrl } from "./home.ts";

const fixture = (n: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8"));
const config = homeConfigSchema.parse(fixture("home-config.fixture.json"));
const parsed = parseStates(fixture("ha-states.fixture.json"));
assert.ok(parsed.ok);
const states = parsed.states;

describe("Home Assistant state parsing (recorded-shape fixture)", () => {
  it("reads /api/states and keeps only what it needs", () => {
    assert.equal(states.size, 8);
    assert.deepEqual(states.get("sensor.solar_power"), { entityId: "sensor.solar_power", state: "2.1", unit: "kW", updatedAt: Date.parse("2026-12-10T11:59:00+00:00") });
  });
  it("refuses a body that is not a state list, whole", () => {
    for (const body of [null, {}, "ok", [{}], [{ entity_id: "Bad Id", state: "1", attributes: {}, last_updated: "2026-12-10T11:59:00Z" }], [{ entity_id: "sensor.a", state: "1", attributes: {}, last_updated: "nope" }], { message: "401: Unauthorized" }]) {
      assert.equal(parseStates(body).ok, false, JSON.stringify(body));
    }
    assert.equal(parseStates(Array.from({ length: 5001 }, (_, i) => ({ entity_id: `sensor.s${i}`, state: "1", attributes: {}, last_updated: "2026-12-10T11:59:00Z" }))).ok, false);
  });
});

describe("Home Assistant readings", () => {
  it("normalises units: kW to W, Wh to kWh", () => {
    assert.deepEqual(readEntity(states, "a", "sensor.solar_power", "Solar", "power"), { id: "a", label: "Solar", ok: true, value: 2100, unit: "W", reason: null, updatedAt: Date.parse("2026-12-10T11:59:00+00:00"), reportedAt: null, liveAt: Date.parse("2026-12-10T11:59:00+00:00") });
    const wh = new Map(states).set("sensor.e", { entityId: "sensor.e", state: "1500", unit: "Wh", updatedAt: 0 });
    assert.equal(readEntity(wh, "e", "sensor.e", "E", "energy").value, 1.5);
  });
  it("never invents a value: missing, unavailable, wrong unit, non-numeric and out of range all fail", () => {
    const m = new Map(states);
    m.set("sensor.x1", { entityId: "sensor.x1", state: "12", unit: "V", updatedAt: 0 });
    m.set("sensor.x2", { entityId: "sensor.x2", state: "lots", unit: "W", updatedAt: 0 });
    m.set("sensor.x3", { entityId: "sensor.x3", state: "250", unit: "%", updatedAt: 0 });
    m.set("sensor.x4", { entityId: "sensor.x4", state: "1e3", unit: "W", updatedAt: 0 });
    m.set("sensor.x5", { entityId: "sensor.x5", state: "idle", unit: null, updatedAt: 0 });
    for (const [entity, kind] of [["sensor.nope", "power"], [undefined, "power"], ["sensor.solar_energy_today", "energy"], ["sensor.x1", "power"], ["sensor.x2", "power"], ["sensor.x3", "percent"], ["sensor.x4", "power"], ["sensor.x5", "status"]] as const) {
      const r = readEntity(m, "r", entity, "R", kind);
      assert.equal(r.ok, false, `${entity}`);
      assert.equal(r.value, null);
      assert.ok(r.reason);
    }
    assert.equal(readEntity(states, "s", "binary_sensor.sunshine_running", "S", "status").value, true);
  });
  it("evaluates the mapped groups, and leaves unmapped groups not configured", () => {
    const groups = evaluateHome(config, states);
    assert.deepEqual(groups.map((g) => [g.id, g.configured, g.readings.filter((r) => r.ok).length, g.readings.length]), [["electricity", true, 2, 2], ["solar-battery", true, 3, 4], ["sunshine", true, 1, 1]]);
    const none = evaluateHome(homeConfigSchema.parse({ haUrl: "https://ha.example.test" }), states);
    assert.ok(none.every((g) => !g.configured && g.readings.length === 0));
  });
  it("estimates cost only from a real reading and the owner's tariff", () => {
    assert.equal(estimateTodayPence(config.tariff, 8.4), 259);
    assert.equal(estimateTodayPence(config.tariff, null), null);
    assert.equal(estimateTodayPence(undefined, 8.4), null);
  });
});

describe("home configuration and request allowlist", () => {
  it("accepts the owner's mapping and tariff and refuses anything else", () => {
    assert.ok(homeConfigSchema.safeParse(fixture("home-config.fixture.json")).success);
    for (const patch of [{ extra: 1 }, { entities: { solar: { power: "light.hall" } } }, { entities: { solar: { power: "sensor.A B" } } }, { tariff: { currency: "USD", unitRatePencePerKwh: 1, standingChargePencePerDay: 1 } }, { tariff: { currency: "GBP", unitRatePencePerKwh: -1, standingChargePencePerDay: 1 } }, { tariff: { currency: "GBP", unitRatePencePerKwh: 1, standingChargePencePerDay: 9999 } }, { vendorCloud: "https://x.example.test" }]) {
      assert.equal(homeConfigSchema.safeParse({ ...(fixture("home-config.fixture.json") as object), ...patch }).success, false, JSON.stringify(patch));
    }
  });
  it("allows only GET /api/states on the configured address", () => {
    const base = "https://ha.example.test:8123";
    assert.ok(checkHaRequest(base, "GET", statesUrl(base)).ok);
    for (const [m, u] of [["POST", statesUrl(base)], ["GET", `${base}/api/services/light/turn_on`], ["GET", `${base}/api/states/light.hall`], ["GET", `${base}/api/states?x=1`], ["GET", `${base}/api/config`], ["GET", "https://evil.example.test/api/states"], ["GET", "https://u:p@ha.example.test:8123/api/states"], ["DELETE", `${base}/api/states/light.hall`]] as const) {
      assert.equal(checkHaRequest(base, m, u).ok, false, `${m} ${u}`);
    }
  });
});

describe("sensor freshness uses Home Assistant's own last_updated", () => {
  const NOW = Date.parse("2026-12-10T12:00:00Z");
  const one = (state: string, unit: string, ageMs: number) => new Map([["sensor.x", { entityId: "sensor.x", state, unit, updatedAt: NOW - ageMs }]]);
  it("fresh readings count, and carry their source update time", () => {
    const r = readEntity(one("500", "W", 60_000), "p", "sensor.x", "P", "power", NOW);
    assert.equal(r.ok, true);
    assert.equal(r.updatedAt, NOW - 60_000);
  });
  it("an old power reading is not current, even though it was just fetched", () => {
    const r = readEntity(one("500", "W", 16 * 60_000), "p", "sensor.x", "P", "power", NOW);
    assert.equal(r.ok, false);
    assert.equal(r.value, null);
    assert.match(r.reason!, /too old to count as current/);
    assert.equal(r.updatedAt, NOW - 16 * 60_000, "the source time is still shown");
  });
  it("has a limit per kind: energy and battery charge are more lenient than power, on/off most of all", () => {
    assert.equal(readEntity(one("5", "kWh", 90 * 60_000), "e", "sensor.x", "E", "energy", NOW).ok, true);
    assert.equal(readEntity(one("5", "kWh", 3 * 3_600_000), "e", "sensor.x", "E", "energy", NOW).ok, false);
    assert.equal(readEntity(one("50", "%", 90 * 60_000), "s", "sensor.x", "S", "percent", NOW).ok, true);
    assert.equal(readEntity(one("50", "%", 3 * 3_600_000), "s", "sensor.x", "S", "percent", NOW).ok, false);
    assert.equal(readEntity(one("on", "", 20 * 3_600_000), "b", "sensor.x", "B", "status", NOW).ok, true, "an on/off state may sit unchanged for hours");
    assert.equal(readEntity(one("on", "", 30 * 3_600_000), "b", "sensor.x", "B", "status", NOW).ok, false);
  });
  it("a reading dated in the future is refused, beyond a small clock skew", () => {
    assert.equal(readEntity(one("500", "W", -2 * 60_000), "p", "sensor.x", "P", "power", NOW).ok, true);
    const r = readEntity(one("500", "W", -10 * 60_000), "p", "sensor.x", "P", "power", NOW);
    assert.equal(r.ok, false);
    assert.match(r.reason!, /in the future/);
  });
  it("evaluateHome with a clock marks every stale sensor not ok", () => {
    const old = evaluateHome(config, states, Date.parse("2026-12-11T12:00:00Z"));
    const all = old.flatMap((g) => g.readings);
    assert.ok(all.length > 0 && all.every((r) => !r.ok), "a day later every sensor is too old");
  });
});

describe("liveness: last_reported when present, last_updated otherwise", () => {
  const NOW = Date.parse("2026-12-10T12:00:00Z");
  const st = (updatedAgo: number, reportedAgo?: number) => new Map([["sensor.x", { entityId: "sensor.x", state: "0", unit: "W", updatedAt: NOW - updatedAgo, ...(reportedAgo === undefined ? {} : { reportedAt: NOW - reportedAgo }) }]]);
  it("parses last_reported when HA provides it, and tolerates its absence", () => {
    const item = (extra: object) => [{ entity_id: "sensor.a", state: "1", attributes: {}, last_updated: "2026-12-10T11:00:00Z", ...extra }];
    const withIt = parseStates(item({ last_reported: "2026-12-10T11:59:00Z" }));
    assert.ok(withIt.ok && withIt.states.get("sensor.a")!.reportedAt === Date.parse("2026-12-10T11:59:00Z"));
    const without = parseStates(item({}));
    assert.ok(without.ok && without.states.get("sensor.a")!.reportedAt === undefined);
    assert.equal(parseStates(item({ last_reported: "nope" })).ok, false);
  });
  it("a steady sensor that keeps reporting stays fresh though last_updated is hours old", () => {
    const r = readEntity(st(6 * 3_600_000, 60_000), "p", "sensor.x", "P", "power", NOW);
    assert.equal(r.ok, true);
    assert.equal(r.updatedAt, NOW - 6 * 3_600_000, "last changed is still what is displayed");
    assert.equal(r.liveAt, NOW - 60_000);
  });
  it("an old last_reported with a recent last_updated is stale: last_reported wins, it is not a maximum", () => {
    const r = readEntity(st(60_000, 2 * 3_600_000), "p", "sensor.x", "P", "power", NOW);
    assert.equal(r.ok, false);
    assert.equal(r.liveAt, NOW - 2 * 3_600_000);
  });
  it("is stale when neither time is recent", () => {
    const r = readEntity(st(6 * 3_600_000, 2 * 3_600_000), "p", "sensor.x", "P", "power", NOW);
    assert.equal(r.ok, false);
    assert.match(r.reason!, /last reported 120 minutes ago/);
  });
  it("without last_reported it falls back to last_updated and says so", () => {
    const r = readEntity(st(6 * 3_600_000), "p", "sensor.x", "P", "power", NOW);
    assert.equal(r.ok, false);
    assert.match(r.reason!, /no last_reported time, so the change time is used/);
    assert.equal(r.reportedAt, null);
  });
  it("a last_reported in the future is refused", () => {
    const r = readEntity(st(60_000, -30 * 60_000), "p", "sensor.x", "P", "power", NOW);
    assert.equal(r.ok, false);
    assert.match(r.reason!, /in the future/);
  });
});
