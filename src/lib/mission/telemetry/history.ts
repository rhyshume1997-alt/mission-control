/**
 * History summaries for graphs: the host's recent samples, grouped into fixed time buckets. A bucket with no live
 * sample is null (a gap), never interpolated, so a graph cannot draw a line through time the machine was silent.
 * Pure.
 */
export type HistoryPoint = { at: number; avg: number; min: number; max: number; n: number };
export type HistorySeries = {
  key: string;
  /** One entry per bucket, oldest first; null where nothing live was measured. */
  buckets: (HistoryPoint | null)[];
  bucketMs: number;
  from: number;
  to: number;
  samples: number;
  /** The share of buckets that hold a sample, 0 to 1. */
  coverage: number;
};

export type Sample = { at: number; values: Record<string, number> };

export function summarise(key: string, samples: Sample[], now: number, windowMs: number, bucketCount: number): HistorySeries {
  const from = now - windowMs;
  const bucketMs = Math.max(1, Math.floor(windowMs / bucketCount));
  const acc: { sum: number; min: number; max: number; n: number }[] = Array.from({ length: bucketCount }, () => ({ sum: 0, min: Infinity, max: -Infinity, n: 0 }));
  let used = 0;
  for (const s of samples) {
    const v = s.values[key];
    if (typeof v !== "number" || !Number.isFinite(v) || s.at < from || s.at > now) continue;
    const i = Math.min(bucketCount - 1, Math.floor((s.at - from) / bucketMs));
    const a = acc[i]!;
    a.sum += v; a.min = Math.min(a.min, v); a.max = Math.max(a.max, v); a.n += 1; used += 1;
  }
  const buckets = acc.map((a, i): HistoryPoint | null => (a.n ? { at: from + i * bucketMs + Math.floor(bucketMs / 2), avg: round(a.sum / a.n), min: round(a.min), max: round(a.max), n: a.n } : null));
  return { key, buckets, bucketMs, from, to: now, samples: used, coverage: buckets.filter(Boolean).length / bucketCount };
}
const round = (n: number) => Math.round(n * 10) / 10;
