/**
 * Cheapest upcoming periods, and recommended windows for flexible jobs (EV charging, AI processing, rendering) with the
 * saving from shifting. Pure. Nothing here controls anything: it names a time and says why, and the owner decides.
 *
 * Only prices the tariff actually knows are used. A half-hourly tariff knows prices only as far as they have been
 * entered or published; beyond that the answer is "unavailable", not a guess. Recommendations are forecasts.
 */
import { figure, round, unavailable, type Figure } from "./types.ts";
import { averageRate, rateAt, type RateSchedule, type Tariff } from "./tariff.ts";
import { HALF_HOUR_MS, HOUR_MS, localHHMM, londonDate } from "./time.ts";

export type Window = { startMs: number; endMs: number; averagePencePerKwh: number };

const ceilSlot = (ms: number) => Math.ceil(ms / HALF_HOUR_MS) * HALF_HOUR_MS;

/** Every window of `durationMs` (whole half hours) starting on a half hour in [from, from + horizon - duration], whose every minute has a known rate. */
export function candidateWindows(schedule: RateSchedule, from: number, horizonMs: number, durationMs: number): Window[] {
  const slots = Math.max(1, Math.ceil(durationMs / HALF_HOUR_MS));
  const len = slots * HALF_HOUR_MS;
  const out: Window[] = [];
  for (let start = ceilSlot(from); start + len <= from + horizonMs; start += HALF_HOUR_MS) {
    const avg = averageRate(schedule, start, start + len);
    if (avg !== null) out.push({ startMs: start, endMs: start + len, averagePencePerKwh: round(avg, 3) });
  }
  return out;
}

/** The `count` cheapest non-overlapping windows, cheapest first. Ties go to the earlier window. */
export function cheapestWindows(schedule: RateSchedule, from: number, horizonMs: number, durationMs: number, count = 3, deadline?: number): Window[] {
  const all = candidateWindows(schedule, from, horizonMs, durationMs).filter((w) => deadline === undefined || w.endMs <= deadline).sort((a, b) => a.averagePencePerKwh - b.averagePencePerKwh || a.startMs - b.startMs);
  const chosen: Window[] = [];
  for (const w of all) {
    if (chosen.length >= count) break;
    if (chosen.every((c) => w.endMs <= c.startMs || w.startMs >= c.endMs)) chosen.push(w);
  }
  return chosen;
}

export type Job = { id: "ev" | "ai" | "render"; name: string; powerKw: number; energyKwh: number; deadlineMs?: number };
export type Recommendation = {
  id: Job["id"]; name: string; label: "forecast";
  window: Window | null;
  startNow: Window | null;
  savingPence: Figure;
  explanation: string; assumptions: string[]; method: string;
} | { id: Job["id"]; name: string; label: "forecast"; unavailable: true; reason: string; assumptions: string[]; method: string };

const label = (ms: number) => `${londonDate(ms)} ${localHHMM(ms)}`;

export function recommend(job: Job, tariff: Tariff | null, now: number, horizonMs = 24 * HOUR_MS): Recommendation {
  const method = "Compared the average import price over every possible start time in the next day with starting at the next half hour.";
  const assumptions = [
    `The job draws a steady ${job.powerKw} kW and needs ${job.energyKwh} kWh, so it runs for ${round(job.energyKwh / job.powerKw, 2)} hours`,
    "It can start at any half hour before the deadline and run without a break",
    "Prices are those in your tariff; a half-hourly tariff is only known as far as its prices go",
    "Mission Control does not start or control anything. This is advice only",
  ];
  const fail = (reason: string): Recommendation => ({ id: job.id, name: job.name, label: "forecast", unavailable: true, reason, assumptions, method });
  if (!(job.powerKw > 0) || !(job.energyKwh > 0) || !Number.isFinite(job.powerKw + job.energyKwh)) return fail("The job needs a power and an energy above zero.");
  if (!tariff) return fail("No tariff has been entered.");
  const duration = Math.ceil(((job.energyKwh / job.powerKw) * HOUR_MS) / HALF_HOUR_MS) * HALF_HOUR_MS;
  const all = candidateWindows(tariff.import, now, horizonMs, duration).filter((w) => job.deadlineMs === undefined || w.endMs <= job.deadlineMs);
  if (all.length === 0) return fail("The tariff does not know the prices for any time in the next day that fits this job" + (job.deadlineMs !== undefined ? " before its deadline." : "."));
  const best = [...all].sort((a, b) => a.averagePencePerKwh - b.averagePencePerKwh || a.startMs - b.startMs)[0]!;
  const startNow = all[0]!;
  const saving = ((startNow.averagePencePerKwh - best.averagePencePerKwh) * job.energyKwh) / 100;
  if (saving <= 0.005) {
    return { id: job.id, name: job.name, label: "forecast", window: null, startNow, savingPence: figure("forecast", 0, "GBP", method, assumptions), explanation: `No saving: starting now is as cheap as any time in the next day at ${startNow.averagePencePerKwh}p per kWh.`, assumptions, method };
  }
  return {
    id: job.id, name: job.name, label: "forecast", window: best, startNow,
    savingPence: figure("forecast", round(saving, 2), "GBP", method, assumptions),
    explanation: `Start at ${label(best.startMs)} (average ${best.averagePencePerKwh}p per kWh) instead of ${label(startNow.startMs)} (${startNow.averagePencePerKwh}p): about £${round(saving, 2).toFixed(2)} less for ${job.energyKwh} kWh.`,
    assumptions, method,
  };
}

/** The cheapest upcoming half-hour slots, for a glance. Unknown prices are skipped. */
export function upcomingCheapest(tariff: Tariff | null, now: number, horizonMs = 24 * HOUR_MS, count = 5): { ok: true; slots: { startMs: number; pencePerKwh: number }[]; label: "forecast" } | { ok: false; reason: string } {
  if (!tariff) return { ok: false, reason: "No tariff has been entered." };
  const slots: { startMs: number; pencePerKwh: number }[] = [];
  for (let t = ceilSlot(now); t < now + horizonMs; t += HALF_HOUR_MS) {
    const r = rateAt(tariff.import, t);
    if (r !== null) slots.push({ startMs: t, pencePerKwh: r });
  }
  if (slots.length === 0) return { ok: false, reason: "The tariff does not know any upcoming prices." };
  return { ok: true, label: "forecast", slots: slots.sort((a, b) => a.pencePerKwh - b.pencePerKwh || a.startMs - b.startMs).slice(0, count) };
}
export { unavailable };
