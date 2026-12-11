import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { londonDaysIn, summariseFlows } from "./flows.ts";
import type { Slot } from "./intervals.ts";
import { parseTariff, type Tariff } from "./tariff.ts";
import { dayInfo, daySlots, HALF_HOUR_MS, addDays } from "./time.ts";

const tariff = (t: object): Tariff => { const r = parseTariff({ name: "T", source: "owner", standingChargePencePerDay: 50, import: { kind: "flat", pencePerKwh: 20 }, export: { kind: "flat", pencePerKwh: 10 }, ...t }); assert.ok(r.ok); return r.tariff; };
const series = (date: string, f: (i: number, start: number) => number | null, complete = true): Slot[] => daySlots(date).map((start, i) => { const kwh = f(i, start); return { start, end: start + HALF_HOUR_MS, kwh, coverage: kwh === null ? 0 : 1, complete: complete && kwh !== null }; });
const DAY = "2026-01-15";
const d = dayInfo(DAY);

describe("flows for an ordinary 24-hour day", () => {
  const s = summariseFlows({ from: d.startMs, to: d.endMs, tariff: tariff({}), gridImport: series(DAY, () => 0.5), gridExport: series(DAY, (i) => (i >= 20 && i < 30 ? 0.2 : 0)), solar: series(DAY, (i) => (i >= 20 && i < 30 ? 0.3 : 0)), ev: series(DAY, (i) => (i < 10 ? 1 : 0)), workstation: series(DAY, () => 0.1), cpu: series(DAY, () => 0.02) });
  const v = (f: unknown) => (f as { value: number }).value;
  it("measures import, export and solar, labelled measured", () => {
    assert.equal(v(s.importKwh), 24); assert.equal(s.importKwh.label, "measured");
    assert.equal(v(s.exportKwh), 2);
    assert.equal(v(s.solarKwh), 3);
  });
  it("prices import at 20p, adds the standing charge and subtracts export revenue, labelled estimate", () => {
    assert.equal(v(s.importCost), 4.8);
    assert.equal(v(s.standingCharge), 0.5);
    assert.equal(v(s.exportRevenue), 0.2);
    assert.equal(v(s.netCost), 5.1);
    for (const f of [s.importCost, s.standingCharge, s.exportRevenue, s.netCost]) assert.equal(f.label, "estimate");
    assert.ok(s.importCost.available && s.importCost.assumptions.length > 0 && s.importCost.method.length > 10);
  });
  it("works out house use and solar self-use under a stated assumption", () => {
    assert.equal(v(s.houseKwh), 24 + 3 - 2);
    assert.equal(v(s.solarUsedKwh), 1);
    assert.equal(v(s.solarSelfUsePct), 33.3);
    assert.ok(s.houseKwh.available && s.houseKwh.assumptions.some((a) => /battery/.test(a)));
  });
  it("costs EV charging and a wall-metered workstation", () => {
    assert.equal(v(s.evKwh), 10);
    assert.equal(v(s.evCost), 2);
    assert.equal(v(s.evAverageRate), 20);
    assert.equal(v(s.workstationKwh), 4.8);
    assert.equal(v(s.workstationCost), 0.96);
    assert.equal(s.serverKwh.available, false, "no server meter, so unavailable rather than zero");
  });
  it("labels CPU power as component telemetry and says it is not wall consumption", () => {
    assert.equal(s.cpuKwh.label, "component_telemetry");
    assert.ok(s.cpuKwh.available && /NOT what the wall socket supplies/.test(s.cpuKwh.assumptions.join(" ")));
    assert.equal(s.gpuKwh.available, false);
  });
});

