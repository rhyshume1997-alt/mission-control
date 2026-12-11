import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseEnergyConfig } from "./config-file.ts";
import { cheapestForEnergy, cheapestForHours, deviceRunningCost, averageWatts, dayWord, windowText } from "./analysis.ts";
import { forecastMonthlyBill, type DayCost } from "./bill.ts";
import { buildNtfyMessage, buildRecommendations, inQuietHours } from "./recommendations.ts";
import { twinFromView, TWIN_TITLE } from "./twin.ts";
import { buildEnergyView, type EnergyInput } from "./view.ts";
import { dayInfo, HALF_HOUR_MS } from "./time.ts";
import { rateAt, parseTariff } from "./tariff.ts";
import { figure, unavailable } from "./types.ts";
import { demoHistory, demoTariff } from "./demo.ts";

// Every number here is invented for the test.
const baseFile = { standingChargePencePerDay: 10, import: { kind: "flat", pencePerKwh: 20 } };
const must = (x: unknown) => { const r = parseEnergyConfig(x); assert.ok(r.ok, r.ok ? "" : r.error); return r.config; };

describe("energy file", () => {
  it("accepts a flat tariff and gives defaults without inventing rates", () => {
    const c = must(baseFile);
    assert.equal(c.tariff.import.kind, "flat");
    assert.equal(c.tariff.export, undefined);
    assert.equal(c.ntfy.enabled, false);
    assert.equal(c.battery, null);
  });
  it("refuses an incomplete file instead of filling gaps", () => {
    for (const bad of [{ import: { kind: "flat", pencePerKwh: 20 } }, { standingChargePencePerDay: 10 }, { ...baseFile, import: { kind: "flat" } }, { ...baseFile, extra: 1 }]) assert.equal(parseEnergyConfig(bad).ok, false);
  });
  it("does not leak file values in its error", () => {
    const r = parseEnergyConfig({ ...baseFile, import: { kind: "flat", pencePerKwh: 99999 } });
    assert.ok(!r.ok && !/99999/.test(r.error));
  });
  it("handles a time-of-use band that crosses midnight", () => {
    const c = must({ ...baseFile, import: { kind: "timeOfUse", bands: [{ from: "22:00", to: "06:00", pencePerKwh: 7 }, { from: "06:00", to: "22:00", pencePerKwh: 30 }] } });
    const at = (iso: string) => rateAt(c.tariff.import, Date.parse(iso));
    assert.equal(at("2026-06-10T22:30:00Z"), 7); // 23:30 London (summer)
    assert.equal(at("2026-06-10T23:30:00Z"), 7); // 00:30 London
    assert.equal(at("2026-06-11T04:30:00Z"), 7); // 05:30 London
    assert.equal(at("2026-06-11T05:00:00Z"), 30); // 06:00 London
    assert.equal(at("2026-06-10T20:59:00Z"), 30); // 21:59 London
  });
  it("rejects bands with a gap, and half hours that are not aligned", () => {
    assert.equal(parseEnergyConfig({ ...baseFile, import: { kind: "timeOfUse", bands: [{ from: "00:00", to: "12:00", pencePerKwh: 5 }] } }).ok, false);
    assert.equal(parseEnergyConfig({ ...baseFile, import: { kind: "halfHourly", slots: [{ start: "2030-01-01T00:10:00Z", pencePerKwh: 5 }] } }).ok, false);
    assert.equal(parseEnergyConfig({ ...baseFile, import: { kind: "halfHourly", slots: [{ start: "2030-01-01T00:00:00", pencePerKwh: 5 }] } }).ok, false);
  });
  it("converts half-hourly prices written with an offset", () => {
    const c = must({ ...baseFile, import: { kind: "halfHourly", slots: [{ start: "2030-06-01T00:00:00+01:00", pencePerKwh: 5 }] } });
    assert.equal(rateAt(c.tariff.import, Date.parse("2030-05-31T23:10:00Z")), 5);
    assert.equal(rateAt(c.tariff.import, Date.parse("2030-06-01T00:10:00Z")), null);
  });
});

