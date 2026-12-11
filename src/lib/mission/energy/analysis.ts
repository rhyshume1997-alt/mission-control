/**
 * Extra analysis built on the tariff: the cheapest upcoming stretch for a job of N hours, and the running cost of a
 * computer (measured at the wall when a meter is mapped, otherwise an estimate from the owner's stated assumptions). Pure.
 *
 * Measured wall power is never mixed with CPU or GPU component power: CPU and GPU reports are not used here at all.
 */
import { figure, round, unavailable, type Figure } from "./types.ts";
import { averageRate, costOf, type Tariff } from "./tariff.ts";
import { cheapestWindows, candidateWindows, type Window } from "./windows.ts";
import type { DeviceAssumption } from "./config-file.ts";
import { HALF_HOUR_MS, HOUR_MS, localHHMM, londonDate, londonParts } from "./time.ts";

/** Names a time in plain words relative to now ("tonight", "today", "tomorrow", or the date). */
export function dayWord(startMs: number, now: number): string {
  const p = londonParts(startMs);
  const today = londonDate(now);
  const date = londonDate(startMs);
  const tomorrow = londonDate(now + 24 * HOUR_MS);
  const evening = p.hour >= 18 || p.hour < 6;
  if (evening && (date === today && p.hour >= 18)) return "tonight";
  if (evening && date === tomorrow && p.hour < 6) return "tonight";
  if (evening && date === today && p.hour < 6) return "tonight";
  if (date === today) return "today";
  if (date === tomorrow) return "tomorrow";
  return `on ${date}`;
}
export const windowText = (w: Window): string => `${localHHMM(w.startMs)} to ${localHHMM(w.endMs)}`;

export type CheapestResult =
  | { ok: true; label: "forecast"; hours: number; windows: Window[]; pricesKnownUntil: number | null; allSame: boolean; method: string; assumptions: string[] }
  | { ok: false; label: "forecast"; reason: string; method: string; assumptions: string[] };

/** The `count` cheapest non-overlapping windows of `hours` hours in the next `horizonHours`, using only prices the tariff knows. */
export function cheapestForHours(tariff: Tariff | null, now: number, hours: number, opts: { horizonHours?: number; count?: number; deadlineMs?: number } = {}): CheapestResult {
  const method = "Compared the average import price over every start time on the half hour in the horizon and picked the lowest non-overlapping windows.";
  const assumptions = ["Only prices in your tariff file are used; a time with no known price is never guessed", "Prices are as typed in by you, including VAT if you entered them that way", "This is advice only: Mission Control never starts or schedules anything"];
  const fail = (reason: string): CheapestResult => ({ ok: false, label: "forecast", reason, method, assumptions });
  if (!tariff) return fail("No tariff has been entered.");
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24) return fail("The duration must be more than 0 and at most 24 hours.");
  const horizon = (opts.horizonHours ?? 24) * HOUR_MS;
  const duration = Math.ceil((hours * HOUR_MS) / HALF_HOUR_MS) * HALF_HOUR_MS;
  const deadlineMs = opts.deadlineMs;
  const all = candidateWindows(tariff.import, now, horizon, duration).filter((w) => deadlineMs === undefined || w.endMs <= deadlineMs);
  if (all.length === 0) return fail(`The tariff does not know the prices for any ${hours} hour stretch in the next ${opts.horizonHours ?? 24} hours.`);
  const windows = cheapestWindows(tariff.import, now, horizon, duration, opts.count ?? 3, deadlineMs);
  const allSame = all.every((w) => Math.abs(w.averagePencePerKwh - all[0]!.averagePencePerKwh) < 0.0005);
  const pricesKnownUntil = tariff.import.kind === "halfHourly" ? Math.max(...tariff.import.slots.map((s) => s.endMs)) : null;
  return { ok: true, label: "forecast", hours, windows, pricesKnownUntil, allSame, method, assumptions };
}

export type DeviceCost = {
  basis: "measured" | "estimate" | "unavailable";
  kwh: Figure;
  cost: Figure;
  /** Plain words saying where the figure came from. */
  note: string;
};

