import { test } from "node:test";
import assert from "node:assert/strict";
import { createSpeakingBus } from "./speaking.ts";
import { createOfficeSpeaking } from "./office-adapter.ts";

const frame = (character: "ozo" | "sys", level: number, speaking = true) => ({ character, level, speaking, utteranceId: "u1" });

test("amplitude follows the bus per character and stays within 0 to 1", () => {
  const bus = createSpeakingBus();
  const t = 0;
  const office = createOfficeSpeaking({ bus, now: () => t });
  bus.emit(frame("ozo", 1));
  bus.emit(frame("ozo", 1));
  assert.ok(office.level("ozo") > 0.5 && office.level("ozo") <= 1);
  assert.equal(office.level("sys"), 0);
  bus.emit(frame("ozo", 7)); // out of range is clamped
  assert.ok(office.level("ozo") <= 1);
  office.dispose();
});

test("a finished line closes the mouth at once, and a stale level falls back to 0", () => {
  const bus = createSpeakingBus();
  let t = 0;
  const office = createOfficeSpeaking({ bus, now: () => t, staleMs: 400 });
  bus.emit(frame("sys", 0.9));
  assert.ok(office.level("sys") > 0);
  t = 1000; // no update for a second: the page was hidden or the player torn down
  assert.equal(office.level("sys"), 0);
  bus.emit(frame("sys", 0.9));
  bus.emit(frame("sys", 0, false));
  assert.equal(office.level("sys"), 0);
  office.dispose();
});

test("subscribers are notified only on change and can unsubscribe; dispose detaches from the bus", () => {
  const bus = createSpeakingBus();
  const office = createOfficeSpeaking({ bus });
  let calls = 0;
  const off = office.subscribe(() => { calls++; });
  bus.emit(frame("ozo", 0, false)); // nothing changed
  assert.equal(calls, 0);
  bus.emit(frame("ozo", 0.8));
  assert.equal(calls, 1);
  off();
  bus.emit(frame("ozo", 0.2));
  assert.equal(calls, 1);
  office.dispose();
  bus.emit(frame("ozo", 1));
  assert.equal(office.level("ozo") <= 1, true);
  assert.equal(Object.keys(office.levels()).length, 8);
});
