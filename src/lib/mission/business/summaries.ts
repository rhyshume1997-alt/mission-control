import type { Fixture } from "./fixtures.ts";
import type { InterfaceKind } from "./adapters.ts";

export const staleAfterMs = 36 * 3_600_000;
export type Figure = { label: string; value: string; basis: "fixture" | "live" | "unavailable" | "stale" };
export type Summary = { figures: Figure[]; notes: string[] };
const num = (v: unknown) => (typeof v === "number" ? v : 0);

/**
 * A short performance summary from whichever feeds are enabled. A feed that is off is "unavailable", never a zero.
 * Stale feeds are labelled stale and not counted. Every figure carries its basis: "live" when it came from a connected
 * integration, "fixture" when it came from labelled synthetic data.
 */
export function performanceSummary(feeds: Partial<Record<InterfaceKind, Fixture>>, now: number): Summary {
  const figures: Figure[] = [];
  const notes: string[] = [];
  const get = (kind: InterfaceKind, label: string): Fixture | null => {
    const f = feeds[kind];
    if (!f) { figures.push({ label, value: "unavailable", basis: "unavailable" }); notes.push(`${label}: no enabled integration supplies this.`); return null; }
    if (now - f.asOf > staleAfterMs) { figures.push({ label, value: "stale", basis: "stale" }); notes.push(`${label}: the feed is older than 36 hours and was not counted.`); return null; }
    return f;
  };
  const revenue = get("revenue", "Revenue, last 6 months");
  if (revenue) {
    const invoiced = revenue.rows.reduce((n, r) => n + num(r.invoicedUsd), 0);
    const paid = revenue.rows.reduce((n, r) => n + num(r.paidUsd), 0);
    figures.push({ label: "Revenue invoiced (6 months)", value: `$${invoiced.toLocaleString("en-US")}`, basis: revenue.source }, { label: "Revenue paid (6 months)", value: `$${paid.toLocaleString("en-US")}`, basis: revenue.source });
    if (paid > invoiced) notes.push("Paid exceeds invoiced in this feed. Check for payments against earlier invoices.");
  }
  const pipeline = get("pipeline", "Pipeline");
  if (pipeline) figures.push({ label: "Weighted pipeline", value: `$${Math.round(pipeline.rows.reduce((n, r) => n + num(r.valueUsd) * num(r.probability), 0)).toLocaleString("en-US")}`, basis: pipeline.source });
  const deadlines = get("deadlines", "Deadlines");
  if (deadlines) figures.push({ label: "Overdue deadlines", value: String(deadlines.rows.filter((r) => num(r.due) < now).length), basis: deadlines.source });
  const automations = get("automations", "Automation history");
  if (automations) figures.push({ label: "Failed workflows (7 days)", value: String(automations.rows.filter((r) => r.status === "failed" && num(r.hoursAgo) <= 168).length), basis: automations.source });
  const deployments = get("deployments", "Deployments");
  if (deployments) figures.push({ label: "Deployments in error", value: String(deployments.rows.filter((r) => r.state === "error").length), basis: deployments.source });
  const uptime = get("uptime", "Website availability");
  if (uptime) figures.push({ label: "Sites unavailable", value: String(uptime.rows.filter((r) => r.available === false).length), basis: uptime.source });
  const ci = feeds.ci;
  if (ci && now - ci.asOf <= staleAfterMs) figures.push({ label: "CI runs failing", value: String(ci.rows.filter((r) => r.conclusion === "failure").length), basis: ci.source });
  const services = feeds.services;
  if (services && now - services.asOf <= staleAfterMs) figures.push({ label: "Services not healthy", value: String(services.rows.filter((r) => r.healthy === false).length), basis: services.source });
  if (figures.every((f) => f.basis === "unavailable")) notes.push("No feed is enabled for this workspace, so there is nothing to summarise.");
  return { figures, notes };
}
