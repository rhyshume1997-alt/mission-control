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
