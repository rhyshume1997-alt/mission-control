/**
 * From power samples to energy in half-hour slots. Pure.
 *
 * Power (watts) is sampled every few minutes. Between two samples no more than `maxGapMs` apart the power is taken to
 * change in a straight line, and the energy is the area under it. A longer gap is NOT filled in: that time has no energy
 * and the slot is reported incomplete. A slot counts as complete only when at least 95 percent of it is covered.
 */
import { HALF_HOUR_MS } from "./time.ts";

export type PowerSample = { ts: number; watts: number };
export type Slot = { start: number; end: number; kwh: number | null; coverage: number; complete: boolean };

export const MAX_GAP_MS = 15 * 60_000;
export const COMPLETE_COVERAGE = 0.95;

export function integratePower(samples: PowerSample[], from: number, to: number, slotMs = HALF_HOUR_MS, maxGapMs = MAX_GAP_MS): Slot[] {
  const clean = samples.filter((s) => Number.isFinite(s.ts) && Number.isFinite(s.watts)).sort((a, b) => a.ts - b.ts);
  const first = Math.floor(from / slotMs) * slotMs;
  const slots: { start: number; wh: number; covered: number }[] = [];
  for (let t = first; t < to; t += slotMs) slots.push({ start: t, wh: 0, covered: 0 });
  const at = (ms: number) => Math.floor((ms - first) / slotMs);
  for (let i = 0; i + 1 < clean.length; i++) {
    const a = clean[i]!;
    const b = clean[i + 1]!;
    if (b.ts <= a.ts || b.ts - a.ts > maxGapMs) continue;
    const lo = Math.max(a.ts, from);
    const hi = Math.min(b.ts, to);
    if (hi <= lo) continue;
    const power = (t: number) => a.watts + ((b.watts - a.watts) * (t - a.ts)) / (b.ts - a.ts);
    for (let k = at(lo); k <= at(hi - 1) && k < slots.length; k++) {
      if (k < 0) continue;
      const s0 = Math.max(lo, slots[k]!.start);
      const s1 = Math.min(hi, slots[k]!.start + slotMs);
      if (s1 <= s0) continue;
      slots[k]!.wh += ((power(s0) + power(s1)) / 2) * ((s1 - s0) / 3_600_000);
      slots[k]!.covered += s1 - s0;
    }
  }
  return slots.map((s) => {
    const coverage = Math.min(1, s.covered / slotMs);
    const complete = coverage >= COMPLETE_COVERAGE;
    return { start: s.start, end: s.start + slotMs, kwh: s.covered > 0 ? s.wh / 1000 : null, coverage, complete };
  });
}