/** 24 hours of half-hourly prices starting 2030-01-01 00:00 London (= UTC in January). 30p, a 10p block 02:00-05:00 and a single 0p slot at 12:00. */
const D0 = Date.parse("2030-01-01T00:00:00Z");
const slotsFor = (n: number, start = D0, price = (_i: number) => 30) => Array.from({ length: n }, (_, i) => ({ start: new Date(start + i * HALF_HOUR_MS).toISOString(), pencePerKwh: price(i) }));
const spiky = must({ ...baseFile, import: { kind: "halfHourly", slots: slotsFor(96, D0, (i) => (i >= 4 && i < 10 ? 10 : i === 24 ? 0 : 30)) } }).tariff;

describe("cheapest windows take the requested duration into account", () => {
  it("picks the cheapest contiguous 3 hours, not the cheapest single half hour", () => {
    const r = cheapestForHours(spiky, D0, 3, { count: 1 });
    assert.ok(r.ok);
    assert.equal(r.windows[0]!.startMs, D0 + 2 * 3_600_000);
    assert.equal(r.windows[0]!.endMs, D0 + 5 * 3_600_000);
    assert.equal(r.windows[0]!.averagePencePerKwh, 10);
    const one = cheapestForHours(spiky, D0, 0.5, { count: 1 });
    assert.ok(one.ok && one.windows[0]!.startMs === D0 + 12 * 3_600_000, "a half hour job does take the 0p slot");
  });
  it("sizes an energy job from kWh and charge rate", () => {
    const r = cheapestForEnergy(spiky, D0, 21, 7, { count: 1 });
    assert.ok(r.ok);
    assert.equal(r.windows[0]!.endMs - r.windows[0]!.startMs, 3 * 3_600_000);
    assert.equal(r.windows[0]!.costPence, 210);
    assert.equal(cheapestForEnergy(spiky, D0, 0, 7).ok, false);
  });
  it("uses only known prices and names the gap", () => {
    const short = must({ ...baseFile, import: { kind: "halfHourly", slots: slotsFor(4) } }).tariff;
    assert.equal(cheapestForHours(short, D0, 3).ok, false);
    const r = cheapestForHours(short, D0, 1, { count: 5 });
    assert.ok(r.ok && r.windows.every((w) => w.endMs <= D0 + 2 * 3_600_000));
  });
  it("works on a 23 hour and a 25 hour London day", () => {
    const spring = dayInfo("2026-03-29"), autumn = dayInfo("2026-10-25");
    assert.equal(spring.slots, 46);
    assert.equal(autumn.slots, 50);
    for (const d of [spring, autumn]) {
      const t = must({ ...baseFile, import: { kind: "halfHourly", slots: slotsFor(d.slots, d.startMs, (i) => 20 + (i % 7)) } }).tariff;
      const r = cheapestForHours(t, d.startMs, 1, { horizonHours: 26, count: 100 });
      assert.ok(r.ok);
      // Every non-overlapping hour that fits in the real span: 23 or 25 of them at most.
      assert.ok(r.windows.length <= d.hours && r.windows.length >= d.hours - 3);
      assert.ok(r.windows.every((w) => w.endMs <= d.endMs));
    }
  });
  it("says a flat tariff has no cheaper time", () => {
    const flatT = must(baseFile).tariff;
    const set = buildRecommendations(flatT, D0);
    assert.match(set.lines[0]!.text, /costs the same/);
    assert.ok(set.lines.every((l) => l.startMs === null));
  });
});

describe("recommendations", () => {
  it("writes a plain sentence with its source", () => {
    const set = buildRecommendations(spiky, Date.parse("2029-12-31T20:00:00Z"), [], 3);
    assert.match(set.lines[0]!.text, /^Cheapest 3 hours (tonight|tomorrow): 02:00 to 05:00 \(from your tariff file\)\./);
    assert.ok(!/p per kWh/.test(set.lines[0]!.text), "the sentence carries no price");
    assert.equal(set.lines[0]!.label, "forecast");
  });
  it("says so when the file's prices run out", () => {
    const part = must({ ...baseFile, import: { kind: "halfHourly", slots: slotsFor(20, D0, (i) => (i < 6 ? 30 : 12)) } }).tariff;
    const set = buildRecommendations(part, D0, [], 3);
    assert.match(set.lines[0]!.text, /Prices are known 00:00–10:00 only/);
  });
  it("gives nothing without a tariff, and no invented advice", () => {
    const set = buildRecommendations(null, D0);
    assert.equal(set.lines.length, 0);
    assert.match(set.unavailable[0]!.reason, /No tariff/);
  });
  it("names no action: no control verbs about devices", () => {
    const text = JSON.stringify(buildRecommendations(spiky, D0));
    assert.ok(!/\b(switched on|turned on|scheduled for you|I have started|will start)\b/i.test(text));
  });
});

