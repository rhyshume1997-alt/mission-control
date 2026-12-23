import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ReadingView } from "./feed.ts";
import { duration, formatValue, show } from "./format.ts";
import { DISPLAY_MODES, parseMode, pixelShift, UNIVERSE_SLOT } from "./modes.ts";

const r = (over: Partial<ReadingView>): ReadingView => ({ key: "gpu.temp", label: "GPU temperature", unit: "°C", source: "nvidia_smi", sourceLabel: "nvidia-smi", value: 50, lastValue: 50, measuredAt: 1, ageMs: 1000, availability: "live", reasonCode: null, reason: null, level: "ok", levelReason: "", reliability: null, ...over });

describe("how readings are written", () => {
  it("a live reading shows its number and unit", () => {
    assert.deepEqual({ ...show(r({})) }, { text: "50", unit: "°C", note: null, tone: "ok", current: true });
    assert.equal(formatValue(4_567_597_056, "B").text, "4.6");
    assert.equal(formatValue(1_250_000, "B/s").unit, "Mbit/s");
    assert.equal(formatValue(4350, "MHz").text, "4.35");
    assert.equal(show(r({ key: "app.resolve", unit: "flag", value: 0, level: "no_threshold" })).text, "Not running");
  });

  it("a stale, unavailable or unsupported reading never shows its number, only a dash and why", () => {
    for (const [availability, expect] of [["stale", /Stale, 10 minutes old/], ["unavailable", /Unavailable/], ["unsupported", /Not supported/]] as const) {
      const s = show(r({ availability, value: null, lastValue: 77, ageMs: 600_000, level: "unknown" }));
      assert.equal(s.text, "—");
      assert.equal(s.current, false);
      assert.match(s.note!, expect);
      assert.doesNotMatch(JSON.stringify(s), /77/);
    }
    assert.equal(show(undefined).text, "—");
  });

  it("a live value that somehow arrives with a non-live availability is still not shown", () => {
    assert.equal(show(r({ availability: "stale", value: 50 })).current, false);
  });

  it("warnings carry the reason, and a temperature with no threshold is neutral", () => {
    assert.equal(show(r({ level: "critical", levelReason: "At or above 88 °C." })).tone, "bad");
    assert.equal(show(r({ level: "no_threshold" })).tone, "muted");
  });

  it("uptime is plain", () => {
    assert.equal(duration(90_000), "1 d 1 h");
    assert.equal(duration(3_700), "1 h 1 min");
    assert.equal(duration(120), "2 min");
  });
});

describe("display modes", () => {
  it("has the four modes, parses only those, and Universe is a slot that is not ready", () => {
    assert.deepEqual([...DISPLAY_MODES], ["glance", "command", "universe", "ambient"]);
    assert.equal(parseMode("ambient"), "ambient");
    assert.equal(parseMode("glance"), "glance");
    assert.equal(parseMode("office"), null);
    assert.equal(parseMode(undefined), null);
    assert.equal(UNIVERSE_SLOT.ready, false);
    assert.match(UNIVERSE_SLOT.path, /^\/[a-z]+$/);
  });

  it("the pixel shift moves slowly, stays within range, and visits every step", () => {
    const seen = new Set<string>();
    let prev = pixelShift(0);
    for (let i = 0; i < 9; i += 1) {
      const p = pixelShift(i * 60_000);
      assert.ok(Math.abs(p.x) <= 6 && Math.abs(p.y) <= 6);
      assert.ok(Math.abs(p.x - prev.x) <= 12 && Math.abs(p.y - prev.y) <= 12);
      assert.deepEqual(pixelShift(i * 60_000 + 59_999), p, "constant within a minute");
      seen.add(`${p.x},${p.y}`);
      prev = p;
    }
    assert.equal(seen.size, 9);
  });
});
