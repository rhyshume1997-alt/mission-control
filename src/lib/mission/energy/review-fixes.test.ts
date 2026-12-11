import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildEnergyView, energySummaryForOzo, type EnergyInput, type History } from "./view.ts";
import type { Slot } from "./intervals.ts";
import { demoHistory, demoTariff } from "./demo.ts";
import { parseTariff, type Tariff } from "./tariff.ts";
import { addDays, daySlots, dayInfo, HALF_HOUR_MS } from "./time.ts";

const T = (extra: object = {}): Tariff => { const r = parseTariff({ name: "T", source: "owner", standingChargePencePerDay: 50, import: { kind: "flat", pencePerKwh: 20 }, export: { kind: "flat", pencePerKwh: 10 }, ...extra }); assert.ok(r.ok, JSON.stringify(r)); return r.tariff; };
const slots = (dates: string[], kwh: (i: number, date: string) => number | null): Slot[] => dates.flatMap((d) => daySlots(d).map((start, i) => { const v = kwh(i, d); return { start, end: start + HALF_HOUR_MS, kwh: v, coverage: v === null ? 0 : 1, complete: v !== null }; }));
const range = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));
const NOW = Date.parse("2026-06-10T12:20:00Z");
const view = (history: History, tariff: Tariff | null = T(), now = NOW): ReturnType<typeof buildEnergyView> => buildEnergyView({ now, source: "home_assistant", readings: { readAt: now - 60_000, gridW: 500, solarW: 1000, updatedAt: { gridW: now - 60_000, solarW: now - 60_000 } }, tariff, history, hasSolar: true } as EnergyInput);
const day = (v: ReturnType<typeof buildEnergyView>, date: string) => v.charts!.daily.find((b) => b.key === date);

describe("battery sign convention: positive is discharging into the house", () => {
  const house = (b: number | null) => { const v = buildEnergyView({ now: NOW, source: "home_assistant", readings: { readAt: NOW, gridW: 500, solarW: 1000, batteryW: b, updatedAt: { gridW: NOW, solarW: NOW, batteryW: NOW } }, tariff: null }); const n = v.nodes.find((x) => x.id === "house")!.watts; return { v, w: n.available ? n.value : null }; };
  it("500 W import + 1000 W solar + 200 W discharge = 1700 W, and the arrow goes battery to house", () => {
    const { v, w } = house(200);
    assert.equal(w, 1700);
    assert.ok(v.flows.some((f) => f.from === "battery" && f.to === "house" && f.watts === 200));
  });
  it("charging at 300 W takes it from the house: 1200 W, and the arrow goes house to battery", () => {
    const { v, w } = house(-300);
    assert.equal(w, 1200);
    assert.ok(v.flows.some((f) => f.from === "house" && f.to === "battery" && f.watts === 300));
  });
  it("zero battery power changes nothing and draws no battery arrow", () => {
    const { v, w } = house(0);
    assert.equal(w, 1500);
    assert.ok(!v.flows.some((f) => f.from === "battery" || f.to === "battery"));
  });
  it("documents the convention in the house figure's assumptions", () => {
    const n = house(200).v.nodes.find((x) => x.id === "house")!.watts;
    assert.ok(n.available && n.assumptions.some((a) => /positive when discharging/.test(a)));
  });
});