describe("notification builder", () => {
  const set = buildRecommendations(spiky, D0);
  const on = { enabled: true, includePrices: false, quietFrom: null, quietTo: null };
  it("never sends and is off by default", () => {
    const off = buildNtfyMessage(set, { ...on, enabled: false }, D0);
    assert.ok(!off.ok);
  });
  it("leaves out prices unless the owner asked", () => {
    const a = buildNtfyMessage(set, on, D0);
    assert.ok(a.ok && !/\bp per kWh|£/.test(a.message.message));
    const b = buildNtfyMessage(set, { ...on, includePrices: true }, D0);
    assert.ok(b.ok && /p per kWh|£/.test(b.message.message));
  });
  it("respects quiet hours across midnight, in London time", () => {
    assert.equal(inQuietHours(Date.parse("2026-06-10T22:30:00Z"), "23:00", "07:00"), true); // 23:30 London
    assert.equal(inQuietHours(Date.parse("2026-06-10T21:30:00Z"), "23:00", "07:00"), false); // 22:30 London
    assert.equal(inQuietHours(Date.parse("2026-06-10T05:30:00Z"), "23:00", "07:00"), true); // 06:30 London
    const q = buildNtfyMessage(set, { ...on, quietFrom: "00:00", quietTo: "07:00" }, D0 + 3_600_000);
    assert.ok(!q.ok && /quiet/.test(q.reason));
  });
  it("has nothing to say for a flat tariff", () => {
    assert.ok(!buildNtfyMessage(buildRecommendations(must(baseFile).tariff, D0), on, D0).ok);
  });
});

describe("computer running cost", () => {
  const t = must(baseFile).tariff;
  const from = dayInfo("2026-03-29").startMs, to = dayInfo("2026-03-29").endMs;
  it("uses the real hours of a 23 hour day for an estimate", () => {
    const r = deviceRunningCost("server", from, to, t, null, { idleWatts: 100 });
    assert.equal(r.basis, "estimate");
    assert.ok(r.kwh.available && r.kwh.value === 2.3 && r.kwh.label === "estimate");
    assert.ok(r.cost.available && r.cost.value === 0.46);
    assert.ok(r.kwh.available && r.kwh.assumptions.some((a) => /100 W idle/.test(a)));
  });
  it("averages idle and loaded power", () => {
    assert.equal(averageWatts({ idleWatts: 100, loadedWatts: 400, loadedHoursPerDay: 6 }), 175);
  });
  it("prefers a mapped wall meter and says so", () => {
    const m = { kwh: figure("measured", 3, "kWh", "m"), cost: figure("estimate", 0.6, "GBP", "m") };
    const r = deviceRunningCost("server", from, to, t, m, { idleWatts: 100 });
    assert.equal(r.basis, "measured");
    assert.equal(r.kwh, m.kwh);
  });
  it("is unavailable, never CPU or GPU power, with no meter and no assumption", () => {
    const r = deviceRunningCost("workstation", from, to, t, { kwh: unavailable("measured", "x", "m"), cost: unavailable("estimate", "x", "m") }, undefined);
    assert.equal(r.basis, "unavailable");
    assert.match(r.note, /CPU and GPU power is not a substitute/);
  });
  it("has no cost without a tariff", () => {
    const r = deviceRunningCost("server", from, to, null, null, { idleWatts: 50 });
    assert.ok(r.kwh.available && !r.cost.available);
  });
});

