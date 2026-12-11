/**
 * Home integrations: Home Assistant, electricity usage and tariff, solar and battery, Sunshine/Moonlight.
 *
 * Pure: no HTTP, database or browser code. Everything is read from Home Assistant's REST API (GET /api/states), with a
 * long-lived token kept in a file on the server. Solar and battery come from the Home Assistant entities the owner names,
 * never from a vendor cloud. The tariff is typed in by the owner, not read from anywhere. Nothing here invents a reading:
 * an entity that is missing, "unavailable" or in an unexpected unit gives no value and a failed check.
 */
import { z } from "zod";

const entityId = z.string().regex(/^(sensor|binary_sensor|switch|input_boolean)\.[a-z0-9_]{1,80}$/, "not an entity id");
const pence = z.number().finite().min(0).max(500);

export const homeConfigSchema = z.strictObject({
  haUrl: z.string().min(8).max(200),
  entities: z.strictObject({
    electricity: z.strictObject({ power: entityId.optional(), energyToday: entityId.optional() }).optional(),
    solar: z.strictObject({ power: entityId.optional(), energyToday: entityId.optional() }).optional(),
    battery: z.strictObject({ stateOfCharge: entityId.optional(), power: entityId.optional(), /** What a positive battery power reading means in Home Assistant. Energy intelligence uses: positive is discharging into the house. */ powerPositiveMeans: z.enum(["discharging", "charging"]).optional() }).optional(),
    sunshine: z.strictObject({ status: entityId.optional() }).optional(),
  }).default({}),
  /** Typed in by the owner from their bill. Never fetched. */
  tariff: z.strictObject({ currency: z.literal("GBP"), unitRatePencePerKwh: pence, standingChargePencePerDay: pence, note: z.string().max(120).optional() }).optional(),
});
export type HomeConfig = z.infer<typeof homeConfigSchema>;

/** updatedAt is Home Assistant's last_updated (when state or attributes last changed); reportedAt is last_reported (when the sensor last reported, even with no change), when HA provides it. */
export type HaState = { entityId: string; state: string; unit: string | null; updatedAt: number; reportedAt?: number | null };
const haItem = z.object({
  entity_id: z.string().regex(/^[a-z_]+\.[a-z0-9_]{1,100}$/),
  state: z.string().max(255),
  attributes: z.record(z.string(), z.unknown()),
  last_updated: z.string().max(40).refine((s) => Number.isFinite(Date.parse(s)), "not a time"),
  last_reported: z.string().max(40).refine((s) => Number.isFinite(Date.parse(s)), "not a time").nullish(),
});
/** Home Assistant's GET /api/states: an array of {entity_id, state, attributes, last_changed, last_updated, context}. */
export function parseStates(body: unknown): { ok: true; states: Map<string, HaState> } | { ok: false; error: string } {
  const r = z.array(haItem).max(5000).safeParse(body);
  if (!r.success) return { ok: false, error: "Home Assistant's state list is not in the shape it documents" };
  const states = new Map<string, HaState>();
  for (const e of r.data) {
    const unit = typeof e.attributes.unit_of_measurement === "string" ? e.attributes.unit_of_measurement.slice(0, 20) : null;
    states.set(e.entity_id, { entityId: e.entity_id, state: e.state, unit, updatedAt: Date.parse(e.last_updated), ...(e.last_reported ? { reportedAt: Date.parse(e.last_reported) } : {}) });
  }
  return { ok: true, states };
}

/** The only request allowed: GET /api/states, no query. */
export function checkHaRequest(baseUrl: string, method: string, target: string): { ok: true; url: URL } | { ok: false; reason: string } {
  if (method !== "GET") return { ok: false, reason: "only GET is allowed" };
  let base: URL;
  let url: URL;
  try { base = new URL(baseUrl); url = new URL(target); } catch { return { ok: false, reason: "invalid url" }; }
  if (url.origin !== base.origin || url.username || url.password || url.hash || url.search) return { ok: false, reason: "not the configured Home Assistant address" };
  if (url.pathname !== `${base.pathname.replace(/\/+$/, "")}/api/states`) return { ok: false, reason: "path is not on the allowlist" };
  return { ok: true, url };
}
export const statesUrl = (baseUrl: string) => `${baseUrl.replace(/\/+$/, "")}/api/states`;

/**
 * `updatedAt` is Home Assistant's own last_updated (shown as "last changed"). `reportedAt` is its last_reported when provided.
 * `liveAt` is the liveness time freshness is judged on: last_reported when present (a steady sensor keeps reporting while
 * last_updated does not move), otherwise last_updated. Nothing here is the time Mission Control fetched the state:
 * fetching /api/states does not refresh any sensor's times.
 */
export type Reading = { id: string; label: string; ok: boolean; value: number | string | boolean | null; unit: string | null; reason: string | null; updatedAt: number | null; reportedAt: number | null; liveAt: number | null };
type Kind = "power" | "energy" | "percent" | "status";
/**
 * How old a sensor's own last_updated may be before it stops counting as current. Dynamic readings are strict; slow ones
 * (energy counters, battery charge) are more lenient; an on/off state can sit unchanged for a day. A sensor that never
 * changes (for example solar power at a steady 0 W overnight) will read as stale: make Home Assistant update it, or accept it.
 */
export const FRESH_LIMIT_MS: Record<Kind, number> = { power: 15 * 60_000, energy: 2 * 3_600_000, percent: 2 * 3_600_000, status: 24 * 3_600_000 };
const FUTURE_SKEW_MS = 5 * 60_000;
const BOUNDS: Record<Kind, [number, number]> = { power: [-100_000, 100_000], energy: [0, 100_000], percent: [0, 100], status: [0, 0] };

