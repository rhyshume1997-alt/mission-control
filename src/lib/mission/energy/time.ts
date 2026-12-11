/**
 * Europe/London time, with British Summer Time handled by the platform's time zone database (no offsets are hard-coded).
 * Pure. All instants are UTC milliseconds; "local" means the wall clock in London.
 *
 * On the day the clocks go forward there are 23 hours (the 01:00 to 02:00 hour does not exist); on the day they go back
 * there are 25 (01:00 to 02:00 happens twice). Half-hour slots follow real elapsed time, so a day has 46, 48 or 50 slots.
 */
export const ZONE = "Europe/London";
export const HALF_HOUR_MS = 30 * 60_000;
export const HOUR_MS = 3_600_000;

const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
export type LondonParts = { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number; date: string };
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function londonParts(ms: number): LondonParts {
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date(ms))) p[part.type] = part.value;
  const year = Number(p.year), month = Number(p.month), day = Number(p.day);
  return { year, month, day, hour: Number(p.hour), minute: Number(p.minute), second: Number(p.second), weekday: WEEKDAYS.indexOf(p.weekday!), date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}` };
}

/** Minutes London is ahead of UTC at this instant: 0 in winter (GMT), 60 in summer (BST). */
export function londonOffsetMinutes(ms: number): number {
  const p = londonParts(ms);
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000) / 60_000);
}

/**
 * The UTC instant of a London wall-clock time. A time that does not exist (inside the hour skipped when the clocks go
 * forward) returns null. A time that happens twice (when they go back) returns the first occurrence, unless `later`.
 */
export function londonToUtc(year: number, month: number, day: number, hour: number, minute = 0, later = false): number | null {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const candidates = [wall - 120 * 60_000, wall - 60 * 60_000, wall].filter((t) => {
    const p = londonParts(t);
    return p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute;
  });
  if (candidates.length === 0) return null;
  return later ? candidates[candidates.length - 1]! : candidates[0]!;
}

export type DayInfo = { date: string; startMs: number; endMs: number; hours: 23 | 24 | 25; slots: number };

/** The London calendar day `date` ("YYYY-MM-DD"): real start, real end and how many hours it holds. */
export function dayInfo(date: string): DayInfo {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new RangeError("date must be YYYY-MM-DD");
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const start = londonToUtc(y, mo, d, 0, 0);
  if (start === null || londonParts(start).date !== date) throw new RangeError("not a calendar date");
  const next = new Date(Date.UTC(y, mo - 1, d + 1));
  const end = londonToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0)!;
  const hours = Math.round((end - start) / HOUR_MS) as 23 | 24 | 25;
  return { date, startMs: start, endMs: end, hours, slots: hours * 2 };
}

/** The London date a UTC instant falls on. */
export const londonDate = (ms: number): string => londonParts(ms).date;

/** Every half-hour slot start in a London day, in real elapsed time (46, 48 or 50 of them). */
export function daySlots(date: string): number[] {
  const { startMs, endMs } = dayInfo(date);
  const out: number[] = [];
  for (let t = startMs; t < endMs; t += HALF_HOUR_MS) out.push(t);
  return out;
}

/** The following London date. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** The first London instant of the month containing `ms`, and of the next month. */
export function monthBounds(ms: number): { startMs: number; endMs: number; days: number; date: string } {
  const p = londonParts(ms);
  const first = dayInfo(`${p.year}-${String(p.month).padStart(2, "0")}-01`);
  const ny = p.month === 12 ? p.year + 1 : p.year;
  const nm = p.month === 12 ? 1 : p.month + 1;
  const next = dayInfo(`${ny}-${String(nm).padStart(2, "0")}-01`);
  return { startMs: first.startMs, endMs: next.startMs, days: new Date(Date.UTC(p.year, p.month, 0)).getUTCDate(), date: first.date };
}

/** The local wall-clock label ("14:30") of a slot start. */
export function localHHMM(ms: number): string {
  const p = londonParts(ms);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** "GMT" or "BST" for an instant in London. */
export function londonZoneName(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, timeZoneName: "short" }).formatToParts(ms).find((x) => x.type === "timeZoneName")?.value ?? "";
}

/** True when [startMs, endMs] touches the repeated hour on the October change day, where one wall-clock hour happens twice. */
export function touchesRepeatedHour(startMs: number, endMs: number): boolean {
  for (const date of new Set([londonDate(startMs), londonDate(Math.max(startMs, endMs - 1))])) {
    const d = dayInfo(date);
    if (d.hours !== 25) continue;
    const p = date.split("-").map(Number) as [number, number, number];
    const first = londonToUtc(p[0], p[1], p[2], 1, 0);
    if (first !== null && startMs <= first + 2 * HOUR_MS && endMs >= first) return true;
  }
  return false;
}
