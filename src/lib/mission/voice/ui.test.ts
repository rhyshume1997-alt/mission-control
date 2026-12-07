import assert from "node:assert/strict";
import { it } from "node:test";
import { CAPTURE_RATE, downsample, toWav16k } from "./capture.ts";
import { createSpeakingBus, decodeEnvelope, levelAt } from "./speaking.ts";
import { parseWav } from "./wav.ts";

it("capture: downsamples 48 kHz to a valid 16 kHz mono WAV of the right length", () => {
  const sec = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i / 20) * 0.5);
  const wav = toWav16k([sec.subarray(0, 20000), sec.subarray(20000)], 48000);
  const info = parseWav(wav);
  assert.deepEqual([info.sampleRate, info.channels, info.bits, info.durationMs], [CAPTURE_RATE, 1, 16, 1000]);
  assert.equal(downsample(sec, 16000).length, sec.length, "already 16 kHz is untouched");
  assert.throws(() => downsample(new Float32Array(10), 8000));
});

it("speaking bus: per-character and wildcard subscribers, unsubscribe, and envelope level lookup", () => {
  const bus = createSpeakingBus();
  const seen: string[] = [];
  const off = bus.subscribe("ozo", (s) => seen.push("ozo:" + s.level));
  bus.subscribe("*", (s) => seen.push("all:" + s.character));
  bus.emit({ character: "ozo", speaking: true, level: 0.5, utteranceId: "u" });
  bus.emit({ character: "grok", speaking: true, level: 0.1, utteranceId: "u" });
  off();
  bus.emit({ character: "ozo", speaking: false, level: 0, utteranceId: "u" });
  assert.deepEqual(seen, ["ozo:0.5", "all:ozo", "all:grok", "all:ozo"]);
  const env = decodeEnvelope(btoa(String.fromCharCode(0, 255, 51)));
  assert.deepEqual([levelAt(env, 0), levelAt(env, 20), levelAt(env, 40), levelAt(env, 500)], [0, 1, 0.2, 0]);
});
