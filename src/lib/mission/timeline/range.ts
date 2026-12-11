import { addDays, londonParts, londonToUtc } from "../energy/time.ts";

/**
 * "Last night": 18:00 to 08:00 London time. The window ends at the most recent 08:00 London that is not after `now`, and
 * starts at 18:00 London on the previous London date. Wall-clock times are turned into UTC with the time zone database,
 * so the window is 13, 14 or 15 hours long on the nights the clocks change and always correct in UTC.
 * A skipped wall-clock time (there is none at 18:00 or 08:00) would return null; the fallbacks keep the maths total.
 */
export function lastNightRange(now: number): { from: number; to: number } {
  const p = londonParts(now);
  let date = p.date;
  const todayEight = londonToUtc(p.year, p.month, p.day, 8, 0);
  if (todayEight === null || todayEight > now) date = addDays(date, -1);
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const to = londonToUtc(y, m, d, 8, 0)!;
  const prev = addDays(date, -1);
  const [py, pm, pd] = prev.split("-").map(Number) as [number, number, number];
  const from = londonToUtc(py, pm, pd, 18, 0)!;
  return { from, to };
}