describe("bill forecast", () => {
  const days = (n: number, f: (i: number) => number): DayCost[] => Array.from({ length: n }, (_, i) => ({ date: `2026-06-${String(i + 1).padStart(2, "0")}`, importPence: f(i), exportPence: 0 }));
  const t = must(baseFile).tariff;
  const now = Date.parse("2026-06-15T12:00:00Z");
  it("is labelled a forecast with a range around the central figure", () => {
    const r = forecastMonthlyBill(t, days(7, (i) => 200 + (i % 2) * 100), now);
    assert.ok(r.central.available && r.low.available && r.high.available);
    assert.equal(r.central.label, "forecast");
    assert.ok(r.low.available && r.central.available && r.high.available && r.low.value < r.central.value && r.central.value < r.high.value);
  });
  it("gives no range from too few days, and nothing from fewer than three", () => {
    const r = forecastMonthlyBill(t, days(4, () => 250), now);
    assert.ok(r.central.available && !r.low.available);
    assert.ok(!forecastMonthlyBill(t, days(2, () => 250), now).central.available);
    assert.ok(!forecastMonthlyBill(null, days(9, () => 250), now).central.available);
  });
});

describe("digital twin state", () => {
  const NOW = Date.parse("2026-06-10T12:20:00Z");
  const T = NOW - 60_000;
  const view = (readings: EnergyInput["readings"], extra: Partial<EnergyInput> = {}) => buildEnergyView({ now: NOW, source: "home_assistant", tariff: null, readings, ...extra });
  const link = (s: ReturnType<typeof twinFromView>, id: string) => s.links.find((l) => l.id === id);
  const comp = (s: ReturnType<typeof twinFromView>, id: string) => s.components.find((c) => c.id === id)!;

  it("animates only measured flows and carries the illustrative title", () => {
    const s = twinFromView(view({ readAt: T, gridW: 800, solarW: 1500, evW: 3000, updatedAt: { gridW: T, solarW: T, evW: T } }, { hasSolar: true }));
    assert.equal(s.title, TWIN_TITLE);
    assert.match(s.title, /Illustrative model, not your actual house layout/);
    for (const id of ["solar-house", "grid-house", "house-ev"]) assert.ok(link(s, id)!.animate && link(s, id)!.state === "flowing", id);
    assert.equal(link(s, "grid-house")!.watts, 800);
    assert.equal(comp(s, "house").category, "estimated");
    assert.equal(comp(s, "solar").category, "measured");
    assert.equal(comp(s, "solar").observedAt, T);
  });
  it("draws an unmeasured flow grey, labelled Not measured, and never animated", () => {
    const s = twinFromView(view({ readAt: T, gridW: 800, solarW: 1500, updatedAt: { gridW: T, solarW: T } }, { hasSolar: true }));
    for (const id of ["house-ev", "house-server", "house-workstation"]) {
      const l = link(s, id)!;
      assert.equal(l.state, "not_measured");
      assert.equal(l.animate, false);
      assert.equal(l.category, "unmeasured");
      assert.match(l.caption, /Not measured/);
    }
    assert.equal(comp(s, "ev_charger").category, "unmeasured");
    assert.equal(comp(s, "router").category, "unmeasured");
  });
  it("shows export as house to meter, still animated because it is measured", () => {
    const s = twinFromView(view({ readAt: T, gridW: -600, solarW: 2000, updatedAt: { gridW: T, solarW: T } }, { hasSolar: true }));
    assert.equal(link(s, "grid-house"), undefined);
    const l = link(s, "house-grid")!;
    assert.deepEqual([l.from, l.to, l.watts, l.animate], ["house", "meter", 600, true]);
  });
  it("does not draw a stale reading as a flow (each reading is judged on its own time)", () => {
    const old = NOW - POWER_OLD;
    const s = twinFromView(view({ readAt: T, gridW: 800, solarW: 1500, updatedAt: { gridW: T, solarW: old } }, { hasSolar: true }));
    assert.equal(link(s, "solar-house")!.state, "not_measured");
    assert.equal(link(s, "solar-house")!.animate, false);
    assert.equal(comp(s, "solar").category, "unmeasured");
    assert.equal(link(s, "grid-house")!.animate, true);
    assert.equal(comp(s, "house").category, "unmeasured", "the house load is withheld when solar is stale");
  });
  it("removes the link of a source that is not connected", () => {
    const s = twinFromView(view({ readAt: T, gridW: 800, updatedAt: { gridW: T } }, { hasSolar: false }));
    assert.equal(link(s, "solar-house"), undefined);
    assert.equal(comp(s, "solar").category, "illustrative");
    assert.equal(link(s, "battery-house"), undefined, "no battery installed means no battery link");
    assert.equal(link(s, "house-battery"), undefined);
    assert.equal(comp(s, "battery").category, "illustrative");
  });
  it("keeps the battery sign convention: positive discharges into the house, negative charges", () => {
    const mk = (b: number) => twinFromView(view({ readAt: T, gridW: 100, solarW: 500, batteryW: b, batteryConfigured: true, updatedAt: { gridW: T, solarW: T, batteryW: T } }, { hasSolar: true, batteryInstalled: true }));
    const dis = mk(400);
    assert.deepEqual([link(dis, "battery-house")!.from, link(dis, "battery-house")!.to, link(dis, "battery-house")!.watts], ["battery", "house", 400]);
    const chg = mk(-400);
    assert.deepEqual([link(chg, "house-battery")!.from, link(chg, "house-battery")!.to, link(chg, "house-battery")!.watts], ["house", "battery", 400]);
    assert.equal(link(chg, "battery-house"), undefined);
  });
  it("a configured battery that cannot be read is Not measured, not 0 W", () => {
    const s = twinFromView(view({ readAt: T, gridW: 100, solarW: 500, batteryConfigured: true, updatedAt: { gridW: T, solarW: T } }, { hasSolar: true }));
    const l = link(s, "battery-house")!;
    assert.equal(l.state, "not_measured");
    assert.equal(l.watts, null);
    assert.equal(comp(s, "battery").category, "unmeasured");
    assert.equal(comp(s, "house").category, "unmeasured");
  });
  it("marks a demonstration as a fixture", () => {
    const v = buildEnergyView({ now: NOW, source: "demo", readings: { readAt: T, gridW: 420, solarW: 1850, updatedAt: { gridW: T, solarW: T } }, tariff: demoTariff(), history: demoHistory(NOW) });
    assert.equal(twinFromView(v).fixture, true);
    assert.equal(twinFromView(view({ readAt: T, gridW: 1, updatedAt: { gridW: T } })).fixture, false);
  });
  it("uses a wall meter, never CPU or GPU power, for computers", () => {
    const s = twinFromView(view({ readAt: T, gridW: 100, workstationW: 130, cpuW: 40, gpuW: 90, telemetryReadAt: T, updatedAt: { gridW: T, workstationW: T } }));
    assert.equal(comp(s, "workstation").watts, 130);
    assert.equal(comp(s, "workstation").category, "measured");
    assert.equal(comp(s, "server").category, "unmeasured");
  });
  it("the tariff parser is separate from the twin: the twin file imports no tariff code", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("./twin.ts", import.meta.url), "utf8");
    assert.ok(!/from "\.\/(tariff|bill|windows|analysis|recommendations)\.ts"/.test(src));
    assert.ok(parseTariff);
  });
});
const POWER_OLD = 3_600_000;