/** Watts averaged over a day from the owner's idle, loaded and loaded-hours figures. */
export function averageWatts(spec: DeviceAssumption): number {
  const loadedH = Math.min(24, Math.max(0, spec.loadedHoursPerDay ?? 0));
  const loaded = spec.loadedWatts ?? spec.idleWatts;
  return (spec.idleWatts * (24 - loadedH) + loaded * loadedH) / 24;
}

/**
 * Running cost of a computer over [from, to). With a wall meter mapped (`measuredKwh` and `measuredCost` available) those
 * measured energy figures are used and the cost is the usual tariff estimate. Without one, an estimate is made from the
 * owner's own idle and loaded watts. If neither exists the answer is unavailable, never a number from CPU or GPU power.
 */
export function deviceRunningCost(name: string, from: number, to: number, tariff: Tariff | null, measured: { kwh: Figure; cost: Figure } | null, spec: DeviceAssumption | undefined): DeviceCost {
  if (measured && measured.kwh.available) {
    return { basis: "measured", kwh: measured.kwh, cost: measured.cost, note: `Energy is measured by the wall meter mapped to the ${name}. The cost is that energy at your tariff.` };
  }
  const method = `Your stated average power for the ${name} times the real hours in the period, priced at your tariff.`;
  if (!spec) {
    const why = `No wall meter is mapped to the ${name} and no assumption has been entered. CPU and GPU power is not a substitute.`;
    return { basis: "unavailable", kwh: unavailable("estimate", why, method), cost: unavailable("estimate", why, method), note: why };
  }
  const hours = (to - from) / HOUR_MS;
  if (!(hours > 0)) return { basis: "unavailable", kwh: unavailable("estimate", "The period is empty.", method), cost: unavailable("estimate", "The period is empty.", method), note: "The period is empty." };
  const watts = averageWatts(spec);
  const kwh = (watts / 1000) * hours;
  const assumptions = [
    `Assumes the ${name} averages ${round(watts, 1)} W at the wall (${spec.idleWatts} W idle${spec.loadedWatts !== undefined ? `, ${spec.loadedWatts} W loaded for ${spec.loadedHoursPerDay ?? 0} hours a day` : ""})`,
    "These are your own figures, not a measurement",
    "Energy is spread evenly over the period",
    `${round(hours, 2)} real hours in the period`,
  ];
  const kwhFig = figure("estimate", round(kwh, 3), "kWh", method, assumptions);
  const c = tariff ? costOf(tariff.import, from, to, kwh) : null;
  const costFig: Figure = !tariff ? unavailable("estimate", "No tariff has been entered.", method, assumptions)
    : c === null ? unavailable("estimate", "The tariff does not know every price in this period.", method, assumptions)
    : figure("estimate", round(c / 100, 2), "GBP", method, assumptions);
  return { basis: "estimate", kwh: kwhFig, cost: costFig, note: `Estimated from your own power assumptions for the ${name}, because no wall meter is mapped.` };
}

/** Average import rate over a window, exposed for text builders. */
export const averageImportRate = (t: Tariff, w: Window): number | null => averageRate(t.import, w.startMs, w.endMs);

/**
 * The cheapest contiguous block to deliver `energyKwh` at `powerKw`. The block length comes from the energy and the rate
 * (energy divided by power, rounded up to whole half hours), so a longer job is judged on its whole length and not on its
 * single cheapest half hour. The cost shown is the energy at the average price of that block.
 */
export function cheapestForEnergy(tariff: Tariff | null, now: number, energyKwh: number, powerKw: number, opts: { horizonHours?: number; count?: number; deadlineMs?: number } = {}): CheapestResult & { costPence?: number[] } {
  if (!(energyKwh > 0) || !(powerKw > 0) || !Number.isFinite(energyKwh + powerKw)) return { ok: false, label: "forecast", reason: "The energy and the charge rate must both be above zero.", method: "", assumptions: [] };
  const r = cheapestForHours(tariff, now, energyKwh / powerKw, opts);
  if (!r.ok) return r;
  return { ...r, assumptions: [`The job draws a steady ${powerKw} kW to deliver ${energyKwh} kWh, so it runs for ${round(energyKwh / powerKw, 2)} hours without a break`, ...r.assumptions], costPence: r.windows.map((w) => round(w.averagePencePerKwh * energyKwh, 1)) };
}
