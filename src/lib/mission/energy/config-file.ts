/**
 * The owner's energy configuration file (JSON). It holds the tariff, optional assumptions for computers that have no wall
 * meter, an optional battery what-if and notification preferences. Everything here is typed in by the owner: nothing is
 * fetched from a supplier and nothing is invented. No real prices are committed to the repository; the example under
 * docs/examples uses obviously made-up numbers.
 *
 * Half-hourly ("agile style") prices are written with an ISO start time that has a time zone, for example
 * "2030-01-01T00:00:00Z" or "2030-06-01T00:00:00+01:00". Each is a 30 minute slot starting on the half hour.
 */
import { z } from "zod";
import { HALF_HOUR_MS } from "./time.ts";
import { parseTariff, type Tariff } from "./tariff.ts";

const pence = z.number().finite().min(-100).max(500);
const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/);
const isoWithZone = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/);

const fileSchedule = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("flat"), pencePerKwh: pence }),
  z.strictObject({ kind: z.literal("timeOfUse"), bands: z.array(z.strictObject({ from: hhmm, to: hhmm, pencePerKwh: pence })).min(1).max(12) }),
  z.strictObject({ kind: z.literal("halfHourly"), slots: z.array(z.strictObject({ start: isoWithZone, pencePerKwh: pence })).min(1).max(5000) }),
]);

/** A computer with no wall meter: its running cost is an estimate from these figures, never from CPU or GPU power. */
const deviceAssumption = z.strictObject({
  idleWatts: z.number().finite().min(0).max(5000),
  loadedWatts: z.number().finite().min(0).max(5000).optional(),
  loadedHoursPerDay: z.number().finite().min(0).max(24).optional(),
});

export const energyConfigSchema = z.strictObject({
  tariffName: z.string().min(1).max(80).default("Your tariff"),
  standingChargePencePerDay: z.number().finite().min(0).max(500),
  import: fileSchedule,
  export: fileSchedule.optional(),
  devices: z.strictObject({ workstation: deviceAssumption.optional(), server: deviceAssumption.optional() }).optional(),
  battery: z.strictObject({
    capacityKwh: z.number().finite().positive().max(100),
    installedCostGbp: z.number().finite().positive().max(100_000),
    usableFraction: z.number().finite().gt(0).max(1).optional(),
    roundTripEfficiency: z.number().finite().gt(0).max(1).optional(),
    maxPowerKw: z.number().finite().positive().max(50).optional(),
  }).optional(),
  notify: z.strictObject({
    ntfy: z.strictObject({
      enabled: z.boolean().default(false),
      /** Prices are left out of the message unless the owner opts in. */
      includePrices: z.boolean().default(false),
      /** London wall-clock hours when nothing should be sent. */
      quietFrom: hhmm.optional(),
      quietTo: hhmm.optional(),
    }).optional(),
  }).optional(),
});
export type DeviceAssumption = z.infer<typeof deviceAssumption>;
export type EnergyConfig = {
  tariff: Tariff;
  devices: { workstation?: DeviceAssumption; server?: DeviceAssumption };
  battery: { capacityKwh: number; installedCostGbp: number; usableFraction: number; roundTripEfficiency: number; maxPowerKw: number; /** Fields the owner left out, so Mission Control used its own default (stated as assumptions in results). */ assumed: ("usableFraction" | "roundTripEfficiency" | "maxPowerKw")[] } | null;
  ntfy: { enabled: boolean; includePrices: boolean; quietFrom: string | null; quietTo: string | null };
};

type FileSchedule = z.infer<typeof fileSchedule>;
function convert(s: FileSchedule | undefined): { ok: true; value: unknown } | { ok: false; error: string } {
  if (!s) return { ok: true, value: undefined };
  if (s.kind === "timeOfUse") {
    // A band that crosses midnight (for example 22:00 to 06:00) is written naturally by owners; it is split in two here.
    const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const bands = s.bands.flatMap((b) => (m(b.to) <= m(b.from) && b.to !== "24:00" ? [{ from: b.from, to: "24:00", pencePerKwh: b.pencePerKwh }, ...(b.to === "00:00" ? [] : [{ from: "00:00", to: b.to, pencePerKwh: b.pencePerKwh }])] : [b]));
    return { ok: true, value: { kind: "timeOfUse", bands } };
  }
  if (s.kind !== "halfHourly") return { ok: true, value: s };
  const slots: { startMs: number; endMs: number; pencePerKwh: number }[] = [];
  for (const x of s.slots) {
    const ms = Date.parse(x.start);
    if (!Number.isFinite(ms)) return { ok: false, error: `"${x.start}" is not a real date and time.` };
    if (ms % HALF_HOUR_MS !== 0) return { ok: false, error: `"${x.start}" does not start on a half hour.` };
    slots.push({ startMs: ms, endMs: ms + HALF_HOUR_MS, pencePerKwh: x.pencePerKwh });
  }
  return { ok: true, value: { kind: "halfHourly", slots } };
}

/** Parses the owner's file. The error is plain text with no values from the file in it. */
export function parseEnergyConfig(input: unknown): { ok: true; config: EnergyConfig } | { ok: false; error: string } {
  const r = energyConfigSchema.safeParse(input);
  if (!r.success) {
    const where = r.error.issues[0]?.path.join(".") || "the file";
    return { ok: false, error: `The energy file is not in the expected shape (check ${where}). See docs/ENERGY.md for the schema.` };
  }
  const f = r.data;
  const imp = convert(f.import);
  if (!imp.ok) return { ok: false, error: imp.error };
  const exp = convert(f.export);
  if (!exp.ok) return { ok: false, error: exp.error };
  const t = parseTariff({ name: f.tariffName, source: "owner", standingChargePencePerDay: f.standingChargePencePerDay, import: imp.value, ...(exp.value ? { export: exp.value } : {}) });
  if (!t.ok) return { ok: false, error: t.error };
  const b = f.battery;
  const n = f.notify?.ntfy;
  if ((n?.quietFrom === undefined) !== (n?.quietTo === undefined)) return { ok: false, error: "Quiet hours need both quietFrom and quietTo." };
  return {
    ok: true,
    config: {
      tariff: t.tariff,
      devices: f.devices ?? {},
      battery: b ? { capacityKwh: b.capacityKwh, installedCostGbp: b.installedCostGbp, usableFraction: b.usableFraction ?? 0.9, roundTripEfficiency: b.roundTripEfficiency ?? 0.9, maxPowerKw: b.maxPowerKw ?? 2.5, assumed: (["usableFraction", "roundTripEfficiency", "maxPowerKw"] as const).filter((k) => b[k] === undefined) } : null,
      ntfy: { enabled: n?.enabled ?? false, includePrices: n?.includePrices ?? false, quietFrom: n?.quietFrom ?? null, quietTo: n?.quietTo ?? null },
    },
  };
}