/** One entity to one reading. Power in watts, energy in kWh, charge in percent. Anything else is refused, not guessed. */
export function readEntity(states: Map<string, HaState>, id: string, entity: string | undefined, label: string, kind: Kind, now?: number): Reading {
  const st0 = entity ? states.get(entity) : undefined;
  const updatedAt = st0?.updatedAt ?? null;
  const reportedAt = st0?.reportedAt ?? null;
  // last_reported is the liveness signal when Home Assistant provides it; last_updated is used only when it is absent.
  const liveAt = updatedAt === null ? null : (reportedAt ?? updatedAt);
  const bad = (reason: string): Reading => ({ id, label, ok: false, value: null, unit: null, reason, updatedAt, reportedAt, liveAt });
  if (!entity) return bad("No entity is named for it.");
  const s = states.get(entity);
  if (!s) return bad("Home Assistant has no such entity.");
  if (s.state === "unavailable" || s.state === "unknown") return bad(`Home Assistant reports it as ${s.state}.`);
  if (now !== undefined) {
    if (s.updatedAt > now + FUTURE_SKEW_MS || (s.reportedAt ?? 0) > now + FUTURE_SKEW_MS) return bad("Its update time is in the future, so the clock cannot be trusted.");
    const live = liveAt as number;
    if (now - live > FRESH_LIMIT_MS[kind]) {
      const mins = Math.round((now - live) / 60_000);
      return bad(s.reportedAt != null
        ? `It last reported ${mins} minutes ago (and last changed ${Math.round((now - s.updatedAt) / 60_000)} minutes ago), which is too old to count as current.`
        : `It last changed ${mins} minutes ago, which is too old to count as current. Home Assistant gave no last_reported time, so the change time is used, which is the cautious choice for a sensor that rarely changes.`);
    }
  }
  if (kind === "status") {
    if (s.state === "on" || s.state === "off") return { id, label, ok: true, value: s.state === "on", unit: null, reason: null, updatedAt, reportedAt, liveAt };
    return bad("Its state is not on or off.");
  }
  if (!/^-?\d+(\.\d+)?$/.test(s.state)) return bad("Its state is not a number.");
  const n = Number(s.state);
  let value = n;
  let unit: string;
  if (kind === "power") {
    if (s.unit === "W") unit = "W"; else if (s.unit === "kW") { value = n * 1000; unit = "W"; } else return bad("Its unit is not W or kW.");
  } else if (kind === "energy") {
    if (s.unit === "kWh") unit = "kWh"; else if (s.unit === "Wh") { value = n / 1000; unit = "kWh"; } else return bad("Its unit is not kWh or Wh.");
  } else {
    if (s.unit !== "%") return bad("Its unit is not %.");
    unit = "%";
  }
  const [lo, hi] = BOUNDS[kind];
  if (!Number.isFinite(value) || value < lo || value > hi) return bad("Its value is outside a sensible range.");
  return { id, label, ok: true, value: Math.round(value * 1000) / 1000, unit, reason: null, updatedAt, reportedAt, liveAt };
}

export type HomeGroupId = "electricity" | "solar-battery" | "sunshine";
export type HomeGroup = { id: HomeGroupId; name: string; configured: boolean; readings: Reading[] };

/** The groups the owner has mapped, each with its readings, from a validated state list. Unmapped groups are "not configured". */
export function evaluateHome(config: HomeConfig, states: Map<string, HaState>, now?: number): HomeGroup[] {
  const e = config.entities;
  const el = e.electricity;
  const so = e.solar;
  const ba = e.battery;
  const su = e.sunshine;
  return [
    { id: "electricity", name: "Electricity usage and tariff", configured: Boolean(el?.power || el?.energyToday), readings: [
      ...(el?.power ? [readEntity(states, "usage-power", el.power, "Power now", "power", now)] : []),
      ...(el?.energyToday ? [readEntity(states, "usage-energy", el.energyToday, "Used today", "energy", now)] : []) ] },
    { id: "solar-battery", name: "Solar and battery", configured: Boolean(so?.power || so?.energyToday || ba?.stateOfCharge || ba?.power), readings: [
      ...(so?.power ? [readEntity(states, "solar-power", so.power, "Solar power now", "power", now)] : []),
      ...(so?.energyToday ? [readEntity(states, "solar-energy", so.energyToday, "Solar today", "energy", now)] : []),
      ...(ba?.stateOfCharge ? [readEntity(states, "battery-soc", ba.stateOfCharge, "Battery charge", "percent", now)] : []),
      ...(ba?.power ? [readEntity(states, "battery-power", ba.power, "Battery power", "power", now)] : []) ] },
    { id: "sunshine", name: "Sunshine and Moonlight host", configured: Boolean(su?.status), readings: su?.status ? [readEntity(states, "sunshine-status", su.status, "Sunshine running", "status", now)] : [] },
  ];
}

/** Today's cost, only from a real energy reading and the owner's own tariff. An estimate, and labelled as one by the screen. */
export function estimateTodayPence(tariff: HomeConfig["tariff"], usedTodayKwh: number | null): number | null {
  if (!tariff || usedTodayKwh === null || !Number.isFinite(usedTodayKwh)) return null;
  return Math.round(usedTodayKwh * tariff.unitRatePencePerKwh + tariff.standingChargePencePerDay);
}
