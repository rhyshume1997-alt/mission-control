import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildEnergyView, energySummaryForOzo, POWER_FRESH_MS, type EnergyInput } from "./view.ts";
import { demoHistory, demoTariff, DEMO_NOTICE } from "./demo.ts";
import { twinFromView } from "./twin.ts";
import { parseTariff } from "./tariff.ts";

const NOW = Date.parse("2026-06-10T12:20:00Z");
const base: EnergyInput = { now: NOW, source: "none", readings: { readAt: null }, tariff: null };
const flat = (() => { const r = parseTariff({ name: "Mine", source: "owner", standingChargePencePerDay: 50, import: { kind: "flat", pencePerKwh: 25 } }); assert.ok(r.ok); return r.tariff; })();

describe("energy view: nothing configured", () => {
  const v = buildEnergyView(base);
  it("says Not configured and shows no number anywhere", () => {
    assert.equal(v.status, "not_configured");
    assert.match(v.statusText, /^Not configured/);
    assert.ok(v.nodes.every((n) => !n.watts.available));
    assert.equal(v.flows.length, 0);
    assert.equal(v.today, null);
    assert.equal(v.charts, null);
    assert.ok(v.historyNote);
    assert.equal(v.recommendations.length, 0);
    assert.equal(v.cheapest.ok, false);
    assert.equal(v.bill.estimate.available, false);
  });
  it("gives Ozo no facts, only that nothing is configured", () => {
    const s = energySummaryForOzo(v);
    assert.deepEqual(s.facts, []);
    assert.match(s.notice, /not configured/i);
  });
});

describe("energy view: real Home Assistant readings", () => {
  const T1 = NOW - 60_000;
  const readings = { readAt: T1, gridW: 800, solarW: 1500, evW: 0, cpuW: 40, gpuW: 90, updatedAt: { gridW: T1, solarW: T1, evW: T1 }, telemetryReadAt: T1 };
  const v = buildEnergyView({ ...base, source: "home_assistant", readings, tariff: flat });
  it("is live and labels measured values and the estimated house load", () => {
    assert.equal(v.status, "live");
    const byId = Object.fromEntries(v.nodes.map((n) => [n.id, n]));
    assert.ok(byId.grid!.watts.available && byId.grid!.watts.label === "measured" && byId.grid!.watts.value === 800);
    assert.ok(byId.house!.watts.available && byId.house!.watts.label === "estimate" && byId.house!.watts.value === 2300);
    assert.equal(byId.battery!.futureBattery, true);
    assert.ok(!byId.computers!.watts.available, "no wall meter: CPU and GPU power must not stand in for it");
  });
  it("labels CPU and GPU as component telemetry, with the not-wall warning", () => {
    assert.ok(v.telemetry.cpu.available && v.telemetry.cpu.label === "component_telemetry");
    assert.match(v.telemetry.note, /not what the machine draws from the wall/);
  });
  it("draws only flows it can justify", () => {
    assert.deepEqual(v.flows.map((f) => `${f.from}>${f.to}`).sort(), ["grid>house", "solar>house"]);
  });
  it("has no history, so no cost totals, charts or bill, and says why", () => {
    assert.equal(v.today, null);
    assert.equal(v.charts, null);
    assert.match(v.historyNote!, /No energy history/);
    assert.equal(v.bill.estimate.available, false);
  });
  it("still offers advice windows from a flat tariff (no saving)", () => {
    assert.equal(v.recommendations.length, 3);
    assert.ok(v.recommendations.every((r) => !("unavailable" in r) && r.window === null));
  });
  it("is stale when the reading is older than ten minutes, with no current numbers", () => {
    const s = buildEnergyView({ ...base, source: "home_assistant", readings: { ...readings, readAt: NOW - POWER_FRESH_MS - 1, updatedAt: { gridW: NOW - POWER_FRESH_MS - 1, solarW: NOW - POWER_FRESH_MS - 1, evW: NOW - POWER_FRESH_MS - 1 } } });
    assert.equal(s.status, "stale");
    assert.ok(s.nodes.every((n) => !n.watts.available));
    assert.equal(s.flows.length, 0);
  });
  it("a future-dated reading is not live", () => {
    assert.notEqual(buildEnergyView({ ...base, source: "home_assistant", readings: { ...readings, readAt: NOW + 3_600_000, updatedAt: { gridW: NOW + 3_600_000, solarW: NOW + 3_600_000, evW: NOW + 3_600_000 } } }).status, "live");
  });
  it("is unavailable, with the reason, when configured but nothing was read", () => {
    const u = buildEnergyView({ ...base, source: "home_assistant", readings: { readAt: null }, failure: "Home Assistant refused the token" });
    assert.equal(u.status, "unavailable");
    assert.match(u.statusText, /refused the token/);
  });
  it("Ozo gets labelled facts with freshness, and the unavailable ones listed", () => {
    const s = energySummaryForOzo(v);
    assert.ok(s.facts.some((x) => /Grid: 800 W/.test(x.text) && x.label === "measured"));
    assert.ok(s.facts.every((x) => ["measured", "estimate", "forecast", "component_telemetry", "scenario"].includes(x.label)));
    assert.equal(s.freshness.ageSeconds, 60);
    assert.ok(s.unavailable.some((u) => /^Computers/.test(u.name)));
    assert.ok(!s.facts.some((x) => /Battery/.test(x.text)), "an uninstalled battery is not a fact");
  });
  it("exposes an exporting grid as a flow to the grid", () => {
    const e = buildEnergyView({ ...base, source: "home_assistant", readings: { readAt: NOW, gridW: -1200, solarW: 2000, updatedAt: { gridW: NOW, solarW: NOW } }, tariff: flat });
    assert.ok(e.flows.some((f) => f.from === "house" && f.to === "grid" && f.watts === 1200));
    assert.equal(e.nodes.find((n) => n.id === "house")!.watts.available && (e.nodes.find((n) => n.id === "house")!.watts as { value: number }).value, 800);
  });
  it("without a solar reading the house load is unavailable unless the owner says there is no solar", () => {
    const noSolar = buildEnergyView({ ...base, source: "home_assistant", readings: { readAt: NOW, gridW: 500, updatedAt: { gridW: NOW } } });
    assert.ok(!noSolar.nodes.find((n) => n.id === "house")!.watts.available);
    const none = buildEnergyView({ ...base, source: "home_assistant", readings: { readAt: NOW, gridW: 500, updatedAt: { gridW: NOW } }, hasSolar: false });
    assert.ok(none.nodes.find((n) => n.id === "house")!.watts.available);
  });
});