describe("energy jobs are costed from the energy drawn in each half hour", () => {
  const slotsAt = (prices: Record<number, number>, fallback: number) => must({ ...baseFile, import: { kind: "halfHourly", slots: slotsFor(96, D0, (i) => prices[i] ?? fallback) } }).tariff;
  it("prices the partial last slot, and chooses by true cost where averages tie", () => {
    // 20 kWh at 7 kW is five full half hours (3.5 kWh each) and 2.5 kWh in a sixth.
    const prices: Record<number, number> = { 0: 30, 1: 10, 2: 10, 3: 10, 4: 10, 5: 10, 17: 30 };
    for (let i = 12; i <= 16; i++) prices[i] = 10;
    const t = slotsAt(prices, 60);
    const r = cheapestForEnergy(t, D0, 20, 7, { count: 2 });
    assert.ok(r.ok);
    // Start 00:00: 30p slot then four 10p slots, partial slot at 10p: 105 + 140 + 25 = 270. Start 06:00: five 10p then a partial 30p slot: 175 + 75 = 250.
    // Both have the same plain average (13.33p), so only the true cost separates them: the earlier, dearer one must not win.
    assert.equal(r.windows[0]!.startMs, D0 + 6 * 3_600_000);
    assert.equal(r.windows[0]!.costPence, 250);
    assert.equal(r.windows[1]!.costPence, 270);
    assert.equal(r.windows[0]!.endMs - r.windows[0]!.startMs, Math.round((20 / 7) * 3_600_000));
  });
  it("uses the rate in force while the partial slot is drawn, even when the price changes inside it", () => {
    // Cheap until 05:15 (London, winter), dear after. The sixth slot, 05:00 to 05:30, is drawn for about 21 minutes.
    const t = must({ ...baseFile, import: { kind: "timeOfUse", bands: [{ from: "00:00", to: "05:15", pencePerKwh: 10 }, { from: "05:15", to: "24:00", pencePerKwh: 50 }] } }).tariff;
    const now = D0 + 2 * 3_600_000 + 15 * 60_000; // 02:15
    const r = cheapestForEnergy(t, now, 20, 7, { horizonHours: 4, count: 3 });
    assert.ok(r.ok);
    const first = r.windows[0]!;
    // Start 02:30: five 10p slots (175) plus 2.5 kWh drawn 05:00 to about 05:21, 15 minutes at 10p and the rest at 50p.
    assert.equal(first.startMs, D0 + 2.5 * 3_600_000);
    assert.ok(Math.abs(first.costPence - 230) < 1e-6, `cost ${first.costPence}`);
    // 2.5 kWh takes 21.43 minutes: 15 minutes at 10p and 6.43 at 50p, exactly 0.7 and 0.3 of the draw, so 22p average and 55p; a whole-slot average would say 75p.
    assert.ok(Math.abs(first.costPence - 230) < 1e-6);
  });
  it("prices an exact multiple of the half hour with no partial slot", () => {
    const r = cheapestForEnergy(must(baseFile).tariff, D0, 7, 7, { count: 1 });
    assert.ok(r.ok);
    assert.equal(r.windows[0]!.costPence, 140);
    assert.equal(r.windows[0]!.endMs - r.windows[0]!.startMs, 3_600_000);
  });
});

