/**
 * Sys's daily briefing: a deterministic summary, no AI. New incidents by severity, what is still open, monitoring gaps
 * and what changed since yesterday's briefing. It never says the systems are secure; a quiet day is described as what
 * was and was not watched.
 */
import { RULES, SEVERITIES, ruleById, type Classification, type Severity } from "./rules.ts";
import type { Evaluation } from "./engine.ts";

export type IncidentSummary = { id: string; title: string; severity: Severity; classification: Classification; state: "open" | "acknowledged" | "resolved"; firstSeen: number; lastSeen: number; resolvedAt: number | null };
export type Gap = { ruleId: string; title: string; status: "unavailable" | "not_collected"; note: string };
export type Briefing = {
  day: string;
  at: number;
  headline: string;
  newBySeverity: Record<Severity, number>;
  newIncidents: { id: string; title: string; severity: Severity; classification: Classification }[];
  openBySeverity: Record<Severity, number>;
  resolved24h: number;
  gaps: Gap[];
  changes: string[];
};

const DAY = 86_400_000;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const zero = (): Record<Severity, number> => ({ info: 0, low: 0, medium: 0, high: 0, critical: 0 });
export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function bySeverity(list: { severity: Severity }[]): Record<Severity, number> {
  const out = zero();
  for (const x of list) out[x.severity] += 1;
  return out;
}
const describe = (counts: Record<Severity, number>) => [...SEVERITIES].reverse().filter((s) => counts[s]).map((s) => `${counts[s]} ${s}`).join(", ");

/** Build today's briefing. `previous` is yesterday's stored briefing, if there is one. */
export function buildBriefing(now: number, incidents: IncidentSummary[], evaluation: Evaluation, previous: Briefing | null): Briefing {
  const fresh = incidents.filter((i) => now - i.firstSeen <= DAY).sort((a, b) => SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity) || b.firstSeen - a.firstSeen);
  const open = incidents.filter((i) => i.state !== "resolved");
  const resolved24h = incidents.filter((i) => i.resolvedAt !== null && now - i.resolvedAt <= DAY).length;
  const gaps: Gap[] = evaluation.outcomes
    .filter((o) => o.status === "unavailable" || o.status === "not_collected")
    .map((o) => ({ ruleId: o.ruleId, title: ruleById(o.ruleId)!.title, status: o.status as Gap["status"], note: o.note }));
  const newBySeverity = bySeverity(fresh);
  const openBySeverity = bySeverity(open);

  const changes: string[] = [];
  if (previous) {
    const before = Object.values(previous.openBySeverity).reduce((a, b) => a + b, 0);
    if (before !== open.length) changes.push(`Open incidents ${open.length > before ? "up" : "down"} from ${before} to ${open.length}.`);
    const was = new Set(previous.gaps.map((g) => g.ruleId));
    const is = new Set(gaps.map((g) => g.ruleId));
    for (const g of gaps.filter((g) => !was.has(g.ruleId))) changes.push(`New gap: ${g.title} (${g.note})`);
    for (const g of previous.gaps.filter((g) => !is.has(g.ruleId))) changes.push(`Gap closed: ${g.title}.`);
  } else changes.push("No briefing from yesterday to compare with.");
  if (resolved24h) changes.push(`${plural(resolved24h, "incident")} resolved in the last 24 hours.`);

  const threats = fresh.filter((i) => i.classification === "confirmed_threat").length;
  const headline = fresh.length
    ? `${plural(fresh.length, "new incident")} in the last 24 hours (${describe(newBySeverity)})${threats ? `, including ${plural(threats, "confirmed threat")}` : ""}. ${plural(gaps.length, "rule")} could not be checked.`
    : `No new incidents in what Sys could check in the last 24 hours. ${plural(gaps.length, "rule")} could not be checked, so this is not a clean bill of health.`;
  return {
    day: dayOf(now), at: now, headline, newBySeverity,
    newIncidents: fresh.slice(0, 20).map((i) => ({ id: i.id, title: i.title, severity: i.severity, classification: i.classification })),
    openBySeverity, resolved24h, gaps, changes,
  };
}

export const ruleCount = RULES.length;
