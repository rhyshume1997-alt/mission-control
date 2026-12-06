import type { MemoryEvidence } from "../ai/estimator.ts";

/** Below these, a model kept warm for Ozo is unloaded at once instead of waiting out its 5-minute retention. */
export const pressureLimits = { ramAvailableBytes: 4 * 1024 ** 3, vramFreeBytes: 1.5 * 1024 ** 3, maxAgeMs: 5 * 60_000 };

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

/**
 * A reason the desktop is under memory pressure, from a current same-sample hardware observation, or null. Missing or stale
 * evidence is not pressure: Ollama's own 5-minute retention still frees the model.
 */
export function pressureReason(memory: Pick<MemoryEvidence, "vramTotal" | "vramUsed" | "ramAvailable" | "at"> | null, now: number): string | null {
  if (!memory || now - memory.at > pressureLimits.maxAgeMs) return null;
  if (memory.ramAvailable !== null && memory.ramAvailable < pressureLimits.ramAvailableBytes) return `only ${gb(memory.ramAvailable)} GB of RAM free on the desktop`;
  if (memory.vramTotal !== null && memory.vramUsed !== null && memory.vramTotal - memory.vramUsed < pressureLimits.vramFreeBytes)
    return `only ${gb(memory.vramTotal - memory.vramUsed)} GB of graphics memory free on the desktop`;
  return null;
}