describe("completeness is tracked per series, from the real period", () => {
  const dates = range("2026-06-01", 9); // 1 to 9 June, all complete unless changed
  const full = (v: number) => slots(dates, () => v);
  it("missing import with solar complete: import is flagged incomplete, solar is complete, and the day is not in the bill", () => {
    const imp = slots(dates, (i, d) => (d === "2026-06-05" && i === 10 ? null : 1));
    const v = view({ import: imp, export: full(0.1), solar: full(0.2) });
    const b = day(v, "2026-06-05")!;
    assert.equal(b.slotsExpected, 48);
    assert.equal(b.importSlots, 47);
    assert.equal(b.solarSlots, 48);
    assert.equal(b.exportSlots, 48);
    assert.equal(b.costGbp, null, "a day with missing import has no cost");
    const bill = v.bill.estimate;
    assert.ok(bill.available && bill.assumptions.some((a) => /Based on 8 complete days/.test(a)), "the partial day never enters the projection as complete");
  });
  it("missing export with import complete: the cost stands but export revenue is unknown (null), and the day is left out of the bill", () => {
    const exp = slots(dates, (i, d) => (d === "2026-06-05" && i === 3 ? null : 0.1));
    const v = view({ import: full(1), export: exp, solar: full(0.2) });
    const b = day(v, "2026-06-05")!;
    assert.equal(b.importSlots, 48);
    assert.ok(b.costGbp !== null);
    assert.equal(b.exportRevenueGbp, null);
    assert.ok(v.bill.estimate.available && v.bill.estimate.assumptions.some((a) => /Based on 8 complete days/.test(a)));
  });
  it("all three missing for a day: the day has no bucket, no cost and is not counted", () => {
    const gone = (d: string) => d === "2026-06-05";
    const v = view({ import: slots(dates, (_, d) => (gone(d) ? null : 1)), export: slots(dates, (_, d) => (gone(d) ? null : 0.1)), solar: slots(dates, (_, d) => (gone(d) ? null : 0.2)) });
    assert.equal(day(v, "2026-06-05"), undefined);
    assert.ok(v.bill.estimate.available && v.bill.estimate.assumptions.some((a) => /Based on 8 complete days/.test(a)));
  });
  it("a time-of-use export tariff is applied slot by slot, not at the midnight rate", () => {
    const tou = T({ export: { kind: "timeOfUse", bands: [{ from: "00:00", to: "12:00", pencePerKwh: 5 }, { from: "12:00", to: "24:00", pencePerKwh: 15 }] } });
    const v = view({ import: full(1), export: full(0.1), solar: full(0.2) }, tou);
    const b = day(v, "2026-06-02")!;
    // 24 slots at 5p and 24 at 15p, 0.1 kWh each, in London wall-clock time.
    assert.equal(b.exportRevenueGbp, Math.round(((24 * 0.1 * 5 + 24 * 0.1 * 15) / 100) * 10000) / 10000);
  });
  it("a half-hourly export rate that is unknown makes revenue unavailable, never 0, in buckets and in the cost summary", () => {
    const knownOnly = daySlots("2026-06-02").slice(0, 10).map((startMs) => ({ startMs, endMs: startMs + HALF_HOUR_MS, pencePerKwh: 9 }));
    const hh = T({ export: { kind: "halfHourly", slots: knownOnly } });
    const v = view({ import: full(1), export: full(0.1), solar: full(0.2) }, hh);
    assert.equal(day(v, "2026-06-02")!.exportRevenueGbp, null);
    assert.equal(v.last7!.exportRevenue.available, false);
    assert.match((v.last7!.exportRevenue as { reason: string }).reason, /no known export rate/);
    assert.equal(v.bill.estimate.available, false, "days whose export revenue cannot be stated are not projected");
  });
  it("the clock-change days expect 46 and 50 slots, whatever timestamps exist", () => {
    const spring = Date.parse("2026-03-31T12:00:00Z");
    const v1 = view({ import: slots(range("2026-03-27", 5), () => 1) }, T(), spring);
    assert.equal(day(v1, "2026-03-29")!.slotsExpected, 46);
    assert.equal(day(v1, "2026-03-29")!.importSlots, 46);
    const gappy = slots(range("2026-03-27", 5), (i, d) => (d === "2026-03-29" && i < 4 ? null : 1));
    assert.equal(day(view({ import: gappy }, T(), spring), "2026-03-29")!.importSlots, 42);
    const autumn = Date.parse("2026-10-27T12:00:00Z");
    const v2 = view({ import: slots(range("2026-10-23", 5), () => 1) }, T(), autumn);
    assert.equal(day(v2, "2026-10-25")!.slotsExpected, 50);
    assert.equal(day(v2, "2026-10-25")!.importSlots, 50);
    assert.equal(dayInfo("2026-10-25").slots, 50);
  });
  it("partial costs say how many slots were included and left out", () => {
    const imp = slots(dates, (i) => (i < 5 ? null : 1));
    const v = view({ import: imp });
    const c = v.last7!.importCost;
    assert.ok(c.available && c.assumptions.some((a) => /slots were missing or incomplete and are left out/.test(a)));
  });
});