describe("windows over the repeated autumn hour", () => {
  const T = (iso: string) => Date.parse(iso);
  const w = (a: string, b: string) => ({ startMs: T(a), endMs: T(b) });
  it("names the zone on both occurrences of 01:00 to 02:00", () => {
    assert.equal(windowText(w("2026-10-24T23:30:00Z", "2026-10-25T00:30:00Z")), "00:30 to 01:30 BST");
    assert.equal(windowText(w("2026-10-25T00:00:00Z", "2026-10-25T01:00:00Z")), "01:00 BST to 01:00 GMT");
    assert.equal(windowText(w("2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z")), "01:30 BST to 01:30 GMT");
    assert.equal(windowText(w("2026-10-25T01:00:00Z", "2026-10-25T02:00:00Z")), "01:00 to 02:00 GMT");
    assert.equal(windowText(w("2026-10-25T01:30:00Z", "2026-10-25T04:30:00Z")), "01:30 to 04:30 GMT");
  });
  it("leaves ordinary windows without a zone", () => {
    assert.equal(windowText(w("2026-10-25T03:00:00Z", "2026-10-25T04:00:00Z")), "03:00 to 04:00");
    assert.equal(windowText(w("2026-06-10T01:00:00Z", "2026-06-10T04:00:00Z")), "02:00 to 05:00");
  });
  it("says tonight and tomorrow correctly across the change", () => {
    const now = T("2026-10-24T23:30:00Z"); // 00:30 BST on the 25 hour day
    assert.equal(dayWord(T("2026-10-25T01:30:00Z"), now), "tonight"); // 01:30 GMT, the second 01:30
    assert.equal(dayWord(T("2026-10-25T00:30:00Z"), now), "tonight"); // 01:30 BST, the first 01:30
    assert.equal(dayWord(T("2026-10-26T08:00:00Z"), now), "tomorrow"); // 24 hours later is still the 25th; the 26th is tomorrow
    assert.equal(dayWord(T("2026-10-25T10:00:00Z"), now), "today");
  });
  it("shows the zone in a recommendation line that lands on the repeated hour", () => {
    const d = dayInfo("2026-10-25");
    const t = must({ ...baseFile, import: { kind: "halfHourly", slots: slotsFor(d.slots, d.startMs, (i) => (i >= 3 && i < 7 ? 5 : 30)) } }).tariff;
    const set = buildRecommendations(t, d.startMs - 3_600_000, [], 2);
    assert.match(set.lines[0]!.text, /01:30 BST to 01:30 GMT|BST|GMT/);
  });
});

