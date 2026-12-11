import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { estimateMonthlyBill } from "./bill.ts";
import { simulateBattery } from "./battery.ts";
import { detectUnusual } from "./unusual.ts";
import type { Slot } from "./intervals.ts";
import { parseTariff, type Tariff } from "./tariff.ts";
import { addDays, dayInfo, daySlots, HALF_HOUR_MS, HOUR_MS } from "./time.ts";

const T = (extra: object = {}): Tariff => { const r = parseTariff({ name: "T", source: "owner", standingChargePencePerDay: 50, import: { kind: "flat", pencePerKwh: 30 }, export: { kind: "flat", pencePerKwh: 10 }, ...extra }); assert.ok(r.ok); return r.tariff; };

describe("unusual consumption", () => {
  const day0 = "2026-01-05"; // a Monday
  const history = Array.from({ length: 14 }, (_, i) => addDays(day0, i)).flatMap((date) => daySlots(date).filter((_, k) => k % 2 === 0).map((startMs) => ({ startMs, kwh: 0.5 + ((startMs / HOUR_MS) % 3) * 0.01 })));
  const target = Date.parse("2026-01-19T14:00:00Z");
  it("flags a spike against the median of the same hour and explains it", () => {
    const r = detectUnusual(history, [{ startMs: target, kwh: 3.2 }], "grid import");
    assert.ok(r.available);
    assert.equal(r.anomalies.length, 1);
    const a = r.anomalies[0]!;
    assert.equal(a.kwh, 3.2);
    assert.ok(a.typicalKwh > 0.49 && a.typicalKwh < 0.53);
    assert.match(a.explanation, /Monday 14:00 used 3.2 kWh. The median for that hour over the last 10 weekday days/);
  });
  it("does not flag a normal hour", () => assert.equal((detectUnusual(history, [{ startMs: target, kwh: 0.55 }], "x") as { anomalies: unknown[] }).anomalies.length, 0));
  it("needs at least seven earlier comparable hours, else is unavailable", () => {
    const r = detectUnusual(history.slice(-30), [{ startMs: target, kwh: 9 }], "x");
    assert.equal(r.available, false);
    assert.equal(detectUnusual([], [{ startMs: target, kwh: 9 }], "x").available, false);
  });
  it("judges weekends against weekends and ignores non-finite values", () => {
    const sat = Date.parse("2026-01-24T14:00:00Z");
    assert.equal(detectUnusual(history, [{ startMs: sat, kwh: 3 }], "x").available, false, "only two earlier weekend days of history");
    const r = detectUnusual([...history, { startMs: 0, kwh: Number.NaN }], [{ startMs: target, kwh: Number.NaN }, { startMs: target, kwh: 3 }], "x");
    assert.ok(r.available && r.judged === 1);
  });
  it("uses London hours: a summer hour is compared with the same wall-clock hour", () => {
    const summer = Array.from({ length: 10 }, (_, i) => addDays("2026-06-01", i)).map((d) => ({ startMs: dayInfo(d).startMs + 13 * HOUR_MS, kwh: 1 }));
    const r = detectUnusual(summer, [{ startMs: dayInfo("2026-06-11").startMs + 13 * HOUR_MS, kwh: 5 }], "x");
    assert.ok(r.available && r.anomalies.length === 1);
  });
});

describe("monthly bill estimate", () => {
  const days = ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"].map((date) => ({ date, importPence: 400, exportPence: 40 }));
  it("projects standing charge for the whole month plus average daily energy cost", () => {
    const { bill, soFar } = estimateMonthlyBill(T(), days, Date.parse("2026-01-05T12:00:00Z"));
    assert.ok(bill.available);
    assert.equal(bill.value, (50 * 31 + 360 * 31) / 100);
    assert.equal(bill.label, "estimate");
    assert.ok(bill.assumptions.some((a) => /4 complete days/.test(a)));
    assert.ok(soFar.available && soFar.value === (4 * 360 + 4 * 50) / 100);
  });
  it("uses the right month length", () => {
    const feb = estimateMonthlyBill(T(), days, Date.parse("2026-02-10T12:00:00Z")).bill;
    assert.ok(feb.available && feb.value === (50 * 28 + 360 * 28) / 100);
  });
  it("is unavailable without a tariff or with fewer than three complete days, never a guess", () => {
    assert.equal(estimateMonthlyBill(null, days, 0).bill.available, false);
    const few = estimateMonthlyBill(T(), days.slice(0, 2), Date.parse("2026-01-05T12:00:00Z")).bill;
    assert.ok(!few.available && /at least 3/.test(few.reason));
    assert.equal(estimateMonthlyBill(T(), [{ date: "x", importPence: Number.NaN, exportPence: 0 }, ...days.slice(0, 2)], 0).bill.available, false);
  });
});