describe("so-far bill never pretends to be net when export is excluded", () => {
  const days = ["2026-06-01", "2026-06-02", "2026-06-03"].map((date) => ({ date, importPence: 400, exportPence: null as number | null }));
  it("discloses excluded export in method and assumptions, and the sum has no export deducted", async () => {
    const { estimateMonthlyBill } = await import("./bill.ts");
    const { soFar, bill } = estimateMonthlyBill(T(), days, NOW);
    assert.ok(soFar.available && bill.available);
    assert.equal(soFar.value, (3 * 400 + 3 * 50) / 100);
    assert.match(soFar.method, /NOT deducted/);
    assert.ok(soFar.assumptions.some((a) => /Export revenue is not included/.test(a)));
    assert.match(bill.method, /NOT deducted/);
    const net = estimateMonthlyBill(T(), days.map((d) => ({ ...d, exportPence: 40 })), NOW).soFar;
    assert.ok(net.available && !/NOT deducted/.test(net.method) && net.value === (3 * 360 + 150) / 100);
  });
  const dates = range("2026-06-01", 9);
  const imp = slots(dates, () => 1);
  it("no export tariff: so-far is flagged as export not included", () => {
    const v = view({ import: imp, export: slots(dates, () => 0.1), solar: slots(dates, () => 0.2) }, T({ export: undefined }));
    assert.ok(v.bill.soFar.available && v.bill.soFar.assumptions.some((a) => /Export revenue is not included/.test(a)) && /NOT deducted/.test(v.bill.soFar.method));
  });
  it("missing export readings: so-far is flagged as export not included", () => {
    const v = view({ import: imp, solar: slots(dates, () => 0.2) });
    assert.ok(v.bill.soFar.available && v.bill.soFar.assumptions.some((a) => /Export revenue is not included/.test(a)));
  });
  it("unknown export rate: days are excluded, so no so-far figure is offered at all", () => {
    const hh = T({ export: { kind: "halfHourly", slots: daySlots("2026-06-02").slice(0, 4).map((startMs) => ({ startMs, endMs: startMs + HALF_HOUR_MS, pencePerKwh: 9 })) } });
    const v = view({ import: imp, export: slots(dates, () => 0.1) }, hh);
    assert.equal(v.bill.soFar.available, false);
  });
  it("historical facts are as of the end of the stored data, not the time of the view", () => {
    const v = view({ import: imp, export: slots(dates, () => 0.1), solar: slots(dates, () => 0.2) });
    assert.equal(v.dataThrough, dayInfo("2026-06-09").endMs);
    assert.equal(energySummaryForOzo(v).facts.find((f) => /monthly bill/.test(f.text))?.asOf, v.dataThrough);
  });
});

