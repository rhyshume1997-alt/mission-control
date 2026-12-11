import { isSourceId, sensorDef, SOURCES, type SourceId, type Unit } from "./registry.ts";

/**
 * One reading, as the tablet, Sys and Ozo all see it. A reading always says where it came from, its unit, when it was
 * measured and whether it can be trusted as current. The four availabilities:
 *
 *   live         measured recently by a real source; `value` is current.
 *   stale        measured, but too long ago. `value` is null (it is never shown as current); `lastValue` keeps the old
 *                number only so a screen can say "last seen".
 *   unavailable  the source exists but gave nothing (not running, not enabled, no answer, "N/A").
 *   unsupported  this machine or source cannot give this reading at all.
 *
 * Pure: no database, HTTP or browser code. Nothing here substitutes a number for a missing one.
 */
export type Availability = "live" | "stale" | "unavailable" | "unsupported";

export type Reading = {
  key: string;
  label: string;
  unit: Unit;
  source: SourceId;
  sourceLabel: string;
  /** Current value. Null unless availability is "live". */
  value: number | null;
  /** The last number measured, kept only for "last seen" text on a stale reading. */
  lastValue: number | null;
  measuredAt: number | null;
  availability: Availability;
  /** Why it is not live, in plain English. Null when live. */
  reason: string | null;
  ageMs: number | null;
};

/** What a collector (or the host, for the legacy fields) reports for one source in one cycle. */
export type ReadingGroup = {
  source: SourceId;
  /** Epoch milliseconds the source was read. */
  at: number;
  state: "live" | "unavailable" | "unsupported";
  reason?: string | null;
  values: Record<string, number | null>;
  /** Why a null value is missing: the whole source, or one sensor. */
  missing?: Record<string, "unavailable" | "unsupported">;
  labels?: Record<string, string>;
};

const MAX_GROUPS = 4;
const MAX_VALUES = 48;
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().replace(/\p{Cc}/gu, " ").slice(0, max) : null);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Validate readings submitted by a collector. Unknown sources and unknown keys are dropped, numbers must be finite,
 * and the measured time can never be in the future of `receivedAt`. Returns plain data, or null when nothing usable.
 */
export function normalizeGroups(input: unknown, receivedAt: number): ReadingGroup[] | null {
  if (!Array.isArray(input)) return null;
  const out: ReadingGroup[] = [];
  let total = 0;
  for (const raw of input.slice(0, MAX_GROUPS)) {
    if (!isRecord(raw) || !isSourceId(raw.source)) continue;
    const at = typeof raw.at === "number" && Number.isFinite(raw.at) && raw.at > 0 ? Math.min(raw.at, receivedAt) : receivedAt;
    const state = raw.state === "live" || raw.state === "unavailable" || raw.state === "unsupported" ? raw.state : "unavailable";
    const labels: Record<string, string> = {};
    if (isRecord(raw.labels)) for (const [k, v] of Object.entries(raw.labels).slice(0, MAX_VALUES)) { const t = text(v, 40); if (t) labels[k] = t; }
    const values: Record<string, number | null> = {};
    const missing: Record<string, "unavailable" | "unsupported"> = {};
    if (isRecord(raw.values)) {
      for (const [key, value] of Object.entries(raw.values)) {
        if (total >= MAX_VALUES) break;
        if (!sensorDef(key, labels)) continue;
        if (value === null) { values[key] = null; total += 1; continue; }
        if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e13) { values[key] = value; total += 1; }
      }
    }
    if (isRecord(raw.missing)) for (const [key, why] of Object.entries(raw.missing).slice(0, MAX_VALUES)) if (sensorDef(key, labels) && (why === "unavailable" || why === "unsupported")) missing[key] = why;
    const reason = text(raw.reason, 160);
    out.push({ source: raw.source, at, state, ...(reason ? { reason } : {}), values, ...(Object.keys(missing).length ? { missing } : {}), ...(Object.keys(labels).length ? { labels } : {}) });
  }
  return out.length ? out : null;
}

/** The reading for one key of one group, judged at `now`. */
export function judge(group: ReadingGroup, key: string, now: number, staleAfterMs: number): Reading | null {
  const def = sensorDef(key, group.labels);
  if (!def) return null;
  const raw = Object.hasOwn(group.values, key) ? group.values[key] : null;
  const base = { key, label: def.label, unit: def.unit, source: group.source, sourceLabel: SOURCES[group.source], measuredAt: group.at };
  const future = group.at > now + 60_000;
  const age = future ? null : Math.max(0, now - group.at);
  if (group.state !== "live" || raw === null || raw === undefined) {
    const availability = group.state === "unsupported" || group.missing?.[key] === "unsupported" ? "unsupported" : "unavailable";
    const reason = group.missing?.[key] ? sensorReason(group, key, availability) : (group.reason ?? (availability === "unsupported" ? "This source cannot give this reading." : "The source gave no value."));
    return { ...base, value: null, lastValue: null, availability, ageMs: age, reason };
  }
  // A time in the future of ours cannot be trusted: do not call it current.
  if (future) return { ...base, value: null, lastValue: raw, availability: "stale", ageMs: null, reason: "The source's clock is ahead of Mission Control's." };
  if (age! > staleAfterMs) return { ...base, value: null, lastValue: raw, availability: "stale", ageMs: age, reason: `Last measured ${describeAge(age!)} ago.` };
  return { ...base, value: raw, lastValue: raw, availability: "live", ageMs: age, reason: null };
}
const sensorReason = (group: ReadingGroup, key: string, availability: Availability): string =>
  availability === "unsupported" ? "This source does not expose this sensor." : (group.reason ?? "The source gave no value for this sensor.");

export function describeAge(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s} seconds`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} minutes`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`;
}

/** Every reading in the groups, judged at `now`. Later groups win for the same key. */
export function readingsFrom(groups: ReadingGroup[], now: number, staleAfterMs: number): Reading[] {
  const byKey = new Map<string, Reading>();
  for (const group of groups) {
    const keys = new Set([...Object.keys(group.values), ...Object.keys(group.missing ?? {})]);
    for (const key of keys) {
      const r = judge(group, key, now, staleAfterMs);
      if (r) byKey.set(key, r);
    }
  }
  return [...byKey.values()];
}

/** Whether a number may be shown as a current measurement. The only way a screen should decide. */
export const isCurrent = (r: Reading | null | undefined): r is Reading & { value: number } => !!r && r.availability === "live" && r.value !== null;
