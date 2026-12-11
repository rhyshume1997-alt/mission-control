/**
 * An estimated monthly bill. Pure. It projects the month from the complete days so far: the standing charge for every day
 * of the month, plus the average daily import cost less the average daily export revenue, times the days in the month.
 * It is an estimate and says what it assumed; with fewer than three complete days it is unavailable.
 */
import { figure, round, unavailable, type Figure } from "./types.ts";
import { monthBounds } from "./time.ts";
import type { Tariff } from "./tariff.ts";

/** One complete day. exportPence is null when export revenue cannot be stated for it (no export tariff, no export readings, or an unknown rate). */
export type DayCost = { date: string; importPence: number; exportPence: number | null };
export const MIN_DAYS = 3;

export function estimateMonthlyBill(tariff: Tariff | null, days: DayCost[], nowMs: number): { bill: Figure; soFar: Figure } {
  const method = "Standing charge for every day of the month, plus the average daily energy cost so far times the days in the month, less average daily export revenue.";
  if (!tariff) return { bill: unavailable("estimate", "No tariff has been entered.", method), soFar: unavailable("estimate", "No tariff has been entered.", method) };
  const ok = days.filter((d) => Number.isFinite(d.importPence) && (d.exportPence === null || Number.isFinite(d.exportPence)));
  if (ok.length < MIN_DAYS) return { bill: unavailable("estimate", `Needs at least ${MIN_DAYS} complete days of readings this month; there ${ok.length === 1 ? "is" : "are"} ${ok.length}.`, method), soFar: unavailable("estimate", "There are not enough complete days.", method) };
  const month = monthBounds(nowMs);
  const n = ok.length;
  const avgImport = ok.reduce((a, d) => a + d.importPence, 0) / n;
  const useExport = ok.every((d) => d.exportPence !== null);
  const avgExport = useExport ? ok.reduce((a, d) => a + (d.exportPence as number), 0) / n : 0;
  const projected = (tariff.standingChargePencePerDay * month.days + (avgImport - avgExport) * month.days) / 100;
  const assumptions = [`Based on ${n} complete day${n === 1 ? "" : "s"} so far this month`, "Assumes the rest of the month looks like the average of those days (weekends, weather and holidays will move it)", `Standing charge of ${tariff.standingChargePencePerDay}p a day for all ${month.days} days`, ...(useExport ? [] : ["Export revenue is not included because it cannot be stated for these days"]), "Uses your tariff as entered; excludes anything not on it, such as one-off charges or credits"];
  const soFar = (ok.reduce((a, d) => a + d.importPence - (useExport ? (d.exportPence as number) : 0), 0) + tariff.standingChargePencePerDay * n) / 100;
  return {
    bill: figure("estimate", round(projected, 2), "GBP", useExport ? method : "Standing charge for every day of the month, plus the average daily import cost so far times the days in the month. Export revenue is NOT deducted because it could not be calculated.", assumptions),
    soFar: figure("estimate", round(soFar, 2), "GBP",
      useExport ? "Standing charge plus import cost, less export revenue, for the complete days so far." : "Standing charge plus import cost for the complete days so far. Export revenue is NOT deducted because it could not be calculated, so this is not a net figure.",
      [assumptions[0]!, `Standing charge of ${tariff.standingChargePencePerDay}p a day for ${n} day${n === 1 ? "" : "s"}`, ...(useExport ? [] : ["Export revenue is not included because it cannot be stated for these days"])]),
  };
}
