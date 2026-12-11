import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { integratePower } from "./intervals.ts";
import { HALF_HOUR_MS } from "./time.ts";

const T0 = Date.parse("2026-01-15T10:00:00Z");
const steady = (watts: number, fromMin: number, toMin: number, every = 5) => Array.from({ length: Math.floor((toMin - fromMin) / every) + 1 }, (_, i) => ({ ts: T0 + (fromMin + i * every) * 60_000, watts }));

describe("integrating power samples into half-hour energy", () => {
  it("1000 W for an hour is 1 kWh, split over two slots", () => {
    const slots = integratePower(steady(1000, 0, 60), T0, T0 + 3_600_000);
    assert.equal(slots.length, 2);
    for (const s of slots) { assert.ok(s.complete); assert.ok(Math.abs(s.kwh! - 0.5) < 1e-9); }
  });
  it("interpolates a ramp linearly", () => {
    const slots = integratePower([{ ts: T0, watts: 0 }, { ts: T0 + 600_000, watts: 1200 }], T0, T0 + HALF_HOUR_MS);
    assert.ok(Math.abs(slots[0]!.kwh! - 0.1) < 1e-9, "average 600 W for 10 minutes");
    assert.equal(slots[0]!.complete, false);
    assert.ok(Math.abs(slots[0]!.coverage - 1 / 3) < 1e-9);
  });
  it("does not fill a gap longer than 15 minutes: the slot is incomplete, not guessed", () => {
    const samples = [...steady(1000, 0, 10), ...steady(1000, 40, 60)];
    const slots = integratePower(samples, T0, T0 + 3_600_000);
    assert.equal(slots[0]!.complete, false);
    assert.ok(slots[0]!.kwh! < 0.2);
    assert.equal(slots[1]!.complete, false);
  });
  it("a slot with no samples has no value at all, not zero", () => {
    const slots = integratePower([], T0, T0 + HALF_HOUR_MS);
    assert.equal(slots[0]!.kwh, null);
    assert.equal(slots[0]!.coverage, 0);
  });
  it("ignores non-finite samples and out-of-order input", () => {
    const messy = [...steady(1000, 0, 30)].reverse().concat([{ ts: T0 + 1, watts: Number.NaN }, { ts: Number.NaN, watts: 5 }]);
    const slots = integratePower(messy, T0, T0 + HALF_HOUR_MS);
    assert.ok(Math.abs(slots[0]!.kwh! - 0.5) < 1e-9);
  });
  it("handles negative power (battery or export) as negative energy", () => {
    const slots = integratePower(steady(-2000, 0, 30), T0, T0 + HALF_HOUR_MS);
    assert.ok(Math.abs(slots[0]!.kwh! + 1) < 1e-9);
  });
  it("aligns slots to real half hours even when the window starts part-way through", () => {
    const slots = integratePower(steady(1000, 7, 62), T0 + 7 * 60_000, T0 + 3_600_000);
    assert.equal(slots[0]!.start, T0);
    assert.equal(slots[0]!.complete, false, "the first slot is only covered from minute 7");
    assert.equal(slots[1]!.complete, true);
  });
});
