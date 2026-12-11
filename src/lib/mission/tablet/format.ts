import { describeAge } from "../telemetry/reading.ts";
import type { ReadingView } from "./feed.ts";

/**
 * How a reading is written on the tablet. A reading that is not live never shows a number: it shows a dash and says
 * why (stale, unavailable, unsupported). Pure.
 */
export type Tone = "ok" | "warn" | "bad" | "muted";
export type Shown = { text: string; unit: string; note: string | null; tone: Tone; current: boolean };

const GB = 1e9;
export function formatValue(value: number, unit: ReadingView["unit"]): { text: string; unit: string } {
  switch (unit) {
    case "%": return { text: String(Math.round(value)), unit: "%" };
    case "°C": return { text: String(Math.round(value)), unit: "°C" };
    case "W": return { text: String(Math.round(value)), unit: "W" };
    case "MHz": return value >= 1000 ? { text: (value / 1000).toFixed(2), unit: "GHz" } : { text: String(Math.round(value)), unit: "MHz" };
    case "B": return { text: (value / GB).toFixed(value >= 100 * GB ? 0 : 1), unit: "GB" };
    case "B/s": return { text: ((value * 8) / 1e6).toFixed(value * 8 >= 100e6 ? 0 : 1), unit: "Mbit/s" };
    case "RPM": return { text: String(Math.round(value)), unit: "RPM" };
    case "s": return { text: duration(value), unit: "" };
    case "flag": return { text: value ? "Running" : "Not running", unit: "" };
    case "count": return { text: String(Math.round(value)), unit: "" };
  }
}

export function duration(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3_600);
  const m = Math.floor((seconds % 3_600) / 60);
  return d > 0 ? `${d} d ${h} h` : h > 0 ? `${h} h ${m} min` : `${m} min`;
}

export function show(r: ReadingView | undefined): Shown {
  if (!r) return { text: "—", unit: "", note: "Not reported", tone: "muted", current: false };
  if (r.availability === "live" && r.value !== null) {
    const f = formatValue(r.value, r.unit);
    const tone: Tone = r.level === "critical" ? "bad" : r.level === "warn" ? "warn" : r.level === "ok" ? "ok" : "muted";
    return { ...f, note: r.level === "critical" || r.level === "warn" ? r.levelReason : null, tone, current: true };
  }
  const note =
    r.availability === "stale" ? `Stale${r.ageMs !== null ? `, ${describeAge(r.ageMs)} old` : ""}`
    : r.availability === "unsupported" ? "Not supported"
    : "Unavailable";
  return { text: "—", unit: "", note, tone: "muted", current: false };
}
