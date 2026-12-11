/**
 * What the browser does with the overview the server sends: check its shape, and word times and tones. The browser never
 * decides a state. A body that does not fit is refused whole, so a state outside the five is never shown.
 */
import type { Overview } from "./overview.ts";
import { INTEGRATION_STATES, type IntegrationState } from "./status.ts";

export const stateTone: Record<IntegrationState, string> = {
  not_configured: "text-subtle",
  unverified: "text-warn",
  connected: "text-info",
  operational: "text-ok",
  degraded: "text-bad",
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isState = (v: unknown): v is IntegrationState => typeof v === "string" && (INTEGRATION_STATES as readonly string[]).includes(v);

export function asOverview(body: unknown): Overview | null {
  if (!isRecord(body) || typeof body.at !== "number" || typeof body.simulated !== "boolean") return null;
  const { summary, services, demonstration, approvals, infrastructure, automation, workerActivity } = body;
  if (!isRecord(summary) || !isRecord(summary.counts) || typeof summary.headline !== "string") return null;
  if (!INTEGRATION_STATES.every((s) => typeof (summary.counts as Record<string, unknown>)[s] === "number")) return null;
  if (!Array.isArray(services) || !Array.isArray(demonstration)) return null;
  const rowOk = (s: unknown) => isRecord(s) && typeof s.id === "string" && typeof s.name === "string" && isState(s.state) && typeof s.reason === "string" && typeof s.label === "string";
  if (!services.every(rowOk) || !demonstration.every(rowOk)) return null;
  if (!isRecord(approvals) || typeof approvals.pending !== "number" || !Array.isArray(approvals.items)) return null;
  if (!isRecord(body.home) || !Array.isArray(body.home.groups)) return null;
  if (!isRecord(infrastructure) || !isRecord(infrastructure.monitoring) || !isRecord(automation) || !isRecord(workerActivity)) return null;
  if (!Array.isArray(workerActivity.workers) || !Array.isArray(workerActivity.recent) || !Array.isArray(automation.needsAttention)) return null;
  return body as unknown as Overview;
}

/** "3 minutes ago", "just now", or "never". Future times read as "just now" rather than inventing a negative age. */
export function ago(at: number | null | undefined, now: number): string {
  if (at === null || at === undefined || !Number.isFinite(at)) return "never";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/**
 * The older "Platform adapter register" lists simulated adapters by their own ids. Where the five-state model covers the
 * same service, the register must not show a state of its own, or one page would give a service two different states.
 * Maps a register id to the id of the overview entry that owns its state.
 */
export const REGISTER_COVERED_BY_OVERVIEW: Readonly<Record<string, string>> = {
  n8n: "n8n",
  "uptime-kuma": "uptime-kuma",
  "home-assistant": "home-assistant",
  solar: "solar-battery",
  "smart-plugs": "electricity",
  sunshine: "sunshine",
};
export const coveredByOverview = (registerId: string): string | null => (Object.hasOwn(REGISTER_COVERED_BY_OVERVIEW, registerId) ? REGISTER_COVERED_BY_OVERVIEW[registerId]! : null);

/** What a polled page holds. After one success a failed refresh makes it stale; it never silently shows old data as current. */
export type Loaded<T> = { state: "loading" } | { state: "failed" } | { state: "ready"; value: T; okAt: number; stale: boolean };
export type Outcome<T> = { ok: true; value: T; at: number } | { ok: false };
/** A manual retry keeps the last good response, so a failed retry shows it as stale instead of throwing it away. */
export const beginRetry = <T>(prev: Loaded<T>): Loaded<T> => (prev.state === "ready" ? prev : { state: "loading" });
export function applyOutcome<T>(prev: Loaded<T>, outcome: Outcome<T>): Loaded<T> {
  if (outcome.ok) return { state: "ready", value: outcome.value, okAt: outcome.at, stale: false };
  return prev.state === "ready" ? { ...prev, stale: true } : { state: "failed" };
}
