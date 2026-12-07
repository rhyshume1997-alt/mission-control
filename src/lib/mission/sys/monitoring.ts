/**
 * Sys's monitoring: Uptime Kuma observations sent by the Lenovo's collector (collectors/kuma.py), checked again here.
 *
 * Pure: no database, HTTP or browser code. The collector counts; this module re-validates every field, re-counts from
 * the monitor list and refuses a report whose counts disagree, so a figure on screen is always one that was measured.
 * Missing, late or unreadable data is never shown as healthy. Monitor names are untrusted text from Kuma: they are
 * displayed as plain text only and are never given to a model as instructions.
 */

export const MONITOR_STATES = ["online", "offline", "pending", "maintenance", "stale", "unknown", "unmonitored"] as const;
export type MonitorState = (typeof MONITOR_STATES)[number];
export type SourceState = "ok" | "unavailable" | "invalid";
export type Monitor = {
  id: number | null;
  name: string;
  state: MonitorState;
  lastBeatAt: number | null;
  lastOnlineAt: number | null;
  uptime24: number | null;
};
export type Observation = {
  /** null only for a report Mission Control refused. */
  statusPage: string | null;
  observedAt: number;
  staleAfterSec: number;
  state: SourceState;
  reason: string | null;
  monitors: Monitor[];
  truncated: boolean;
  counts: Record<MonitorState, number>;
};

/** The collector reports every 30 s by default; three missed reports and the figures are no longer current. */
export const MONITORING_FRESH_MS = 3 * 60_000;
/** A clock on the Lenovo this far ahead of the host is not believed. */
export const FUTURE_SKEW_MS = 5 * 60_000;
/** Matches the collector's cap (collectors/kuma.py), which keeps the telemetry request under the host's limit. */
export const MAX_MONITORING_BYTES = 8 * 1024;
const MAX_MONITORS = 100; // up to 50 from the page and 50 expected-but-missing
const NAME_MAX = 60;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

class Rejected extends Error {}
const reject = (why: string): never => {
  throw new Rejected(why);
};
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function exactKeys(value: unknown, keys: readonly string[], what: string): Record<string, unknown> {
  if (!isRecord(value)) reject(`${what} is not an object`);
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record);
  if (actual.length !== keys.length || !keys.every((k) => Object.hasOwn(record, k))) reject(`${what} has unexpected fields`);
  return record;
}
function time(value: unknown, what: string, nullable: boolean): number | null {
  if (value === null && nullable) return null;
  if (typeof value !== "string" || !ISO.test(value)) return reject(`${what} is not a UTC time`);
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : reject(`${what} is not a UTC time`);
}
function count(value: unknown, what: string, max: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : reject(`${what} is not a valid count`);
}

const REPORT_KEYS = ["schema", "source", "statusPage", "observedAt", "staleAfterSec", "state", "reason", "monitors", "truncated", "counts"] as const;
const MONITOR_KEYS = ["id", "name", "state", "lastBeatAt", "lastOnlineAt", "uptime24"] as const;

function monitor(value: unknown, index: number, observedAt: number, staleAfterSec: number): Monitor {
  const what = `monitor ${index + 1}`;
  const m = exactKeys(value, MONITOR_KEYS, what);
  const state = (MONITOR_STATES as readonly unknown[]).includes(m.state) ? (m.state as MonitorState) : reject(`${what} has an unknown state`);
  const id = m.id === null ? null : count(m.id, `${what} id`, Number.MAX_SAFE_INTEGER);
  if ((state === "unmonitored") !== (id === null)) reject(`${what}: only a monitor missing from Kuma has no id`);
  if (id === 0) reject(`${what} id`);
  const name = typeof m.name === "string" && m.name.trim() && m.name.length <= NAME_MAX && !CONTROL.test(m.name) && m.name === m.name.trim() ? m.name : reject(`${what} name`);
  const lastBeatAt = time(m.lastBeatAt, `${what} last heartbeat`, true);
  const lastOnlineAt = time(m.lastOnlineAt, `${what} last online`, true);
  for (const t of [lastBeatAt, lastOnlineAt]) if (t !== null && t > observedAt + FUTURE_SKEW_MS) reject(`${what} is dated in the future`);
  // A state that needs a heartbeat must have one; one that means "no heartbeat" must not claim a current one.
  if (["online", "offline", "pending", "maintenance", "stale"].includes(state) && lastBeatAt === null) reject(`${what} has a state but no heartbeat`);
  if (state === "unmonitored" && (lastBeatAt !== null || lastOnlineAt !== null || m.uptime24 !== null)) reject(`${what} is unmonitored but has data`);
  if (state === "online" && lastOnlineAt === null) reject(`${what} is online but has no online time`);
  // A current state needs a recent heartbeat: the collector's staleness decision is checked, not trusted (1 s rounding).
  if (["online", "offline", "pending", "maintenance"].includes(state) && lastBeatAt !== null && observedAt - lastBeatAt > staleAfterSec * 1000 + 1000) reject(`${what} is ${state} but its heartbeat is stale`);
  const uptime24 = m.uptime24 === null ? null : typeof m.uptime24 === "number" && Number.isFinite(m.uptime24) && m.uptime24 >= 0 && m.uptime24 <= 1 ? m.uptime24 : reject(`${what} uptime`);
  return { id, name, state, lastBeatAt, lastOnlineAt, uptime24 };
}

