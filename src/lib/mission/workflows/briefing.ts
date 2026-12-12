import { composeBriefing, type Briefing, type BriefingInput, type BriefingItem } from "../agents/briefing.ts";
import { cell, clean } from "./report.ts";

type Rows = { asOf: number; rows: Record<string, string | number | boolean | null>[] } | undefined;
export type BriefingFacts = {
  now: number;
  feeds: { automations?: Rows; deployments?: Rows; uptime?: Rows; services?: Rows; ci?: Rows; deadlines?: Rows };
  /** Agent runs finished in the last day. */
  completedRuns: { id: string; title: string; at: number }[];
  pendingApprovals: { id: string; action: string; at: number }[];
  runsAwaitingReview: { id: string; title: string; at: number }[];
  topActions: { id: string; title: string; at: number }[];
  prospectActions: { id: string; title: string; at: number }[];
  incidentsOpen: { id: string; title: string; severity: string; at: number }[];
};
const week = 7 * 86_400_000;

/** Build the briefing's input from recorded evidence. A section with no connected source is left undefined, so it reads "unavailable", never "all clear". */
export function briefingInput(f: BriefingFacts): BriefingInput {
  const item = (id: string, title: string, detail: string, source: string, at: number, severity?: BriefingItem["severity"], due?: number): BriefingItem => ({ id, title: clean(title, 120), detail: clean(detail, 240), source, at, severity, due, origin: "evidence" });
  const out: BriefingInput = {};
  const a = f.feeds.automations;
  if (a) out.failedAutomations = a.rows.filter((r) => r.status === "failed" && Number(r.hoursAgo ?? 99999) <= 168).map((r, i) => item(`auto-${i}`, `Workflow failed: ${cell(r.workflow, 60)}`, `${r.hoursAgo ?? "?"} hours ago`, "n8n executions", a.asOf, "attention"));
  const infra: BriefingItem[] = [];
  let infraKnown = false;
  for (const [key, label, bad] of [["deployments", "Vercel deployments", (r: Record<string, unknown>) => r.state === "error"], ["uptime", "Website availability", (r: Record<string, unknown>) => r.available === false], ["services", "Supabase", (r: Record<string, unknown>) => r.healthy === false], ["ci", "GitHub Actions", (r: Record<string, unknown>) => r.conclusion === "failure"]] as const) {
    const feed = f.feeds[key];
    if (!feed) continue;
    infraKnown = true;
    feed.rows.filter(bad).forEach((r, i) => infra.push(item(`${key}-${i}`, `${label}: ${cell(r.project ?? r.site ?? r.repository, 60)}`, key === "uptime" ? `Not available${r.error ? ` (${cell(r.error, 30)})` : ""}` : key === "ci" ? `${cell(r.workflow, 40)} failed on ${cell(r.branch, 30)}` : cell(r.state ?? r.status, 30), label, feed.asOf, "urgent")));
  }
  f.incidentsOpen.forEach((i) => { infraKnown = true; infra.push(item(`inc-${i.id}`, `Incident: ${i.title}`, `Severity ${i.severity}`, "Incident log", i.at, i.severity === "critical" || i.severity === "high" ? "urgent" : "attention")); });
  if (infraKnown) out.infrastructure = infra;
  const d = f.feeds.deadlines;
  if (d) out.deadlines = d.rows.filter((r) => typeof r.due === "number" && (r.due as number) <= f.now + week).map((r, i) => item(`dl-${i}`, cell(r.project, 80), `Due ${new Date(r.due as number).toISOString().slice(0, 16).replace("T", " ")} UTC`, "Calendar", d.asOf, (r.due as number) < f.now ? "urgent" : "info", r.due as number));
  out.completed = f.completedRuns.map((r) => item(`run-${r.id}`, r.title, "Output awaits your review or is reviewed", "Agent runs", r.at, "info"));
  out.decisions = [
    ...f.pendingApprovals.map((x) => item(`ap-${x.id}`, `Approval needed: ${x.action.replaceAll("_", " ")}`, "Single use, expires in 15 minutes", "Approvals", x.at, "urgent")),
    ...f.runsAwaitingReview.map((x) => item(`rev-${x.id}`, `Review output: ${x.title}`, "Accept or reject it to build the evaluation record", "Agent runs", x.at, "attention")),
    ...f.topActions.map((x) => item(`act-${x.id}`, `Decide on: ${x.title}`, "A proposed action ranked do-first", "Agent actions", x.at, "attention")),
  ];
  out.opportunities = f.prospectActions.map((x) => item(`pro-${x.id}`, x.title, "From prospect research", "Prospect research", x.at, "info"));
  return out;
}

const demoTag = (origin: BriefingItem["origin"]) => (origin === "fixture" ? "[demo, not a record] " : "");

export function renderBriefing(b: Briefing, workspace: string): string {
  const lines = [`# Daily business briefing: ${clean(workspace, 40)}`, `Generated ${new Date(b.generatedAt).toISOString()}. ${b.headline}`, ""];
  if (b.sections.some((s) => [...s.current, ...s.stale].some((i) => i.origin === "fixture"))) lines.push("Demonstration items are labelled demo and are not records.", "");
  for (const s of b.sections) {
    lines.push(`## ${s.title}`);
    if (s.state === "unavailable") lines.push("Not connected: no data source supplies this, so it is unknown (not clear).");
    else if (s.state === "empty") lines.push("Nothing recorded.");
    else for (const i of s.current) lines.push(`- ${demoTag(i.origin)}[${i.severity ?? "info"}] ${i.title}: ${i.detail} (${i.source}, ${new Date(i.at).toISOString().slice(0, 16).replace("T", " ")} UTC${i.overdue ? ", overdue" : ""})`);
    for (const i of s.stale) lines.push(`- [stale, not counted] ${demoTag(i.origin)}${i.title} (${i.source}, ${new Date(i.at).toISOString().slice(0, 10)})`);
    lines.push("");
  }
  return lines.join("\n").slice(0, 30_000);
}
export const buildBriefing = (f: BriefingFacts) => composeBriefing(briefingInput(f), f.now);
