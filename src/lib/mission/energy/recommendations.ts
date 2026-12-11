/**
 * Plain-text recommendations for Ozo, the briefing and a notification, and a ntfy-ready message builder. Pure.
 *
 * Recommendations are forecasts from the owner's tariff file and nothing else. They name a time; they never start, stop,
 * schedule or change anything (no battery, EV charger, Home Assistant or tariff action exists anywhere in this module).
 * A flat tariff has no cheaper time, and a tariff that does not know the prices says so instead of guessing.
 */
import type { Tariff } from "./tariff.ts";
import { cheapestForEnergy, cheapestForHours, coverageText, dayWord, windowText, type Coverage } from "./analysis.ts";
import { londonParts } from "./time.ts";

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

const num = (n: number) => (Math.round(n * 10) / 10).toString();

/** Says how far prices are known when the tariff has gaps in its coverage. */
const knownText = (c: Coverage) => (c.full ? "" : ` ${coverageText(c)}`);

export function buildRecommendations(tariff: Tariff | null, now: number, jobs: JobSpec[] = DEFAULT_JOBS, headlineHours = 3, source = "from your tariff file"): RecSet {
  const lines: RecLine[] = [];
  const unavailable: RecSet["unavailable"] = [];
  const notice = "Forecasts from your own tariff, as advice only. Nothing is started, scheduled or changed for you.";
  if (!tariff) return { label: "forecast", source, lines, unavailable: [{ name: "Recommendations", reason: "No tariff has been entered, so there are no prices to compare." }], notice };

  // One shape for the three outcomes that must never be confused: a real saving, a truly flat tariff, and too little price coverage to say.
  const decide = (id: string, subject: string, r: { windows: { startMs: number; endMs: number }[]; allSame: boolean; equalPriced: boolean; limited: boolean; candidates: number; coverage: Coverage; assumptions: string[] }, price: (i: number) => string | null) => {
    if (r.allSame) { lines.push({ id, label: "forecast", text: `${subject}: every stretch costs the same on your tariff, so no time is cheaper (${source}).`, priceText: null, startMs: null, endMs: null, assumptions: r.assumptions }); return; }
    if (r.equalPriced) { lines.push({ id, label: "forecast", text: `${subject}: every stretch that could be priced costs the same, but that is not every stretch.${knownText(r.coverage)} A cheaper time may exist that your file cannot show (${source}).`, priceText: null, startMs: null, endMs: null, assumptions: r.assumptions }); return; }
    if (r.candidates === 1) { lines.push({ id, label: "forecast", text: `${subject}: only one stretch could be priced, so there is nothing to compare (${source}).${knownText(r.coverage)}`, priceText: null, startMs: null, endMs: null, assumptions: r.assumptions }); return; }
    const w = r.windows[0]!;
    lines.push({ id, label: "forecast", text: `${subject}: cheapest ${dayWord(w.startMs, now)} ${windowText(w)} (${source}).${r.limited ? knownText(r.coverage) : ""}`, priceText: price(0), startMs: w.startMs, endMs: w.endMs, assumptions: r.assumptions });
  };

  const head = cheapestForHours(tariff, now, headlineHours, { count: 1 });
  if (!head.ok) unavailable.push({ name: `Cheapest ${headlineHours} hours`, reason: head.reason });
  else {
    if (!head.allSame && !head.equalPriced && head.candidates > 1) {
      const w = head.windows[0]!;
      lines.push({ id: "cheapest", label: "forecast", text: `Cheapest ${headlineHours} hours ${dayWord(w.startMs, now)}: ${windowText(w)} (${source}).${head.limited ? knownText(head.coverage) : ""}`, priceText: `Average ${num(w.averagePencePerKwh)}p per kWh over that stretch.`, startMs: w.startMs, endMs: w.endMs, assumptions: head.assumptions });
    } else decide("cheapest", `${headlineHours} hour stretch`, head, () => null);
  }
  for (const j of jobs) {
    const r = cheapestForEnergy(tariff, now, j.energyKwh, j.powerKw, { count: 1 });
    const name = `${j.name} (${num(j.energyKwh)} kWh at ${num(j.powerKw)} kW, about ${num(j.energyKwh / j.powerKw)} hours)`;
    if (!r.ok) { unavailable.push({ name: j.name, reason: r.reason }); continue; }
    decide(j.id, name, r, () => `About £${(r.windows[0]!.costPence / 100).toFixed(2)} at an average of ${num(r.windows[0]!.averagePencePerKwh)}p per kWh.`);
  }
  return { label: "forecast", source, lines, unavailable, notice };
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