/** Strictly validate one collector report. Throws nothing: a report that fails any check is refused with the reason. */
export function parseObservation(input: unknown, receivedAt: number): { ok: true; value: Observation } | { ok: false; error: string } {
  try {
    if (new TextEncoder().encode(JSON.stringify(input) ?? "").length > MAX_MONITORING_BYTES) reject("the report is too large");
    const r = exactKeys(input, REPORT_KEYS, "the report");
    if (r.schema !== 1) reject("unsupported report version");
    if (r.source !== "uptime-kuma") reject("unknown monitoring source");
    if (typeof r.statusPage !== "string" || !SLUG.test(r.statusPage)) reject("status page name");
    const observedAt = time(r.observedAt, "observation time", false)!;
    if (observedAt > receivedAt + FUTURE_SKEW_MS) reject("the observation is dated in the future");
    const staleAfterSec = count(r.staleAfterSec, "stale threshold", 3600);
    if (staleAfterSec < 120) reject("stale threshold");
    const state = r.state === "ok" || r.state === "unavailable" || r.state === "invalid" ? r.state : reject("source state");
    const reason = r.reason === null ? null : typeof r.reason === "string" && r.reason.length <= 200 && !CONTROL.test(r.reason) ? r.reason : reject("reason");
    if (state !== "ok" && reason === null) reject("an unavailable source must say why");
    if (typeof r.truncated !== "boolean") reject("truncated flag");
    if (!Array.isArray(r.monitors) || r.monitors.length > MAX_MONITORS) reject("monitor list");
    const monitors = (r.monitors as unknown[]).map((m, i) => monitor(m, i, observedAt, staleAfterSec));
    if (state !== "ok" && monitors.length) reject("an unavailable source cannot list monitors");
    const ids = monitors.flatMap((m) => (m.id === null ? [] : [m.id]));
    if (new Set(ids).size !== ids.length) reject("a monitor is listed twice");
    const reported = exactKeys(r.counts, MONITOR_STATES, "counts");
    const counts = recount(monitors);
    for (const s of MONITOR_STATES) if (count(reported[s], `${s} count`, MAX_MONITORS) !== counts[s]) reject(`the ${s} count does not match the monitors listed`);
    return { ok: true, value: { statusPage: r.statusPage as string, observedAt, staleAfterSec, state, reason, monitors, truncated: r.truncated as boolean, counts } };
  } catch (error) {
    if (error instanceof Rejected) return { ok: false, error: error.message };
    return { ok: false, error: "the report could not be read" };
  }
}

export function recount(monitors: Monitor[]): Record<MonitorState, number> {
  const counts = Object.fromEntries(MONITOR_STATES.map((s) => [s, 0])) as Record<MonitorState, number>;
  for (const m of monitors) counts[m.state] += 1;
  return counts;
}

/** What Sys shows. `current` is about now; `lastSuccessfulAt` is the last time Kuma was actually read. */
export type SysMonitoringView = {
  source: "uptime-kuma";
  status: "not_connected" | "unavailable" | "current";
  presence: "not_connected" | "disconnected" | "available";
  reason: string;
  statusPage: string | null;
  lastReportAt: number | null;
  lastSuccessfulAt: number | null;
  counts: Record<MonitorState, number> | null;
  monitors: Monitor[];
  truncated: boolean;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const label: Record<MonitorState, string> = { online: "online", offline: "offline", pending: "pending", maintenance: "in maintenance", stale: "stale", unknown: "unknown", unmonitored: "not monitored" };

/** Sys's view from the newest report and the newest successful one. Never "healthy" without a current, valid reading. */
export function sysMonitoring(latest: Observation | null, lastOk: Observation | null, now: number): SysMonitoringView {
  const base = { source: "uptime-kuma" as const, statusPage: latest?.statusPage ?? null, lastReportAt: latest?.observedAt ?? null, lastSuccessfulAt: lastOk?.observedAt ?? null };
  if (!latest) return { ...base, status: "not_connected", presence: "not_connected", reason: "No verified monitoring source is connected yet, so Sys reports nothing.", counts: null, monitors: [], truncated: false };
  const unavailable = (why: string): SysMonitoringView => ({ ...base, status: "unavailable", presence: "disconnected", reason: `Monitoring unavailable: ${why}`, counts: null, monitors: [], truncated: false });
  if (now - latest.observedAt > MONITORING_FRESH_MS) return unavailable("no report from the Lenovo for over 3 minutes.");
  if (latest.state !== "ok") return unavailable(`${latest.reason ?? "Kuma could not be read"}.`);
  const total = latest.monitors.length;
  if (!total) return unavailable("the status page lists no monitors.");
  const parts = MONITOR_STATES.filter((s) => latest.counts[s]).map((s) => `${latest.counts[s]} ${label[s]}`);
  // A cut report never says "all": monitors it could not carry are unknown, not healthy.
  const allOnline = latest.counts.online === total && !latest.truncated;
  const cut = latest.truncated ? " Not every monitor fitted in the report; the rest are unknown." : "";
  return {
    ...base, status: "current", presence: "available", counts: latest.counts, monitors: latest.monitors, truncated: latest.truncated,
    reason: allOnline ? `All ${plural(total, "service")} online.` : `Watching ${plural(total, "service")}: ${parts.join(", ")}.${cut}`,
  };
}