describe("home battery scenario", () => {
  const slots = (kwh: (i: number) => number, dates: string[]): Slot[] => dates.flatMap((d) => daySlots(d).map((start, i) => ({ start, end: start + HALF_HOUR_MS, kwh: kwh(i), coverage: 1, complete: true })));
  const dates = Array.from({ length: 10 }, (_, i) => addDays("2026-05-01", i));
  // Surplus 2 kWh exported across slots 24-27 (0.5 each); 2 kWh imported across slots 36-39 (0.5 each).
  const imp = slots((i) => (i >= 36 && i < 40 ? 0.5 : 0), dates);
  const exp = slots((i) => (i >= 24 && i < 28 ? 0.5 : 0), dates);
  const spec = { capacityKwh: 5, usableFraction: 1, roundTripEfficiency: 1, maxPowerKw: 5 };
  it("with perfect efficiency saves import rate minus export rate on the shifted energy", () => {
    const r = simulateBattery(spec, "solar_only", T(), imp, exp);
    assert.equal(r.label, "scenario");
    assert.ok(r.savedOverHistory.available);
    assert.equal(r.savedOverHistory.value, 10 * (2 * 30 - 2 * 10) / 100, "40p a day for 10 days");
    assert.ok(r.savedPerYear.available && Math.abs(r.savedPerYear.value - 146) < 0.01, "£0.40 x 365");
    assert.equal(r.paybackYears.available, false, "no installed cost entered, so no payback is invented");
  });
  it("applies round-trip efficiency", () => {
    const r = simulateBattery({ ...spec, roundTripEfficiency: 0.9 }, "solar_only", T(), imp, exp);
    assert.ok(r.savedOverHistory.available);
    assert.ok(Math.abs(r.savedOverHistory.value - (10 * (1.8 * 30 - 2 * 10)) / 100) < 0.01);
  });
  it("is limited by capacity and by power", () => {
    const small = simulateBattery({ ...spec, capacityKwh: 1 }, "solar_only", T(), imp, exp);
    assert.ok(small.savedOverHistory.available && Math.abs(small.savedOverHistory.value - (10 * 1 * 20) / 100) < 0.01);
    const slow = simulateBattery({ ...spec, maxPowerKw: 0.5 }, "solar_only", T(), imp, exp);
    assert.ok(slow.savedOverHistory.available && Math.abs(slow.savedOverHistory.value - (10 * 1 * 20) / 100) < 0.01, "0.25 kWh per half hour");
  });
  it("works out payback from an entered installed cost, and says when there is none", () => {
    const r = simulateBattery({ ...spec, installedCostGbp: 2920 }, "solar_only", T(), imp, exp);
    assert.ok(r.paybackYears.available && r.paybackYears.value === 20);
    const losing = simulateBattery({ ...spec, installedCostGbp: 2000 }, "solar_only", T({ import: { kind: "flat", pencePerKwh: 5 } }), imp, exp);
    assert.equal(losing.paybackYears.available, false);
    assert.match((losing.paybackYears as { reason: string }).reason, /would not pay back/);
  });
  it("cheap-grid mode needs differing prices and does nothing on a flat tariff", () => {
    const solarOnly = simulateBattery(spec, "solar_only", T(), imp, exp);
    const grid = simulateBattery(spec, "solar_and_cheap_grid", T(), imp, exp);
    assert.ok(solarOnly.savedOverHistory.available && grid.savedOverHistory.available);
    assert.equal(grid.savedOverHistory.value, solarOnly.savedOverHistory.value);
    const tou = T({ import: { kind: "timeOfUse", bands: [{ from: "00:00", to: "05:00", pencePerKwh: 8 }, { from: "05:00", to: "24:00", pencePerKwh: 32 }] } });
    const noImportAtNight = slots((i) => (i >= 36 && i < 40 ? 1 : 0), dates);
    const night = simulateBattery(spec, "solar_and_cheap_grid", tou, noImportAtNight, slots(() => 0, dates));
    assert.ok(night.savedOverHistory.available && night.savedOverHistory.value > 0, "buys at 8p and avoids 32p");
    const off = simulateBattery(spec, "solar_only", tou, noImportAtNight, slots(() => 0, dates));
    assert.ok(off.savedOverHistory.available && off.savedOverHistory.value === 0);
  });
  it("is unavailable without history, a tariff, an export rate or a sensible battery", () => {
    assert.equal(simulateBattery(spec, "solar_only", T(), imp.slice(0, 48 * 3), exp.slice(0, 48 * 3)).savedPerYear.available, false);
    assert.equal(simulateBattery(spec, "solar_only", null, imp, exp).savedPerYear.available, false);
    assert.equal(simulateBattery(spec, "solar_only", T({ export: undefined }), imp, exp).savedPerYear.available, false);
    assert.equal(simulateBattery({ ...spec, capacityKwh: 0 }, "solar_only", T(), imp, exp).savedPerYear.available, false);
    assert.equal(simulateBattery({ ...spec, roundTripEfficiency: 1.5 }, "solar_only", T(), imp, exp).savedPerYear.available, false);
    const gappy = imp.map((s, i) => (i % 2 === 0 ? { ...s, complete: false } : s));
    assert.equal(simulateBattery(spec, "solar_only", T(), gappy, exp).savedPerYear.available, false, "incomplete slots are not used");
  });
  it("lists its assumptions, including that it is illustrative", () => {
    const r = simulateBattery(spec, "solar_only", T(), imp, exp);
    assert.ok(r.assumptions.some((a) => /not a quote or a promise/.test(a)));
    assert.ok(r.assumptions.some((a) => /Less than two months/.test(a)));
  });
});
