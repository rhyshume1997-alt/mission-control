/**
 * Home battery scenarios and payback. Pure. This is an illustrative what-if built from the owner's own history: it replays
 * past half hours as if a battery of the given size had been there. It is not a quote and not a promise.
 *
 * Rules, per half hour: surplus that would be exported charges the battery first (losing that export revenue); any grid
 * import is covered from the battery when the import rate beats what the stored energy cost; in "solar and cheap grid"
 * mode the battery also charges from the grid in the cheapest quarter of the day's prices when the day's prices differ.
 * Efficiency is applied equally on the way in and out. No degradation, tariff change or standing-charge effect is modelled.
 */
import { figure, round, unavailable, type Figure } from "./types.ts";
import type { Slot } from "./intervals.ts";
import { rateAt, type Tariff } from "./tariff.ts";
import { HALF_HOUR_MS, londonDate } from "./time.ts";

export type AssumedField = "capacityKwh" | "usableFraction" | "roundTripEfficiency" | "maxPowerKw";
/** `assumed` names the fields Mission Control filled in itself (not entered by the owner); each is stated as an assumption in the result. */
export type BatterySpec = { capacityKwh: number; usableFraction: number; roundTripEfficiency: number; maxPowerKw: number; installedCostGbp?: number; assumed?: AssumedField[] };
export const DEFAULT_BATTERY: BatterySpec = { capacityKwh: 5, usableFraction: 0.9, roundTripEfficiency: 0.9, maxPowerKw: 2.5, assumed: ["capacityKwh", "usableFraction", "roundTripEfficiency", "maxPowerKw"] };
const ASSUMED_TEXT = (s: BatterySpec): Record<AssumedField, string> => ({
  capacityKwh: `Battery size of ${s.capacityKwh} kWh is an example chosen by Mission Control, not yours`,
  usableFraction: `${Math.round(s.usableFraction * 100)} percent of the battery is usable: an assumption, not a figure you entered`,
  roundTripEfficiency: `${Math.round(s.roundTripEfficiency * 100)} percent round-trip efficiency: an assumption, not a figure you entered`,
  maxPowerKw: `A power limit of ${s.maxPowerKw} kW is an assumption, not a figure you entered`,
});
export type BatteryMode = "solar_only" | "solar_and_cheap_grid";
export const MIN_HISTORY_DAYS = 7;

export type BatteryResult = {
  mode: BatteryMode; label: "scenario";
  savedOverHistory: Figure; savedPerYear: Figure; paybackYears: Figure;
  daysOfHistory: number; assumptions: string[]; method: string;
};

const p25 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) * 0.25)]!;

