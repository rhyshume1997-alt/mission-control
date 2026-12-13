/**
 * Unusual consumption, from a simple baseline anyone can check. Pure.
 *
 * For each London hour of the day, and separately for weekdays and weekends, the baseline is the MEDIAN of the same hour
 * on the earlier days. An hour is unusual when it is more than the median plus the largest of: three times the usual
 * spread (median absolute deviation, scaled), 0.3 kWh, and half the median. At least seven earlier comparable hours are
 * needed; with fewer, nothing is judged and the answer says so.
 */
import { figure, round, unavailable, type Figure } from "./types.ts";
import { londonParts, HOUR_MS } from "./time.ts";

export type HourUse = { startMs: number; kwh: number };
export type Anomaly = { startMs: number; kwh: number; typicalKwh: number; thresholdKwh: number; samples: number; explanation: string };
export const MIN_SAMPLES = 7;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
const DAY = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function detectUnusual(history: HourUse[], evaluate: HourUse[], basis: string): { available: true; label: "estimate"; anomalies: Anomaly[]; judged: number; method: string; assumptions: string[] } | Extract<Figure, { available: false }> {
  const method = "Compared each hour with the median of the same London hour on earlier weekdays (or weekends); flagged it when above the median plus a spread allowance.";
  const assumptions = [`Based on ${basis}`, `Needs at least ${MIN_SAMPLES} earlier comparable hours`, "A flagged hour differs from the earlier readings used for comparison. It can occur without a fault.", "Hours with missing readings are not in the history"];
  const key = (ms: number) => { const p = londonParts(ms); return `${p.weekday >= 5 ? "we" : "wd"}-${p.hour}`; };
  const groups = new Map<string, { start: number; kwh: number }[]>();
  for (const h of history) { if (!Number.isFinite(h.kwh)) continue; const k = key(h.startMs); groups.set(k, [...(groups.get(k) ?? []), { start: h.startMs, kwh: h.kwh }]); }
  const anomalies: Anomaly[] = [];
  let judged = 0;
  for (const e of evaluate) {
    if (!Number.isFinite(e.kwh)) continue;
    const earlier = (groups.get(key(e.startMs)) ?? []).filter((x) => x.start < e.startMs - HOUR_MS / 2 || x.start >= e.startMs + HOUR_MS / 2).filter((x) => x.start < e.startMs).map((x) => x.kwh);
    if (earlier.length < MIN_SAMPLES) continue;
    judged += 1;
    const typical = median(earlier);
    const mad = median(earlier.map((x) => Math.abs(x - typical))) * 1.4826;
    const threshold = typical + Math.max(3 * mad, 0.3, 0.5 * typical);
    if (e.kwh > threshold) {
      const p = londonParts(e.startMs);
      anomalies.push({ startMs: e.startMs, kwh: round(e.kwh, 2), typicalKwh: round(typical, 2), thresholdKwh: round(threshold, 2), samples: earlier.length,
        explanation: `${DAY[p.weekday]} ${String(p.hour).padStart(2, "0")}:00 used ${round(e.kwh, 2)} kWh. The median for that hour over the last ${earlier.length} ${p.weekday >= 5 ? "weekend" : "weekday"} days is ${round(typical, 2)} kWh; anything above ${round(threshold, 2)} kWh is flagged.` });
    }
  }
  if (judged === 0) return unavailable("estimate", `Not enough history: at least ${MIN_SAMPLES} earlier comparable hours are needed.`, method, assumptions);
  return { available: true, label: "estimate", anomalies, judged, method, assumptions };
}
export { figure };
