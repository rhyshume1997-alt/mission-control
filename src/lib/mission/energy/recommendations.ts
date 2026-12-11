/**
 * Plain-text recommendations for Ozo, the briefing and a notification, and a ntfy-ready message builder. Pure.
 *
 * Recommendations are forecasts from the owner's tariff file and nothing else. They name a time; they never start, stop,
 * schedule or change anything (no battery, EV charger, Home Assistant or tariff action exists anywhere in this module).
 * A flat tariff has no cheaper time, and a tariff that does not know the prices says so instead of guessing.
 */
import type { Tariff } from "./tariff.ts";
import { cheapestForEnergy, cheapestForHours, dayWord, windowText } from "./analysis.ts";
import { localHHMM, londonParts } from "./time.ts";
import { HOUR_MS } from "./time.ts";

export type JobSpec = { id: "ev" | "ai" | "render"; name: string; powerKw: number; energyKwh: number };
/** Example sizes only. The owner's real charger and jobs may differ, and the text says so. */
export const DEFAULT_JOBS: JobSpec[] = [
  { id: "ev", name: "EV charge", powerKw: 7, energyKwh: 20 },
  { id: "ai", name: "AI batch", powerKw: 0.5, energyKwh: 2 },
  { id: "render", name: "Render", powerKw: 0.6, energyKwh: 1.8 },
];

export type RecLine = {
  id: string;
  label: "forecast";
  /** The sentence, without any price. */
  text: string;
  /** An extra sentence with a price, shown only where prices are allowed. */
  priceText: string | null;
  startMs: number | null;
  endMs: number | null;
  assumptions: string[];
};
export type RecSet = { label: "forecast"; source: string; lines: RecLine[]; unavailable: { name: string; reason: string }[]; notice: string };

const SOURCE = "from your tariff file";
const num = (n: number) => (Math.round(n * 10) / 10).toString();

export function buildRecommendations(tariff: Tariff | null, now: number, jobs: JobSpec[] = DEFAULT_JOBS, headlineHours = 3): RecSet {
  const lines: RecLine[] = [];
  const unavailable: RecSet["unavailable"] = [];
  const notice = "Forecasts from your own tariff, as advice only. Nothing is started, scheduled or changed for you.";
  if (!tariff) return { label: "forecast", source: SOURCE, lines, unavailable: [{ name: "Recommendations", reason: "No tariff has been entered, so there are no prices to compare." }], notice };

  const knownUntil = (r: { pricesKnownUntil: number | null }) => (r.pricesKnownUntil !== null && r.pricesKnownUntil < now + 24 * HOUR_MS ? ` Your file only has prices until ${localHHMM(r.pricesKnownUntil)}.` : "");
  const head = cheapestForHours(tariff, now, headlineHours, { count: 1 });
  if (!head.ok) unavailable.push({ name: `Cheapest ${headlineHours} hours`, reason: head.reason });
  else if (head.allSame) lines.push({ id: "cheapest", label: "forecast", text: `Every ${headlineHours} hour stretch costs the same on your tariff, so no time is cheaper (${SOURCE}).`, priceText: null, startMs: null, endMs: null, assumptions: head.assumptions });
  else {
    const w = head.windows[0]!;
    lines.push({ id: "cheapest", label: "forecast", text: `Cheapest ${headlineHours} hours ${dayWord(w.startMs, now)}: ${windowText(w)} (${SOURCE}).${knownUntil(head)}`, priceText: `Average ${num(w.averagePencePerKwh)}p per kWh over that stretch.`, startMs: w.startMs, endMs: w.endMs, assumptions: head.assumptions });
  }
  for (const j of jobs) {
    const r = cheapestForEnergy(tariff, now, j.energyKwh, j.powerKw, { count: 1 });
    const name = `${j.name} (${num(j.energyKwh)} kWh at ${num(j.powerKw)} kW, about ${num(j.energyKwh / j.powerKw)} hours)`;
    if (!r.ok) { unavailable.push({ name: j.name, reason: r.reason }); continue; }
    if (r.allSame) { lines.push({ id: j.id, label: "forecast", text: `${name}: any time costs the same on your tariff (${SOURCE}).`, priceText: null, startMs: null, endMs: null, assumptions: r.assumptions }); continue; }
    const w = r.windows[0]!;
    lines.push({ id: j.id, label: "forecast", text: `${name}: cheapest ${dayWord(w.startMs, now)} ${windowText(w)} (${SOURCE}).${knownUntil(r)}`, priceText: `About £${((r.costPence?.[0] ?? 0) / 100).toFixed(2)} at ${num(w.averagePencePerKwh)}p per kWh.`, startMs: w.startMs, endMs: w.endMs, assumptions: r.assumptions });
  }
  return { label: "forecast", source: SOURCE, lines, unavailable, notice };
}

export type NtfyPrefs = { enabled: boolean; includePrices: boolean; quietFrom: string | null; quietTo: string | null };
export type NtfyMessage = { title: string; message: string; priority: 2 | 3; tags: string[] };

const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
/** True when the London wall-clock time is inside quiet hours (which may cross midnight). */
export function inQuietHours(now: number, from: string | null, to: string | null): boolean {
  if (!from || !to) return false;
  const p = londonParts(now);
  const m = p.hour * 60 + p.minute;
  const a = mins(from), b = mins(to);
  if (a === b) return false;
  return a < b ? m >= a && m < b : m >= a || m < b;
}

/**
 * Builds the text of a notification and returns it. It never sends: delivery would need a channel the owner has set up, and
 * none exists yet. It respects the owner's own switches: off by default, no prices unless asked, nothing in quiet hours.
 * The message carries no names, addresses or readings, only the recommendation sentences.
 */
export function buildNtfyMessage(set: RecSet, prefs: NtfyPrefs, now: number): { ok: true; message: NtfyMessage } | { ok: false; reason: string } {
  if (!prefs.enabled) return { ok: false, reason: "Notifications for energy are switched off in your energy file." };
  if (inQuietHours(now, prefs.quietFrom, prefs.quietTo)) return { ok: false, reason: "It is inside your quiet hours, so nothing is built to send." };
  const useful = set.lines.filter((l) => l.startMs !== null);
  if (useful.length === 0) return { ok: false, reason: "There is no cheaper time to tell you about." };
  const body = useful.slice(0, 3).map((l) => `${l.text}${prefs.includePrices && l.priceText ? ` ${l.priceText}` : ""}`).join("\n");
  return { ok: true, message: { title: "Cheaper electricity times", message: `${body}\nForecast from your tariff file. Advice only.`, priority: 2, tags: ["zap"] } };
}
