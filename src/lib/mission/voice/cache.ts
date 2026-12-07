import { createHash } from "node:crypto";
import type { SpeakOutput } from "./engine.ts";

/** In-memory only. Generated speech for fixed phrases and replies, never microphone audio. Nothing here reaches the disk. */
export function createPhraseCache(limits = { maxBytes: 24 * 1024 * 1024, maxEntryBytes: 2 * 1024 * 1024, maxEntries: 200 }) {
  const map = new Map<string, SpeakOutput>();
  let bytes = 0;
  const size = (v: SpeakOutput) => v.wav.length + v.envelope.length;
  return {
    key: (engine: string, voice: string, speed: number, text: string) => createHash("sha256").update([engine, voice, speed.toFixed(2), text].join("\u0000")).digest("hex"),
    get(key: string): SpeakOutput | null {
      const v = map.get(key);
      if (!v) return null;
      map.delete(key); map.set(key, v); // most recently used last
      return v;
    },
    set(key: string, value: SpeakOutput): boolean {
      if (size(value) > limits.maxEntryBytes) return false;
      const old = map.get(key);
      if (old) { bytes -= size(old); map.delete(key); }
      map.set(key, value); bytes += size(value);
      while (bytes > limits.maxBytes || map.size > limits.maxEntries) {
        const first = map.keys().next().value as string;
        bytes -= size(map.get(first)!); map.delete(first);
      }
      return true;
    },
    clear() { map.clear(); bytes = 0; },
    stats: () => ({ entries: map.size, bytes, maxBytes: limits.maxBytes }),
  };
}
export type PhraseCache = ReturnType<typeof createPhraseCache>;