describe("never say every stretch costs the same without the coverage to know it", () => {
  it("one candidate window is not a comparison", () => {
    const t = must({ ...baseFile, import: { kind: "halfHourly", slots: slotsFor(6) } }).tariff; // exactly three hours of prices
    const r = cheapestForHours(t, D0, 3);
    assert.ok(r.ok && r.candidates === 1 && r.limited && !r.allSame);
    const set = buildRecommendations(t, D0, [], 3);
    assert.match(set.lines[0]!.text, /only one stretch could be priced/);
    assert.doesNotMatch(set.lines[0]!.text, /costs the same|cheapest/i);
    assert.equal(set.lines[0]!.startMs, null);
    assert.match(set.lines[0]!.text, /Prices are known 00:00–03:00 only/);
  });
  it("equal prices with limited coverage are not called flat, and say how far prices are known", () => {
    const t = must({ ...baseFile, import: { kind: "halfHourly", slots: slotsFor(16) } }).tariff; // 8 hours, all 30p
    const r = cheapestForHours(t, D0, 2, { count: 1 });
    assert.ok(r.ok && r.limited && !r.allSame && r.candidates > 1);
    const set = buildRecommendations(t, D0, [], 2);
    assert.doesNotMatch(set.lines[0]!.text, /costs the same on your tariff|no time is cheaper/);
    assert.match(set.lines[0]!.text, /Prices are known 00:00–08:00 only/);
    assert.match(set.lines[0]!.text, /every stretch that could be priced costs the same, but that is not every stretch/);
  });
  it("a truly flat tariff, and a half-hourly file covering the whole horizon, are still called the same", () => {
    const flatT = must(baseFile).tariff;
    const r = cheapestForHours(flatT, D0, 3);
    assert.ok(r.ok && r.allSame && !r.limited);
    const full = must({ ...baseFile, import: { kind: "halfHourly", slots: slotsFor(96) } }).tariff;
    const f = cheapestForHours(full, D0, 3);
    assert.ok(f.ok && f.allSame && !f.limited);
  });
});

describe("battery what-if states its assumptions", () => {
  it("lists every default as an assumption and keeps unavailable without history", () => {
    const v = buildEnergyView({ now: Date.parse("2026-06-10T12:20:00Z"), source: "home_assistant", tariff: must(baseFile).tariff, readings: { readAt: null } });
    assert.equal(v.battery.scenarios, null);
    const h = demoHistory(Date.parse("2026-06-10T12:20:00Z"));
    const w = buildEnergyView({ now: Date.parse("2026-06-10T12:20:00Z"), source: "demo", tariff: demoTariff(), history: h, readings: { readAt: null } });
    const first = w.battery.scenarios![0]!;
    assert.ok(first.savedPerYear.available);
    const text = first.assumptions.join(" | ");
    for (const part of [/Battery size of 5 kWh is an example/, /90 percent of the battery is usable/, /90 percent round-trip/, /2\.5 kW is an assumption/]) assert.match(text, part);
  });
});