describe("battery scenario does not carry state across gaps", () => {
  it("a gap between charging and discharging resets the battery, so the stored energy is not used", async () => {
    const { simulateBattery } = await import("./battery.ts");
    const dates = range("2026-05-01", 10);
    const imp = (cut: boolean) => slots(dates, (i) => (cut && i >= 28 && i < 36 ? null : i >= 36 && i < 40 ? 0.5 : 0));
    const exp = (cut: boolean) => slots(dates, (i) => (cut && i >= 28 && i < 36 ? null : i >= 24 && i < 28 ? 0.5 : 0));
    const spec = { capacityKwh: 5, usableFraction: 1, roundTripEfficiency: 1, maxPowerKw: 5 };
    const whole = simulateBattery(spec, "solar_only", T(), imp(false), exp(false));
    const cut = simulateBattery(spec, "solar_only", T(), imp(true), exp(true));
    assert.ok(whole.savedOverHistory.available && cut.savedOverHistory.available);
    assert.ok(cut.savedOverHistory.value < whole.savedOverHistory.value);
    assert.ok(cut.savedOverHistory.value < 0, "stored solar lost its export revenue and nothing was discharged across the gap");
    assert.ok(cut.assumptions.some((a) => /battery is taken as empty after each one/.test(a)));
  });
});

describe("provenance", () => {
  it("Ozo facts carry period, method and assumptions; unavailable items carry a name and reason", () => {
    const v = buildEnergyView({ now: NOW, source: "demo", readings: { readAt: NOW }, tariff: demoTariff(), history: demoHistory(NOW) });
    assert.deepEqual(energySummaryForOzo(v).facts, []);
    const real = buildEnergyView({ now: NOW, source: "home_assistant", readings: { readAt: NOW - 30_000, gridW: 400, solarW: 100, updatedAt: { gridW: NOW - 30_000, solarW: NOW - 30_000 } }, tariff: T() });
    const s = energySummaryForOzo(real);
    for (const f of s.facts) { assert.ok(f.period.length > 0 && f.method.length > 0 && Array.isArray(f.assumptions) && f.asOf !== null); }
    assert.ok(s.unavailable.length > 0 && s.unavailable.every((u) => u.name && u.reason));
  });
  it("CPU and GPU telemetry goes unavailable when its own reading is stale, even if the grid reading is fresh", () => {
    const v = buildEnergyView({ now: NOW, source: "home_assistant", readings: { readAt: NOW - 1000, gridW: 1, solarW: 1, cpuW: 40, gpuW: 80, telemetryReadAt: NOW - 3_600_000, updatedAt: { gridW: NOW - 1000, solarW: NOW - 1000 } }, tariff: null });
    assert.equal(v.telemetry.cpu.available, false);
    assert.equal(v.telemetry.gpu.available, false);
    const fresh = buildEnergyView({ now: NOW, source: "home_assistant", readings: { readAt: NOW - 1000, gridW: 1, solarW: 1, cpuW: 40, telemetryReadAt: NOW - 5000, updatedAt: { gridW: NOW - 1000, solarW: NOW - 1000 } }, tariff: null });
    assert.ok(fresh.telemetry.cpu.available);
  });
});

describe("Ozo boundary", () => {
  it("the projection exposes only its own keys and none of the demo view's figures", () => {
    const v = buildEnergyView({ now: NOW, source: "demo", readings: { readAt: NOW, gridW: 424242, solarW: 878787 }, tariff: demoTariff(), history: demoHistory(NOW) });
    const s = energySummaryForOzo(v);
    assert.deepEqual(Object.keys(s).sort(), ["facts", "freshness", "notice", "unavailable"]);
    const text = JSON.stringify(s);
    assert.ok(!text.includes("424242") && !text.includes("878787") && !text.includes("nodes") && !text.includes("charts"));
    assert.deepEqual(s.facts, []);
  });
});