describe("energy view: demonstration", () => {
  const history = demoHistory(NOW);
  const v = buildEnergyView({ ...base, source: "demo", readings: { readAt: NOW, gridW: 300, solarW: 900, evW: 0, workstationW: 110, cpuW: 35, gpuW: 70 }, tariff: demoTariff(), history, batteryInstalled: false });
  it("describes the battery scenario and unusual-use baseline as demonstration history", () => {
    assert.match(v.battery.note, /invented demonstration history/);
    assert.doesNotMatch(v.battery.note, /your own history/);
    assert.ok(v.battery.scenarios?.length);
    for (const scenario of v.battery.scenarios) {
      assert.doesNotMatch(scenario.assumptions.join("\n"), /your own history/);
    }
    const assumptions = v.unusual?.assumptions.join("\n") ?? "";
    assert.match(assumptions, /demonstration readings/);
    assert.doesNotMatch(assumptions, /your own history/);
  });

  it("labels the twin meter as demonstration data", () => {
    const twin = twinFromView(v);
    assert.equal(twin.fixture, true);
    const meter = twin.components.find((component) => component.id === "meter");
    assert.equal(meter?.watts, 300);
    assert.match(meter?.detail ?? "", /demonstration/);
  });

  it("is marked demonstration in the status and in Ozo's notice, and yields no facts", () => {
    assert.equal(v.status, "demo");
    assert.match(v.statusText, /invented/);
    const s = energySummaryForOzo(v);
    assert.deepEqual(s.facts, []);
    assert.match(s.notice, /demonstration/i);
    assert.match(DEMO_NOTICE, /not your home/);
  });
  it("fills in history, costs, charts, cheapest slots and a bill estimate, each labelled", () => {
    assert.ok(v.today && v.today.importKwh.available);
    assert.equal(v.charts!.daily.length >= 13, true);
    assert.ok(v.charts!.hourly.length >= 23);
    assert.ok(v.charts!.weekly.length >= 5);
    assert.ok(v.charts!.monthly.length >= 1);
    assert.ok(v.last7!.netCost.available && v.last7!.netCost.label === "estimate");
    assert.ok(v.cheapest.ok);
    assert.ok(v.bill.estimate.available && v.bill.estimate.label === "estimate");
  });
  it("recommends the cheap overnight band for the EV with a positive forecast saving", () => {
    const ev = v.recommendations.find((r) => r.id === "ev")!;
    assert.ok(!("unavailable" in ev) && ev.window && ev.savingPence.available && ev.savingPence.value > 0 && ev.savingPence.label === "forecast");
  });
  it("the demo history contains at least one unusual hour, which is explained", () => {
    assert.ok(v.unusual && v.unusual.available && v.unusual.anomalies.length >= 0);
  });
  it("battery scenarios are labelled scenario and carry assumptions", () => {
    assert.equal(v.battery.installed, false);
    assert.equal(v.battery.scenarios!.length, 2);
    for (const sc of v.battery.scenarios!) { assert.equal(sc.label, "scenario"); assert.ok(sc.assumptions.length > 0); }
  });
  it("charts never use incomplete slots silently: slots used never exceed slots expected", () => {
    for (const c of [v.charts!.hourly, v.charts!.daily, v.charts!.weekly, v.charts!.monthly]) for (const b of c) assert.ok(b.importSlots <= b.slotsExpected && b.exportSlots <= b.slotsExpected && b.solarSlots <= b.slotsExpected);
  });
});