describe("missing data is unavailable, never invented", () => {
  const base = { from: d.startMs, to: d.endMs };
  it("without a tariff, no cost exists but energy still does", () => {
    const s = summariseFlows({ ...base, tariff: null, gridImport: series(DAY, () => 1) });
    assert.equal(s.importKwh.available, true);
    for (const f of [s.importCost, s.standingCharge, s.netCost]) { assert.equal(f.available, false); assert.match((f as { reason: string }).reason, /tariff/i); }
  });
  it("without an export rate, export revenue is unavailable and the net cost says so", () => {
    const s = summariseFlows({ ...base, tariff: tariff({ export: undefined }), gridImport: series(DAY, () => 1), gridExport: series(DAY, () => 0.1) });
    assert.equal(s.exportRevenue.available, false);
    assert.equal(s.netCost.available, true);
    assert.ok(s.netCost.available && s.netCost.assumptions.join(" ").includes("No export revenue is included"));
  });
  it("with nothing configured, every figure is unavailable", () => {
    const s = summariseFlows({ ...base, tariff: null });
    for (const [k, f] of Object.entries(s)) if (typeof f === "object" && f !== null && "available" in f) assert.equal((f as { available: boolean }).available, false, k);
  });
  it("incomplete slots are left out and counted, not filled in", () => {
    const imp = series(DAY, () => 1);
    imp[5] = { ...imp[5]!, complete: false, coverage: 0.5 };
    imp[6] = { ...imp[6]!, kwh: null, complete: false, coverage: 0 };
    const s = summariseFlows({ ...base, tariff: tariff({}), gridImport: imp });
    assert.equal((s.importKwh as { value: number }).value, 46);
    assert.match((s.importKwh as { assumptions: string[] }).assumptions[0]!, /46 of 48/);
    assert.equal((s.importCost as { value: number }).value, 9.2);
  });
  it("house use is unavailable without export or solar, unless the owner says there is no solar", () => {
    assert.equal(summariseFlows({ ...base, tariff: tariff({}), gridImport: series(DAY, () => 1) }).houseKwh.available, false);
    assert.equal(summariseFlows({ ...base, tariff: tariff({}), gridImport: series(DAY, () => 1), gridExport: series(DAY, () => 0) }).houseKwh.available, false);
    const none = summariseFlows({ ...base, tariff: tariff({}), gridImport: series(DAY, () => 1), gridExport: series(DAY, () => 0), hasSolar: false });
    assert.equal((none.houseKwh as { value: number }).value, 48);
    assert.equal((none.solarKwh as { value: number }).value, 0);
  });
  it("slots with no known rate are excluded from cost, and said so", () => {
    const h = tariff({ import: { kind: "halfHourly", slots: daySlots(DAY).slice(0, 10).map((startMs) => ({ startMs, endMs: startMs + HALF_HOUR_MS, pencePerKwh: 10 })) } });
    const s = summariseFlows({ ...base, tariff: h, gridImport: series(DAY, () => 1) });
    assert.equal((s.importCost as { value: number }).value, 1);
    assert.match((s.importCost as { assumptions: string[] }).assumptions[0]!, /38 slots had no known rate/);
  });
  it("a period with no complete readings is unavailable", () => {
    const s = summariseFlows({ ...base, tariff: tariff({}), gridImport: series(DAY, () => null) });
    assert.equal(s.importKwh.available, false);
    assert.match((s.importKwh as { reason: string }).reason, /no complete readings/i);
  });
});

describe("clock-change days", () => {
  it("the 23-hour day has 46 slots, one calendar day of standing charge, and a time-of-use cost that follows real time", () => {
    const day = dayInfo("2026-03-29");
    const t = tariff({ import: { kind: "timeOfUse", bands: [{ from: "00:00", to: "05:00", pencePerKwh: 10 }, { from: "05:00", to: "24:00", pencePerKwh: 30 }] } });
    const s = summariseFlows({ from: day.startMs, to: day.endMs, tariff: t, gridImport: series("2026-03-29", () => 1), gridExport: series("2026-03-29", () => 0), hasSolar: false });
    assert.equal((s.importKwh as { value: number }).value, 46);
    assert.equal((s.standingCharge as { value: number }).value, 0.5);
    assert.equal((s.importCost as { value: number }).value, (8 * 10 + 38 * 30) / 100);
    assert.equal((s.houseKwh as { value: number }).value, 46);
  });
  it("the 25-hour day has 50 slots and the repeated hour is counted twice", () => {
    const day = dayInfo("2026-10-25");
    const s = summariseFlows({ from: day.startMs, to: day.endMs, tariff: tariff({}), gridImport: series("2026-10-25", () => 1) });
    assert.equal((s.importKwh as { value: number }).value, 50);
    assert.equal((s.importCost as { value: number }).value, 10);
  });
  it("counts London days across the changes and in partial periods", () => {
    assert.equal(londonDaysIn(dayInfo("2026-03-28").startMs, dayInfo("2026-03-31").startMs), 3);
    assert.equal(londonDaysIn(dayInfo("2026-10-24").startMs, dayInfo("2026-10-27").startMs), 3);
    assert.equal(londonDaysIn(dayInfo("2026-03-29").startMs + 3_600_000, dayInfo("2026-03-29").startMs + 7_200_000), 1);
    assert.equal(londonDaysIn(10, 10), 0);
    assert.equal(addDays("2026-03-28", 2), "2026-03-30");
  });
});
