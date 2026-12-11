import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { averageRate, costOf, parseTariff, rateAt, type Tariff } from "./tariff.ts";
import { dayInfo, HALF_HOUR_MS, daySlots } from "./time.ts";

const base = { name: "Test", source: "owner" as const, standingChargePencePerDay: 50 };
const tou = { kind: "timeOfUse" as const, bands: [{ from: "00:00", to: "05:00", pencePerKwh: 7 }, { from: "05:00", to: "24:00", pencePerKwh: 30 }] };
const ok = (t: object): Tariff => { const r = parseTariff({ ...base, ...t }); assert.ok(r.ok, JSON.stringify(r)); return r.tariff; };

describe("tariff validation", () => {
  it("accepts flat, time-of-use and half-hourly schedules, with an optional export rate", () => {
    ok({ import: { kind: "flat", pencePerKwh: 25 }, export: { kind: "flat", pencePerKwh: 15 } });
    ok({ import: tou });
    ok({ import: { kind: "halfHourly", slots: [{ startMs: 0, endMs: HALF_HOUR_MS, pencePerKwh: -2.5 }] } });
  });
  it("refuses bad shapes, gaps, overlaps, bands that cross midnight and impossible numbers", () => {
    const bad: object[] = [
      { import: { kind: "flat", pencePerKwh: 9999 } }, { import: { kind: "flat", pencePerKwh: Number.NaN } }, { import: { kind: "flat" } }, { import: { kind: "mystery" } }, { standingChargePencePerDay: -1, import: { kind: "flat", pencePerKwh: 1 } },
      { import: { kind: "timeOfUse", bands: [{ from: "00:00", to: "05:00", pencePerKwh: 7 }, { from: "06:00", to: "24:00", pencePerKwh: 30 }] } },
      { import: { kind: "timeOfUse", bands: [{ from: "00:00", to: "06:00", pencePerKwh: 7 }, { from: "05:00", to: "24:00", pencePerKwh: 30 }] } },
      { import: { kind: "timeOfUse", bands: [{ from: "00:00", to: "05:00", pencePerKwh: 7 }] } },
      { import: { kind: "timeOfUse", bands: [{ from: "23:00", to: "05:00", pencePerKwh: 7 }, { from: "05:00", to: "23:00", pencePerKwh: 30 }] } },
      { import: { kind: "timeOfUse", bands: [{ from: "25:00", to: "26:00", pencePerKwh: 7 }] } },
      { import: { kind: "halfHourly", slots: [{ startMs: 1, endMs: HALF_HOUR_MS + 1, pencePerKwh: 1 }] } },
      { import: { kind: "halfHourly", slots: [{ startMs: 0, endMs: 3_600_000, pencePerKwh: 1 }] } },
      { import: { kind: "halfHourly", slots: [{ startMs: 0, endMs: HALF_HOUR_MS, pencePerKwh: 1 }, { startMs: 0, endMs: HALF_HOUR_MS, pencePerKwh: 2 }] } },
      { import: { kind: "flat", pencePerKwh: 1 }, extra: true },
    ];
    for (const b of bad) assert.equal(parseTariff({ ...base, ...b }).ok, false, JSON.stringify(b));
    assert.equal(parseTariff(null).ok, false);
  });
});

describe("rates in London time", () => {
  const t = ok({ import: tou });
  it("a time-of-use band follows the London wall clock, summer and winter", () => {
    assert.equal(rateAt(t.import, Date.parse("2026-01-15T04:59:00Z")), 7);
    assert.equal(rateAt(t.import, Date.parse("2026-01-15T05:00:00Z")), 30);
    assert.equal(rateAt(t.import, Date.parse("2026-07-15T03:59:00Z")), 7, "04:59 BST");
    assert.equal(rateAt(t.import, Date.parse("2026-07-15T04:00:00Z")), 30, "05:00 BST");
    assert.equal(rateAt(t.import, Date.parse("2026-07-14T23:00:00Z")), 7, "00:00 BST");
  });
  it("on the 23-hour day the cheap band is one hour shorter in real time", () => {
    const d = dayInfo("2026-03-29");
    const cheap = daySlots("2026-03-29").filter((s) => rateAt(t.import, s) === 7).length;
    assert.equal(cheap, 8, "00:00 to 05:00 local is four real hours on this day (01:00 to 02:00 does not exist)");
    assert.equal(d.slots - cheap, 38);
  });
  it("on the 25-hour day the cheap band is one hour longer in real time", () => {
    const cheap = daySlots("2026-10-25").filter((s) => rateAt(t.import, s) === 7).length;
    assert.equal(cheap, 12, "six real hours: the repeated 01:00 hour has the cheap rate both times");
  });
  it("half-hourly slots are exact and a missing slot is unknown, never zero", () => {
    const h = ok({ import: { kind: "halfHourly", slots: [{ startMs: 0, endMs: HALF_HOUR_MS, pencePerKwh: 12 }, { startMs: HALF_HOUR_MS, endMs: 2 * HALF_HOUR_MS, pencePerKwh: -3 }] } });
    assert.equal(rateAt(h.import, 1000), 12);
    assert.equal(rateAt(h.import, HALF_HOUR_MS), -3);
    assert.equal(rateAt(h.import, 2 * HALF_HOUR_MS), null);
    assert.equal(averageRate(h.import, 0, 2 * HALF_HOUR_MS), (12 + -3) / 2);
    assert.equal(averageRate(h.import, 0, 3 * HALF_HOUR_MS), null, "any unknown minute makes the whole interval unknown");
    assert.equal(costOf(h.import, 0, 2 * HALF_HOUR_MS, 2), 9);
  });
  it("splits an interval across a band edge by time", () => {
    const start = Date.parse("2026-01-15T04:45:00Z");
    const end = Date.parse("2026-01-15T05:15:00Z");
    assert.equal(averageRate(t.import, start, end), (7 * 15 + 30 * 15) / 30);
    assert.equal(costOf(t.import, start, end, 1), 18.5);
  });
  it("is null for an empty or backwards interval and a non-finite quantity", () => {
    assert.equal(averageRate(t.import, 5, 5), null);
    assert.equal(averageRate(t.import, 10, 5), null);
    assert.equal(costOf(t.import, 0, 60_000, Number.NaN), null);
  });
  it("flat rates are the same everywhere, including negative export-style values", () => {
    const f = ok({ import: { kind: "flat", pencePerKwh: 25 } });
    assert.equal(rateAt(f.import, 123), 25);
    assert.equal(costOf(f.import, 0, HALF_HOUR_MS, 2), 50);
  });
});
