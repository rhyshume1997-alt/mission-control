import type { Reading } from "../telemetry/reading.ts";
import type { Assessment, LevelCode } from "../telemetry/thresholds.ts";
import type { IntegrationState } from "../integrations/status.ts";

/**
 * The tablet never relays text written by another system. Every reason the feed or the briefing shows is one of the
 * fixed codes below, with a fixed message defined here. A collector, a container, Home Assistant, a task or a threshold
 * file can say whatever it likes; none of it reaches the tablet. Detail stays on the operator-only pages.
 */
export type ReasonCode = "not_reported" | "hwinfo_unavailable" | "source_error" | "unsupported" | "stale" | "clock_ahead";

export const REASON_TEXT: Record<ReasonCode, string> = {
  not_reported: "This collector has not reported it.",
  hwinfo_unavailable: "HWiNFO readings unavailable.",
  source_error: "Reading unavailable, source error.",
  unsupported: "This sensor isn't supported.",
  stale: "The last reading is stale.",
  clock_ahead: "The source's clock is ahead of Mission Control's.",
};

/** Classifies by availability, source and age only, never by the source's own wording. Null for a live reading. */
export function reasonCodeOf(r: Pick<Reading, "availability" | "source" | "ageMs" | "measuredAt">): ReasonCode | null {
  switch (r.availability) {
    case "live": return null;
    case "unsupported": return "unsupported";
    case "stale": return r.ageMs === null ? "clock_ahead" : "stale";
    default:
      if (r.measuredAt === null && r.ageMs === null) return "not_reported";
      return r.source === "hwinfo" ? "hwinfo_unavailable" : "source_error";
  }
}

const num = (n: number) => (Number.isFinite(n) ? String(Math.round(n * 100) / 100) : "?");
const UNIT_OK = /^(%|°C|W|MHz|RPM|B|B\/s|GB|MB|s|kWh|count|flag)$/;

/** Fixed message for a threshold result. Only the owner's own numeric limit and the sensor's registry unit are used. */
export function levelText(a: Pick<Assessment, "code" | "limit" | "capped" | "reliability">, unit: string): string {
  const u = UNIT_OK.test(unit) ? ` ${unit}` : "";
  const lim = a.limit === null ? "" : `${num(a.limit)}${u}`;
  const base: Record<LevelCode, string> = {
    no_reading: "No current reading.",
    no_threshold: "No threshold is set for this sensor.",
    within_range: "Within the configured range.",
    above_warn: `At or above the warning limit of ${lim}.`,
    above_critical: `At or above the critical limit of ${lim}.`,
    below_warn: `At or below the warning limit of ${lim}.`,
    below_critical: `At or below the critical limit of ${lim}.`,
  };
  return base[a.code] + (a.capped ? ` Sensor reliability is ${a.reliability === "low" ? "low" : "unverified"}, so this is a warning only.` : "");
}

/** Service wording: fixed labels only. Names, groups and reasons from the integrations are never passed on. */
export const SERVICE_LABELS: Record<string, { name: string; group: string }> = {
  n8n: { name: "n8n automation", group: "Automation" },
  "home-assistant": { name: "Home Assistant", group: "Home" },
  notifications: { name: "Notifications", group: "Home" },
  "uptime-kuma": { name: "Uptime Kuma", group: "Monitoring" },
};
export const SERVICE_CATEGORIES: { prefix: string; id: string; name: string; group: string }[] = [
  { prefix: "collector:", id: "collectors", name: "Device collectors", group: "Devices" },
  { prefix: "worker:", id: "workers", name: "Workers", group: "Workers" },
  { prefix: "business:", id: "business", name: "Business integrations", group: "Business" },
  { prefix: "demo:", id: "demo", name: "Demonstration integrations", group: "Business" },
];
export const SERVICE_OTHER = { id: "other", name: "Other services", group: "Other" };
export const SERVICE_REASON: Record<IntegrationState, string> = {
  not_configured: "Not set up.",
  unverified: "Set up, but nothing has confirmed it works.",
  connected: "Connected.",
  operational: "Working.",
  degraded: "Degraded or unavailable.",
};

/** Energy and home readings: only these known sensor kinds, with these labels and units. */
export type EnergySensor = { label: string; unit: "W" | "kWh" | "%" | null; kind: "power" | "energy" | "percent" | "status"; boolean?: true };
export const ENERGY_SENSORS: Record<string, EnergySensor> = {
  "usage-power": { label: "Power now", unit: "W", kind: "power" },
  "usage-energy": { label: "Used today", unit: "kWh", kind: "energy" },
  "solar-power": { label: "Solar power now", unit: "W", kind: "power" },
  "solar-energy": { label: "Solar today", unit: "kWh", kind: "energy" },
  "battery-soc": { label: "Battery charge", unit: "%", kind: "percent" },
  "battery-power": { label: "Battery power", unit: "W", kind: "power" },
  "sunshine-status": { label: "Sunshine running", unit: null, kind: "status", boolean: true },
};
/** Own-property lookup only: "constructor", "toString" and "__proto__" are never found in a table. */
export function own<T>(table: Record<string, T>, key: unknown): T | undefined {
  return typeof key === "string" && Object.hasOwn(table, key) ? table[key] : undefined;
}
/** Why an energy reading is not current. "Not updated" (Home Assistant says it has not changed) is kept apart from "no timestamp" (it never said when). */
export type EnergyReasonCode = "not_read" | "source_error" | "no_update_time" | "not_updated" | "clock_ahead";
export const ENERGY_REASON_TEXT: Record<EnergyReasonCode, string> = {
  not_read: "Mission Control has not read Home Assistant recently.",
  source_error: "Reading unavailable, source error.",
  no_update_time: "Home Assistant gave no update time for this sensor.",
  not_updated: "Home Assistant has not updated this sensor recently.",
  clock_ahead: "The sensor's update time is ahead of Mission Control's clock.",
};
export const ENERGY_REASON: Record<IntegrationState, string> = {
  not_configured: "No home or energy source is set up on Mission Control yet.",
  unverified: "Set up, but no reading has confirmed it.",
  connected: "Connected.",
  operational: "Readings are arriving.",
  degraded: "Readings are unavailable.",
};

export const SECURITY_LABELS = new Set(["Defender", "Signatures", "Firewall", "Firewall profiles on", "Security events counted (24 h)", "Not read", "Needs a look", "Services offline (Kuma)"]);
export const SECURITY_VALUE = /^(on|off|unknown|not read|out of date|up to date|\d{1,6}|\d{1,2} of \d{1,2})$/;
export const SECURITY_HEADLINES = new Set(["Security monitoring is not connected", "Desktop offline: no current security reading", "Needs attention", "Something needs a look", "Nothing flagged"]);