describe("the twin model matches its manifest", () => {
  it("house.glb, and the render files, have the hashes the manifest records", async () => {
    const { readFileSync } = await import("node:fs");
    const { createHash } = await import("node:crypto");
    const root = new URL("../../../../", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("public/twin/manifest.json", root), "utf8")) as { files: Record<string, { sha256: string; bytes: number }> };
    const where: Record<string, string> = { "house.glb": "public/twin/house.glb", "house.blend": "art/twin/renders/house.blend", "house.webp": "art/twin/renders/house.webp" };
    for (const [name, rel] of Object.entries(where)) {
      const bytes = readFileSync(new URL(rel, root));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), manifest.files[name]!.sha256, name);
      assert.equal(bytes.length, manifest.files[name]!.bytes, name);
    }
  });
});

describe("price gaps are never papered over", () => {
  // 24 hours from 2030-01-01 00:00 London: gaps are made by leaving slots out.
  const sl = (from: number, to: number, p = 20) => Array.from({ length: to - from }, (_, i) => ({ start: new Date(D0 + (from + i) * HALF_HOUR_MS).toISOString(), pencePerKwh: p }));
  const file = (slots: unknown[]) => must({ ...baseFile, import: { kind: "halfHourly", slots } }).tariff;
  it("a leading gap (no prices 00:00 to 08:00, 20p after) is not 'every stretch costs the same'", () => {
    const t = file(sl(16, 48)); // 08:00 to 24:00
    const r = cheapestForHours(t, D0, 3, { count: 1 });
    assert.ok(r.ok && !r.allSame && r.limited && r.equalPriced);
    assert.equal(r.coverage.leadingGap, true);
    assert.equal(r.coverage.full, false);
    const set = buildRecommendations(t, D0, [{ id: "ev", name: "EV charge", powerKw: 7, energyKwh: 20 }], 3);
    for (const l of set.lines) {
      assert.doesNotMatch(l.text, /every stretch costs the same on your tariff|no time is cheaper/);
      assert.match(l.text, /Prices are known 08:00–00:00 only \(none before that\)/);
      assert.equal(l.startMs, null);
    }
  });
  it("an internal gap is reported and blocks the 'same' claim", () => {
    const t = file([...sl(0, 12), ...sl(20, 48)]); // missing 06:00 to 10:00
    const r = cheapestForHours(t, D0, 2, { count: 1 });
    assert.ok(r.ok && !r.allSame && r.limited && r.coverage.internalGaps === 1 && !r.coverage.leadingGap);
    const set = buildRecommendations(t, D0, [], 2);
    assert.match(set.lines[0]!.text, /Prices are known 00:00–06:00 and 10:00–00:00 only \(1 gap between\)/);
    assert.doesNotMatch(set.lines[0]!.text, /costs the same on your tariff/);
  });
  it("a priced window straddling an internal gap is never offered", () => {
    const t = file([...sl(0, 12, 30), ...sl(20, 48, 30)]);
    const r = cheapestForHours(t, D0, 2, { count: 100 });
    assert.ok(r.ok);
    assert.ok(r.windows.every((w) => w.endMs <= D0 + 6 * 3_600_000 || w.startMs >= D0 + 10 * 3_600_000));
  });
  it("with zero valid windows the answer still says how far prices are known", () => {
    const t = file(sl(0, 4)); // two hours of prices; a three hour job cannot fit
    const h = cheapestForHours(t, D0, 3);
    assert.ok(!h.ok);
    assert.match(h.reason, /Prices are known 00:00–02:00 only/);
    const e = cheapestForEnergy(t, D0, 21, 7);
    assert.ok(!e.ok);
    assert.match(e.reason, /Prices are known 00:00–02:00 only/);
    const set = buildRecommendations(t, D0, [{ id: "ev", name: "EV charge", powerKw: 7, energyKwh: 21 }], 3);
    assert.equal(set.lines.length, 0);
    assert.ok(set.unavailable.length >= 2 && set.unavailable.every((u) => /Prices are known 00:00–02:00 only/.test(u.reason)));
  });
  it("no prices at all in the horizon says so", () => {
    const t = file(sl(200, 210));
    const r = cheapestForHours(t, D0, 1);
    assert.ok(!r.ok && /No prices are known/.test(r.reason));
  });
  it("continuous coverage across the horizon still allows the 'same' claim", () => {
    const r = cheapestForHours(file(sl(0, 96)), D0, 3);
    assert.ok(r.ok && r.allSame && r.coverage.full);
  });
});
