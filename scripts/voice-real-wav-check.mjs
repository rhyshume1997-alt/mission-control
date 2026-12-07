#!/usr/bin/env node
/**
 * Drives the speaking-animation adapter from REAL speech samples (made by the real Phonon engine in the isolated desktop test) and checks that
 * every character's mouth level opens and closes with the speech and ends closed. Uses the production envelope code, speaking bus and office adapter.
 * The WAVs are not in the repository. Usage: node scripts/voice-real-wav-check.mjs <folder holding <id>-finished.wav files>
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { envelopeOf, parseWav } from "../src/lib/mission/voice/wav.ts";
import { createSpeakingBus, levelAt } from "../src/lib/mission/voice/speaking.ts";
import { createOfficeSpeaking } from "../src/lib/mission/voice/office-adapter.ts";

const dir = process.argv[2];
if (!dir) { console.error("usage: node scripts/voice-real-wav-check.mjs <folder>"); process.exit(2); }
const ids = ["ozo", "claude", "chatgpt", "gemini", "qwen", "meta", "grok", "sys"];
const rows = [];
for (const id of ids) {
  const file = join(dir, `${id}-finished.wav`);
  if (!existsSync(file)) { rows.push({ id, pass: false, note: "missing" }); continue; }
  const wav = new Uint8Array(readFileSync(file));
  const info = parseWav(wav);
  const env = envelopeOf(wav);
  const bus = createSpeakingBus();
  let t = 0;
  const office = createOfficeSpeaking({ bus, now: () => t });
  const seen = [];
  office.subscribe((l) => seen.push(l[id]));
  const ms = (info.dataBytes / (info.channels * 2) / info.sampleRate) * 1000;
  // The player emits one event per animation frame (about 60 per second); do the same, with the same envelope lookup.
  for (t = 0; t < ms; t += 1000 / 60) bus.emit({ character: id, speaking: true, level: levelAt(env, t), utteranceId: "real" });
  const peak = Math.max(...seen), openFrames = seen.filter((v) => v > 0.2).length, closedFrames = seen.filter((v) => v < 0.05).length;
  bus.emit({ character: id, speaking: false, level: 0, utteranceId: "real" });
  const end = office.level(id);
  const pass = peak > 0.3 && openFrames > 10 && closedFrames > 3 && end === 0;
  rows.push({ id, pass, seconds: +(ms / 1000).toFixed(2), sampleRate: info.sampleRate, envelopePoints: env.length, peak: +peak.toFixed(2), openFrames, closedFrames, levelAfterEnd: end });
}
console.table(rows);
console.log(JSON.stringify({ ok: rows.every((r) => r.pass) }));
process.exit(rows.every((r) => r.pass) ? 0 : 1);
