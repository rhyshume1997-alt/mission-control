import { ruleKey } from "./registry.ts";
import { isCurrent, type Reading } from "./reading.ts";

/**
 * Thresholds come from configuration, one rule per sensor, each with how far that sensor can be trusted. Mission Control
 * does not know what temperature is safe for this owner's CPU, GPU, coolant or drives, and there is no universal figure,
 * so it ships none: a temperature with no configured rule is "no threshold set", never "ok". Only plain use percentages
 * (CPU, memory, disk) have defaults, because "nearly full" does not depend on the part.
 *
 * Pure. The host reads the owner's file (`telemetry-thresholds.json` in the data folder) and hands the parsed rules here.
 */
export type Reliability = "high" | "medium" | "low" | "unverified";
export type ThresholdRule = { warnAbove?: number; criticalAbove?: number; warnBelow?: number; criticalBelow?: number; reliability: Reliability; note?: string };
export type ThresholdConfig = Record<string, ThresholdRule>;

export const DEFAULT_THRESHOLDS: ThresholdConfig = {
  "cpu.util": { warnAbove: 90, criticalAbove: 98, reliability: "high", note: "Sustained use only matters; a short spike is normal." },
  "mem.util": { warnAbove: 85, criticalAbove: 95, reliability: "high" },
  "disk.used.*": { warnAbove: 85, criticalAbove: 95, reliability: "high" },
};

const RELIABILITY: Reliability[] = ["high", "medium", "low", "unverified"];
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e9 ? v : undefined);

/** Parse the owner's file. Anything invalid is skipped and listed in `errors`; the defaults stay for keys not mentioned. */
export function parseThresholds(raw: unknown): { config: ThresholdConfig; errors: string[] } {
  const errors: string[] = [];
  const config: ThresholdConfig = { ...DEFAULT_THRESHOLDS };
  if (raw === null || raw === undefined) return { config, errors };
  if (typeof raw !== "object" || Array.isArray(raw)) return { config, errors: ["The thresholds file must be an object of sensor keys."] };
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, 64)) {
    if (!/^[a-z][a-z0-9_]{0,15}(\.[a-z0-9_*]{1,24}){1,2}$/.test(key)) { errors.push(`${key.slice(0, 40)}: not a sensor key`); continue; }
    if (!value || typeof value !== "object" || Array.isArray(value)) { errors.push(`${key}: a rule must be an object`); continue; }
    const v = value as Record<string, unknown>;
    const rule: ThresholdRule = { reliability: "unverified" };
    if (typeof v.reliability === "string" && RELIABILITY.includes(v.reliability as Reliability)) rule.reliability = v.reliability as Reliability;
    else errors.push(`${key}: reliability missing or not one of ${RELIABILITY.join(", ")}, treated as unverified`);
    for (const f of ["warnAbove", "criticalAbove", "warnBelow", "criticalBelow"] as const) {
      if (v[f] === undefined) continue;
      const n = num(v[f]);
      if (n === undefined) errors.push(`${key}.${f}: not a number`); else rule[f] = n;
    }
    if (typeof v.note === "string") rule.note = v.note.replace(/\p{Cc}/gu, " ").slice(0, 160);
    if (rule.warnAbove !== undefined && rule.criticalAbove !== undefined && rule.criticalAbove < rule.warnAbove) { errors.push(`${key}: criticalAbove is below warnAbove`); continue; }
    if (rule.warnBelow !== undefined && rule.criticalBelow !== undefined && rule.criticalBelow > rule.warnBelow) { errors.push(`${key}: criticalBelow is above warnBelow`); continue; }
    config[key] = rule;
  }
  return { config, errors };
}

/** unknown: no current reading. no_threshold: current, but nobody has said what is too high. */
export type Level = "ok" | "warn" | "critical" | "unknown" | "no_threshold";
export type LevelCode = "no_reading" | "no_threshold" | "within_range" | "above_warn" | "above_critical" | "below_warn" | "below_critical";
/** `code`, `limit` and `capped` carry the same facts as `reason` without any free text, for screens that must not relay prose. */
export type Assessment = { level: Level; reason: string; reliability: Reliability | null; code: LevelCode; limit: number | null; capped: boolean };

export function assessReading(reading: Reading | null | undefined, config: ThresholdConfig): Assessment {
  if (!isCurrent(reading)) return { level: "unknown", reason: reading?.reason ?? "No reading.", reliability: null, code: "no_reading", limit: null, capped: false };
  const rule = config[reading.key] ?? config[ruleKey(reading.key)];
  if (!rule) return { level: "no_threshold", reason: "No threshold is set for this sensor.", reliability: null, code: "no_threshold", limit: null, capped: false };
  const v = reading.value;
  let level: Level = "ok";
  let reason = "Within the configured range.";
  let code: LevelCode = "within_range";
  let limit: number | null = null;
  if (rule.criticalAbove !== undefined && v >= rule.criticalAbove) { level = "critical"; reason = `At or above ${rule.criticalAbove} ${reading.unit}.`; code = "above_critical"; limit = rule.criticalAbove; }
  else if (rule.criticalBelow !== undefined && v <= rule.criticalBelow) { level = "critical"; reason = `At or below ${rule.criticalBelow} ${reading.unit}.`; code = "below_critical"; limit = rule.criticalBelow; }
  else if (rule.warnAbove !== undefined && v >= rule.warnAbove) { level = "warn"; reason = `At or above ${rule.warnAbove} ${reading.unit}.`; code = "above_warn"; limit = rule.warnAbove; }
  else if (rule.warnBelow !== undefined && v <= rule.warnBelow) { level = "warn"; reason = `At or below ${rule.warnBelow} ${reading.unit}.`; code = "below_warn"; limit = rule.warnBelow; }
  // A sensor the owner has not vouched for can raise a warning, never a critical alarm on its own.
  let capped = false;
  if (level === "critical" && (rule.reliability === "low" || rule.reliability === "unverified")) { level = "warn"; capped = true; reason += ` Sensor reliability is ${rule.reliability}, so this is a warning only.`; }
  return { level, reason, reliability: rule.reliability, code, limit, capped };
}