export function simulateBattery(spec: BatterySpec, mode: BatteryMode, tariff: Tariff | null, gridImport: Slot[], gridExport: Slot[]): BatteryResult {
  const method = "Replayed your past half hours with a battery of this size: stored surplus solar instead of exporting it, and covered grid import from it when that was worth more than what it cost to store.";
  const bad = (reason: string): BatteryResult => ({ mode, label: "scenario", savedOverHistory: unavailable("scenario", reason, method), savedPerYear: unavailable("scenario", reason, method), paybackYears: unavailable("scenario", reason, method), daysOfHistory: 0, assumptions: [], method });
  if (!tariff) return bad("No tariff has been entered.");
  if (!(spec.capacityKwh > 0 && spec.usableFraction > 0 && spec.usableFraction <= 1 && spec.roundTripEfficiency > 0 && spec.roundTripEfficiency <= 1 && spec.maxPowerKw > 0)) return bad("The battery size, usable fraction, efficiency and power must be above zero (fractions at most 1).");
  const exp = new Map(gridExport.filter((s) => s.complete && s.kwh !== null).map((s) => [s.start, s.kwh as number]));
  const slots = gridImport.filter((s) => s.complete && s.kwh !== null && exp.has(s.start)).sort((a, b) => a.start - b.start);
  const dates = new Set(slots.map((s) => londonDate(s.start)));
  const days = slots.length / 48;
  if (dates.size < MIN_HISTORY_DAYS || days < MIN_HISTORY_DAYS * 0.9) return bad(`Needs at least ${MIN_HISTORY_DAYS} days of complete import and export readings; there are about ${round(days, 1)}.`);
  if (!tariff.export) return bad("No export rate has been entered, so the value of stored solar cannot be worked out.");

  const cap = spec.capacityKwh * spec.usableFraction;
  const eff = Math.sqrt(spec.roundTripEfficiency);
  const maxSlot = spec.maxPowerKw * 0.5;
  const dayRates = new Map<string, number[]>();
  for (const s of slots) { const r = rateAt(tariff.import, s.start); if (r !== null) dayRates.set(londonDate(s.start), [...(dayRates.get(londonDate(s.start)) ?? []), r]); }
  let soc = 0, basis = 0, saved = 0, unpriced = 0, gaps = 0;
  let prev: number | null = null;
  for (const s of slots) {
    // A missing slot means the battery's state is unknown: never carry it across, never assume it sat idle. Start empty again.
    if (prev !== null && s.start !== prev + HALF_HOUR_MS) { soc = 0; basis = 0; gaps += 1; }
    prev = s.start;
    const imp = s.kwh as number, ex = exp.get(s.start)!;
    const impRate = rateAt(tariff.import, s.start), exRate = rateAt(tariff.export, s.start);
    if (impRate === null || exRate === null) { unpriced += 1; soc = 0; basis = 0; gaps += 1; continue; }
    let toCharge = 0;
    if (ex > 0) {
      toCharge = Math.min(ex, maxSlot, (cap - soc) / eff);
      if (toCharge > 0) { soc += toCharge * eff; basis += toCharge * eff * exRate; saved -= toCharge * exRate; }
    }
    if (mode === "solar_and_cheap_grid") {
      const rates = dayRates.get(londonDate(s.start)) ?? [];
      if (rates.length > 4 && Math.max(...rates) - Math.min(...rates) >= 1 && impRate <= p25(rates) && impRate < rates.reduce((a, b) => a + b, 0) / rates.length) {
        const g = Math.min(maxSlot - toCharge, (cap - soc) / eff);
        if (g > 0) { soc += g * eff; basis += g * eff * impRate; saved -= g * impRate; }
      }
    }
    if (imp > 0 && soc > 1e-9) {
      const perStored = basis / soc;
      if (impRate * eff >= perStored) {
        const delivered = Math.min(imp, maxSlot, soc * eff);
        const stored = delivered / eff;
        saved += delivered * impRate;
        basis -= perStored * stored;
        soc -= stored;
      }
    }
  }
  const years = (days / 365);
  const perYear = saved / 100 / years;
  const assumptions = [
    ...(spec.assumed ?? []).map((k) => `Assumed: ${ASSUMED_TEXT(spec)[k]}`),
    `Replayed ${round(days, 1)} days of the supplied history${unpriced ? ` (${unpriced} half hours without a known price skipped)` : ""}; a different season would give a different answer`,
    `Battery: ${spec.capacityKwh} kWh, ${Math.round(spec.usableFraction * 100)} percent usable, ${Math.round(spec.roundTripEfficiency * 100)} percent round trip, ${spec.maxPowerKw} kW`,
    mode === "solar_only" ? "Charges only from surplus solar that would have been exported" : "Also charges from the grid in the cheapest quarter of the day's prices when prices differ",
    ...(gaps ? [`${gaps} gap${gaps === 1 ? "" : "s"} in the readings (missing or unpriced half hours): the battery is taken as empty after each one, not carried across or assumed idle`] : []),
    "No battery ageing, no change in your tariff or usage, and no effect on the standing charge",
    ...(days < 60 ? ["Less than two months of history: treat the yearly figure as rough"] : []),
    "Illustrative scenario for a battery that is not installed. It is not a quote or a promise",
  ];
  const savedFig = figure("scenario", round(saved / 100, 2), "GBP", method, assumptions);
  const yearFig = figure("scenario", round(perYear, 2), "GBP", `${method} Scaled from the history to a year.`, assumptions);
  const payback: Figure = spec.installedCostGbp === undefined ? unavailable("scenario", "No installed cost has been entered, so payback cannot be worked out.", "Installed cost divided by the yearly saving.", assumptions)
    : !(perYear > 0) ? unavailable("scenario", "On this history the battery would not save money, so it would not pay back.", "Installed cost divided by the yearly saving.", assumptions)
    : figure("scenario", round(spec.installedCostGbp / perYear, 1), "years", "Installed cost divided by the yearly saving.", [...assumptions, `Installed cost £${spec.installedCostGbp} as entered by you`]);
  return { mode, label: "scenario", savedOverHistory: savedFig, savedPerYear: yearFig, paybackYears: payback, daysOfHistory: round(days, 1), assumptions, method };
}
export { HALF_HOUR_MS };
