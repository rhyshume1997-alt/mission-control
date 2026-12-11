import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { candidateWindows, cheapestWindows, recommend, upcomingCheapest } from "./windows.ts";
import { parseTariff, type Tariff } from "./tariff.ts";
import { dayInfo, daySlots, HALF_HOUR_MS, HOUR_MS } from "./time.ts";

const T = (imp: object): Tariff => { const r = parseTariff({ name: "T", source: "owner", standingChargePencePerDay: 0, import: imp }); assert.ok(r.ok); return r.tariff; };
const tou = T({ kind: "timeOfUse", bands: [{ from: "00:00", to: "05:30", pencePerKwh: 7 }, { from: "05:30", to: "24:00", pencePerKwh: 30 }] });
const flat = T({ kind: "flat", pencePerKwh: 25 });
const NOW = Date.parse("2026-01-15T18:10:00Z");

describe("cheapest windows", () => {
  it("finds the overnight band, aligned to half hours, and never starts in the past", () => {
    const [w] = cheapestWindows(tou.import, NOW, 24 * HOUR_MS, 3 * HOUR_MS, 1);
    assert.equal(w!.startMs, Date.parse("2026-01-16T00:00:00Z"));
    assert.equal(w!.averagePencePerKwh, 7);
    assert.ok(w!.startMs >= NOW);
    assert.equal(w!.startMs % HALF_HOUR_MS, 0);
  });
  it("returns non-overlapping windows, cheapest first, ties to the earlier", () => {
    const ws = cheapestWindows(tou.import, Date.parse("2026-01-15T22:00:00Z"), 24 * HOUR_MS, HOUR_MS, 3);
    assert.equal(ws.length, 3);
    for (let i = 1; i < ws.length; i++) { assert.ok(ws[i]!.startMs >= ws[i - 1]!.endMs || ws[i]!.endMs <= ws[i - 1]!.startMs); assert.ok(ws[i]!.averagePencePerKwh >= ws[0]!.averagePencePerKwh); }
    assert.equal(ws[0]!.startMs, Date.parse("2026-01-15T22:00:00Z") + 2 * HOUR_MS);
  });
  it("respects a deadline", () => {
    const ws = cheapestWindows(tou.import, NOW, 24 * HOUR_MS, 2 * HOUR_MS, 1, Date.parse("2026-01-15T23:00:00Z"));
    assert.equal(ws[0]!.averagePencePerKwh, 30);
  });
  it("skips windows whose prices are not known", () => {
    const h = T({ kind: "halfHourly", slots: daySlots("2026-01-15").slice(40).map((startMs, i) => ({ startMs, endMs: startMs + HALF_HOUR_MS, pencePerKwh: 10 + i })) });
    const all = candidateWindows(h.import, dayInfo("2026-01-15").startMs + 38 * HALF_HOUR_MS, 24 * HOUR_MS, HOUR_MS);
    assert.ok(all.length > 0 && all.length < 10);
    assert.ok(all.every((w) => w.endMs <= dayInfo("2026-01-15").endMs));
  });
  it("finds the correct windows on the 23-hour and 25-hour days", () => {
    for (const date of ["2026-03-29", "2026-10-25"]) {
      const d = dayInfo(date);
      const [w] = cheapestWindows(tou.import, d.startMs, d.endMs - d.startMs, 2 * HOUR_MS, 1);
      assert.equal(w!.averagePencePerKwh, 7, date);
      assert.equal(w!.startMs, d.startMs, date);
    }
  });
});

describe("recommended windows and the saving from shifting", () => {
  const ev = { id: "ev" as const, name: "EV charging", powerKw: 7, energyKwh: 28 };
  it("recommends the cheap band and works out the saving exactly", () => {
    const r = recommend(ev, tou, NOW);
    assert.ok(!("unavailable" in r) && r.window);
    assert.equal(r.label, "forecast");
    assert.equal(r.window!.averagePencePerKwh, 7);
    assert.equal(r.startNow!.averagePencePerKwh, 30);
    assert.equal((r.savingPence as { value: number }).value, 6.44, "(30 - 7) p x 28 kWh");
    assert.match(r.explanation, /about £6.44 less/);
    assert.ok(r.assumptions.some((a) => /advice only/.test(a)));
  });
  it("says there is no saving on a flat tariff, without a made-up window", () => {
    const r = recommend(ev, flat, NOW);
    assert.ok(!("unavailable" in r));
    assert.equal(r.window, null);
    assert.equal((r.savingPence as { value: number }).value, 0);
    assert.match(r.explanation, /No saving/);
  });
  it("an AI or render job that must finish by a deadline may have a smaller saving", () => {
    const job = { id: "render" as const, name: "Render", powerKw: 0.6, energyKwh: 1.2, deadlineMs: Date.parse("2026-01-15T23:00:00Z") };
    const r = recommend(job, tou, NOW);
    assert.ok(!("unavailable" in r));
    assert.equal(r.window, null);
  });
  it("is unavailable without a tariff, with bad input, or when prices are unknown", () => {
    assert.ok("unavailable" in recommend(ev, null, NOW));
    assert.ok("unavailable" in recommend({ ...ev, powerKw: 0 }, tou, NOW));
    assert.ok("unavailable" in recommend({ ...ev, energyKwh: Number.NaN }, tou, NOW));
    const h = T({ kind: "halfHourly", slots: [{ startMs: 0, endMs: HALF_HOUR_MS, pencePerKwh: 1 }] });
    const r = recommend(ev, h, NOW);
    assert.ok("unavailable" in r && /does not know the prices/.test(r.reason));
  });
  it("lists the cheapest upcoming slots, or says why it cannot", () => {
    const u = upcomingCheapest(tou, NOW, 24 * HOUR_MS, 3);
    assert.ok(u.ok && u.slots.length === 3 && u.slots.every((s) => s.pencePerKwh === 7));
    assert.equal(upcomingCheapest(null, NOW).ok, false);
    assert.equal(upcomingCheapest(T({ kind: "halfHourly", slots: [{ startMs: 0, endMs: HALF_HOUR_MS, pencePerKwh: 1 }] }), NOW).ok, false);
  });
});