describe("energy freshness is per reading", () => {
  const MIN = 60_000;
  const live = (r: Parameters<typeof buildEnergyView>[0]["readings"]) => buildEnergyView({ now: NOW, source: "home_assistant", readings: r, tariff: null });
  const watts = (v: ReturnType<typeof buildEnergyView>, id: string) => v.nodes.find((n) => n.id === id)!.watts;
  it("a 12-minute-old power reading is available (it passes Home Assistant's 15-minute rule)", () => {
    const v = live({ readAt: NOW - 12 * MIN, gridW: 300, solarW: 100, updatedAt: { gridW: NOW - 12 * MIN, solarW: NOW - 12 * MIN } });
    assert.equal(v.status, "live");
    assert.ok(watts(v, "grid").available && watts(v, "solar").available);
  });
  it("one fresh and one older-but-allowed reading are both available", () => {
    const v = live({ readAt: NOW - 14 * MIN, gridW: 300, solarW: 100, updatedAt: { gridW: NOW - 14 * MIN, solarW: NOW - MIN } });
    assert.ok(watts(v, "grid").available && watts(v, "solar").available);
  });
  it("one too-old reading does not blank the others, and the status says how many are missing", () => {
    const v = live({ readAt: NOW - MIN, gridW: 300, solarW: 100, updatedAt: { gridW: NOW - 16 * MIN, solarW: NOW - MIN } });
    assert.equal(watts(v, "grid").available, false);
    assert.ok(watts(v, "solar").available);
    assert.equal(v.status, "live");
    assert.match(v.statusText, /1 of 2 readings are too old/);
  });
  it("when every reading is too old the status is stale", () => {
    const v = live({ readAt: NOW - 20 * MIN, gridW: 300, solarW: 100, updatedAt: { gridW: NOW - 20 * MIN, solarW: NOW - 30 * MIN } });
    assert.equal(v.status, "stale");
  });
});

describe("one measurement never borrows another's freshness", () => {
  const MIN = 60_000;
  const live = (r: Parameters<typeof buildEnergyView>[0]["readings"]) => buildEnergyView({ now: NOW, source: "home_assistant", readings: r, tariff: null });
  const fig = (v: ReturnType<typeof buildEnergyView>, id: string) => v.nodes.find((n) => n.id === id)!.watts;
  it("a missing per-sensor time makes that reading unavailable, with an accurate reason, even when readAt is fresh", () => {
    const v = live({ readAt: NOW - MIN, gridW: 300, solarW: 100, updatedAt: { gridW: NOW - MIN } });
    assert.ok(fig(v, "grid").available);
    const solar = fig(v, "solar");
    assert.equal(solar.available, false);
    assert.match((solar as { reason: string }).reason, /No source time was supplied/);
  });
  it("a null time and an invalid time are both unavailable", () => {
    const nul = live({ readAt: NOW - MIN, gridW: 300, updatedAt: { gridW: null } });
    assert.match((fig(nul, "grid") as { reason: string }).reason, /No source time was supplied/);
    for (const bad of [Number.NaN, -5, Infinity, "yesterday" as unknown as number]) {
      const v = live({ readAt: NOW - MIN, gridW: 300, updatedAt: { gridW: bad } });
      assert.equal(fig(v, "grid").available, false, String(bad));
      assert.match((fig(v, "grid") as { reason: string }).reason, /not a valid time/);
    }
  });
  it("a future time is refused", () => {
    const v = live({ readAt: NOW, gridW: 300, updatedAt: { gridW: NOW + 10 * MIN } });
    assert.match((fig(v, "grid") as { reason: string }).reason, /in the future/);
  });
  it("CPU and GPU present with a fresh grid reading but no telemetryReadAt are both unavailable", () => {
    const v = live({ readAt: NOW - MIN, gridW: 300, cpuW: 40, gpuW: 80, updatedAt: { gridW: NOW - MIN } });
    assert.ok(fig(v, "grid").available);
    assert.equal(v.telemetry.cpu.available, false);
    assert.equal(v.telemetry.gpu.available, false);
    assert.match((v.telemetry.cpu as { reason: string }).reason, /No source time was supplied/);
  });
  it("demonstration behaviour is unchanged: values show without per-sensor times", () => {
    const v = buildEnergyView({ now: NOW, source: "demo", readings: { readAt: NOW, gridW: 300, solarW: 100, cpuW: 40 }, tariff: null });
    assert.ok(fig(v, "grid").available && v.telemetry.cpu.available);
  });
});
