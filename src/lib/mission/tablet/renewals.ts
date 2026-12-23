/**
 * "Coming up" on the Glance screen: renewal dates the owner types in on the tablet itself. They live in this browser's
 * storage only. They are never sent to Mission Control, so the tablet feed still carries no free text. Pure.
 */
export const RENEWALS_KEY = "mc-glance-renewals-v1";
export const REPEATS = ["none", "monthly", "yearly"] as const;
export type Repeat = (typeof REPEATS)[number];
export const REPEAT_LABELS: Record<Repeat, string> = { none: "Once", monthly: "Every month", yearly: "Every year" };
/** `date` is a plain calendar day, YYYY-MM-DD: for a repeating item, any one of its dates. */
export type Renewal = { id: string; name: string; date: string; repeat: Repeat };
export type Upcoming = Renewal & { next: string; days: number };

const MAX_ITEMS = 40;
const MAX_NAME = 60;
const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Year, month and day of a real calendar date, or null. */
function parts(date: unknown): [number, number, number] | null {
  const m = typeof date === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysIn(y, mo) ? [y, mo, d] : null;
}

/** The day it is where the tablet is. */
export const localDay = (now: Date): string => iso(now.getFullYear(), now.getMonth() + 1, now.getDate());
/** Whole days between two calendar days. Worked out in UTC, so a clock change never adds or loses a day. */
export function daysBetween(from: string, to: string): number {
  const [a, b] = [parts(from)!, parts(to)!];
  return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / DAY);
}

/** The next date on or after today. A one-off keeps its own date, even once it has passed. The 31st falls on a short month's last day. */
export function nextDate(r: Pick<Renewal, "date" | "repeat">, today: string): string {
  const [, m, d] = parts(r.date)!;
  if (r.repeat === "none" || r.date >= today) return r.date;
  const [ty, tm] = parts(today)!;
  if (r.repeat === "yearly") {
    const on = (year: number) => iso(year, m, Math.min(d, daysIn(year, m)));
    return on(ty) >= today ? on(ty) : on(ty + 1);
  }
  const on = (year: number, month: number) => iso(year, month, Math.min(d, daysIn(year, month)));
  if (on(ty, tm) >= today) return on(ty, tm);
  return tm === 12 ? on(ty + 1, 1) : on(ty, tm + 1);
}

/** Soonest first; a one-off that has passed comes before everything, until it is removed. */
export function upcoming(items: Renewal[], today: string): Upcoming[] {
  return items.map((r) => { const next = nextDate(r, today); return { ...r, next, days: daysBetween(today, next) }; })
    .sort((a, b) => a.days - b.days || a.name.localeCompare(b.name));
}

export function whenText(days: number): string {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  return days < 0 ? `${-days} days ago` : `${days} days`;
}
export const whenTone = (days: number): "bad" | "warn" | "muted" => (days <= 0 ? "bad" : days <= 7 ? "warn" : "muted");

export function makeRenewal(name: string, date: string, repeat: Repeat, id: string): Renewal | null {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  return clean && id && parts(date) && REPEATS.includes(repeat) ? { id, name: clean, date, repeat } : null;
}

/** Reads what this tablet saved. Anything malformed is left out, one entry at a time. */
export function parseRenewals(text: string | null): Renewal[] {
  let raw: unknown;
  try { raw = JSON.parse(text ?? "[]"); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((r): Renewal[] => {
    if (!r || typeof r !== "object" || typeof r.name !== "string" || typeof r.id !== "string" || seen.has(r.id)) return [];
    const ok = makeRenewal(r.name, r.date, r.repeat, r.id);
    if (ok) seen.add(ok.id);
    return ok ? [ok] : [];
  }).slice(0, MAX_ITEMS);
}
