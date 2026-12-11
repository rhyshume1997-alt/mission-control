/**
 * The tariff model: unit rates (flat, time-of-use, half-hourly "agile" style), a standing charge and an export rate. All
 * rates are typed in by the owner or come from a supplier fixture; nothing is fetched and no price is invented. A rate that
 * is not known for a moment in time is null, and anything that needs it is unavailable.
 *
 * Rates are in pence per kWh including VAT, as on the owner's bill. Time-of-use bands are London wall-clock times, so on a
 * clock-change day a band still means the same wall-clock hours (and the repeated hour in October gets the same rate both times).
 */
import { z } from "zod";
import { HALF_HOUR_MS, londonParts } from "./time.ts";

const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/);
const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));

const flat = z.strictObject({ kind: z.literal("flat"), pencePerKwh: z.number().finite().min(-100).max(500) });
const band = z.strictObject({ from: hhmm, to: hhmm, pencePerKwh: z.number().finite().min(-100).max(500) });
const timeOfUse = z.strictObject({ kind: z.literal("timeOfUse"), bands: z.array(band).min(1).max(12) });
const slot = z.strictObject({ startMs: z.number().int().nonnegative(), endMs: z.number().int().nonnegative(), pencePerKwh: z.number().finite().min(-100).max(500) });
const halfHourly = z.strictObject({ kind: z.literal("halfHourly"), slots: z.array(slot).min(1).max(5000) });
const schedule = z.discriminatedUnion("kind", [flat, timeOfUse, halfHourly]);

export const tariffSchema = z.strictObject({
  name: z.string().min(1).max(80),
  source: z.enum(["owner", "supplier_fixture"]),
  standingChargePencePerDay: z.number().finite().min(0).max(500),
  import: schedule,
  export: schedule.optional(),
});
export type RateSchedule = z.infer<typeof schedule>;
export type Tariff = z.infer<typeof tariffSchema>;

/** Parses and checks a tariff. Time-of-use bands must cover the whole day exactly once; half-hourly slots must be 30 minutes and not overlap. */
export function parseTariff(input: unknown): { ok: true; tariff: Tariff } | { ok: false; error: string } {
  const r = tariffSchema.safeParse(input);
  if (!r.success) return { ok: false, error: "The tariff is not in the expected shape." };
  const t = r.data;
  for (const [name, s] of [["import", t.import], ["export", t.export]] as const) {
    if (!s) continue;
    if (s.kind === "timeOfUse") {
      const spans = s.bands.map((b) => [minutes(b.from), minutes(b.to)] as const).sort((a, b) => a[0] - b[0]);
      let at = 0;
      for (const [from, to] of spans) {
        if (to <= from) return { ok: false, error: `A ${name} band must end after it starts (split a band that crosses midnight in two).` };
        if (from !== at) return { ok: false, error: `The ${name} bands ${from < at ? "overlap" : "leave a gap"} at ${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}.` };
        at = to;
      }
      if (at !== 1440) return { ok: false, error: `The ${name} bands do not reach 24:00.` };
    }
    if (s.kind === "halfHourly") {
      const sorted = [...s.slots].sort((a, b) => a.startMs - b.startMs);
      for (let i = 0; i < sorted.length; i++) {
        const x = sorted[i]!;
        if (x.endMs - x.startMs !== HALF_HOUR_MS || x.startMs % HALF_HOUR_MS !== 0) return { ok: false, error: `A ${name} slot is not an aligned half hour.` };
        if (i > 0 && x.startMs < sorted[i - 1]!.endMs) return { ok: false, error: `The ${name} slots overlap.` };
      }
    }
  }
  return { ok: true, tariff: t };
}

/** The rate at one instant, or null when the schedule does not know it. */
export function rateAt(s: RateSchedule, ms: number): number | null {
  if (s.kind === "flat") return s.pencePerKwh;
  if (s.kind === "halfHourly") {
    const slotStart = Math.floor(ms / HALF_HOUR_MS) * HALF_HOUR_MS;
    return s.slots.find((x) => x.startMs === slotStart)?.pencePerKwh ?? null;
  }
  const p = londonParts(ms);
  const m = p.hour * 60 + p.minute;
  const b = s.bands.find((x) => m >= minutes(x.from) && m < minutes(x.to));
  return b ? b.pencePerKwh : null;
}

/**
 * The average rate over [start, end), weighted by the exact time spent at each rate, or null if any part of it has no
 * known rate. Rates only ever change on a whole minute, so the interval is cut at whole minutes and each piece is weighted
 * by its true length in milliseconds. The ends need not be whole minutes (a partly used half hour ends mid-minute), and a
 * band edge inside the interval is split correctly.
 */
export function averageRate(s: RateSchedule, start: number, end: number): number | null {
  if (!(end > start)) return null;
  if (s.kind === "flat") return s.pencePerKwh;
  const MIN = 60_000;
  let total = 0;
  let t = start;
  while (t < end) {
    const next = Math.min(end, (Math.floor(t / MIN) + 1) * MIN);
    const rate = rateAt(s, Math.floor(t / MIN) * MIN);
    if (rate === null) return null;
    total += rate * (next - t);
    t = next;
  }
  return total / (end - start);
}

/** The cost in pence of `kwh` spread evenly over [start, end), or null when a rate is unknown. */
export function costOf(s: RateSchedule, start: number, end: number, kwh: number): number | null {
  const avg = averageRate(s, start, end);
  return avg === null || !Number.isFinite(kwh) ? null : kwh * avg;
}

export const describeSchedule = (s: RateSchedule): string =>
  s.kind === "flat" ? `a flat ${s.pencePerKwh}p per kWh`
  : s.kind === "timeOfUse" ? `time-of-use bands: ${[...s.bands].sort((a, b) => minutes(a.from) - minutes(b.from)).map((b) => `${b.from} to ${b.to} at ${b.pencePerKwh}p`).join(", ")}`
  : `${s.slots.length} half-hourly prices`;
