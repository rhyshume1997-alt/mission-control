import type { Briefing, BriefingInput, BriefingItem } from "../agents/briefing.ts";

/**
 * Ozo's progress updates and morning briefing, as pure functions. Every sentence is a template filled from a record that
 * was passed in: a job, a proposal, an incident, a service report. There is no model here, nothing is estimated, and a
 * source that was not passed in is reported as unavailable, never filled in.
 */

export const STILL_RUNNING_MS = 10 * 60_000;
export const DEFAULT_BRIEFING_TIME = "07:30";
export const DEFAULT_BRIEFING_ZONE = "Europe/London";
const MINUTE = 60_000;

// ---------- Progress updates ----------

export type JobOutcome = "finished" | "failed" | "needs_decision";
export type JobFacts = {
  executionId: string;
  chatId: string;
  toolLabel: string;
  project: string;
  state: "running" | "delivered" | "stopped";
  createdAt: number;
  updatedAt: number;
  review: { state: string; note: string } | null;
  steps: { state: string }[];
};
export type Line = { title: string; message: string; severity: "info" | "warning" };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const projectName = (p: string) => clip(p.trim() || "General", 60);

/**
 * What a delivered job came to, from its recorded steps and review. Null when there is nothing to say: still running,
 * stopped by the owner, rejected by the owner (their own action), or no record of the chain.
 */
export function jobOutcome(f: JobFacts): JobOutcome | null {
  if (f.state !== "delivered" || !f.review) return null;
  if (f.steps.some((s) => s.state === "failed" || s.state === "timed_out")) return "failed";
  if (f.review.state === "accepted" || f.review.state === "owner_accepted") return "finished";
  if (f.review.state === "awaiting_owner") {
    // One step that succeeded, with no second tool asked: the plain reply of a read-only relay job.
    const unchecked = f.steps.length === 1 && f.steps[0]!.state === "succeeded" && f.review.note.startsWith("Ready for the owner");
    return unchecked ? "finished" : "needs_decision";
  }
  return null;
}

export function outcomeLine(outcome: JobOutcome, f: Pick<JobFacts, "toolLabel" | "project" | "steps">): Line {
  const project = projectName(f.project);
  if (outcome === "finished") return { severity: "info", title: `${f.toolLabel} finished`, message: `${f.toolLabel} finished its job for ${project}. Open the conversation to read the reply.` };
  if (outcome === "failed") {
    const ranOut = f.steps.some((s) => s.state === "timed_out") && !f.steps.some((s) => s.state === "failed");
    return { severity: "warning", title: `${f.toolLabel} did not finish`, message: `${f.toolLabel} did not finish its job for ${project}: a step ${ranOut ? "ran out of time" : "failed"}. The job record has the detail.` };
  }
  return { severity: "warning", title: `${f.toolLabel} needs your decision`, message: `${f.toolLabel}'s job for ${project} needs your decision. Open the conversation to see why.` };
}

export function waitingLine(h: { fromLabel: string; toLabel: string; project: string }): Line {
  return { severity: "warning", title: "Waiting for your approval", message: `Ozo suggests passing ${h.fromLabel}'s reply to ${h.toLabel} (${projectName(h.project)}). Nothing is sent until you approve it.` };
}

/** Whole minutes since the job was created. Built from the record's own times. */
export const minutesSince = (from: number, now: number) => Math.max(0, Math.floor((now - from) / MINUTE));

export function stillRunningLine(f: Pick<JobFacts, "toolLabel" | "project" | "createdAt">, step: string | null, now: number): Line {
  const project = projectName(f.project);
  const mins = minutesSince(f.createdAt, now);
  if (step === "queued") return { severity: "info", title: `${f.toolLabel} is waiting to start`, message: `${f.toolLabel}'s job for ${project} has been waiting for a desktop worker for ${mins} minutes. No result yet.` };
  if (step === "blocked") return { severity: "warning", title: `${f.toolLabel} is blocked`, message: `${f.toolLabel}'s job for ${project} is blocked after ${mins} minutes and needs a decision from you.` };
  if (step === "running") return { severity: "info", title: `${f.toolLabel} still running`, message: `${f.toolLabel} is still running its job for ${project}, ${mins} minutes in. No result yet.` };
  return { severity: "info", title: `${f.toolLabel} has not finished`, message: `${f.toolLabel}'s job for ${project} has not finished after ${mins} minutes. No result yet.` };
}

/** The step a running job is on now, from its recorded steps: the last one that is running, queued or blocked. */
export function currentStep(steps: { state: string }[]): string | null {
  return [...steps].reverse().find((s) => s.state === "running" || s.state === "queued" || s.state === "blocked")?.state ?? null;
}

// ---------- The morning briefing ----------

export type JobRecord = { executionId: string; chatId: string; toolLabel: string; project: string; outcome: JobOutcome; at: number };
export type HopRecord = { id: string; chatId: string; fromLabel: string; toLabel: string; project: string; at: number };
export type ApprovalRecord = { id: string; action: string; at: number };
export type ReviewRecord = { id: string; at: number };
export type IncidentRecord = { id: string; title: string; severity: "info" | "low" | "medium" | "high" | "critical"; state: string; classification: string; lastSeen: number };
export type ServiceRecord = { status: "not_connected" | "unavailable" | "current"; reason: string; total: number; notOnline: { name: string; state: string }[]; allOnline: boolean; at: number | null };

/**
 * The records the briefing is built from. A source that is null is not connected: its section is unavailable. An empty
 * list means the source was read and nothing was recorded.
 */
export type BriefingRecords = {
  jobs: JobRecord[] | null;
  hops: HopRecord[] | null;
  approvals: ApprovalRecord[] | null;
  reviews: ReviewRecord[] | null;
  incidents: IncidentRecord[] | null;
  services: ServiceRecord | null;
};

const SOURCE = { jobs: "Ozo relay and execution records", hops: "Ozo hop proposals", approvals: "Agent approvals", reviews: "Agent reviews", sys: "Sys incident records", services: "Uptime Kuma report" } as const;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const hhmm = (ms: number, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);

function byProject(jobs: JobRecord[], outcome: JobOutcome): Map<string, JobRecord[]> {
  const out = new Map<string, JobRecord[]>();
  for (const j of jobs.filter((x) => x.outcome === outcome)) out.set(projectName(j.project), [...(out.get(projectName(j.project)) ?? []), j]);
  return out;
}

/** Evidence in, briefing sections out. Every item is origin "evidence". Opportunities and deadlines have no source, so they stay unavailable. */
export function ozoBriefingInput(r: BriefingRecords, now: number, zone: string = DEFAULT_BRIEFING_ZONE): BriefingInput {
  const input: BriefingInput = {};
  const item = (id: string, title: string, detail: string, source: string, at: number, extra: Partial<BriefingItem> = {}): BriefingItem => ({ id, title, detail, source, at, origin: "evidence", ...extra });

  if (r.jobs) {
    const grouped = (outcome: "finished" | "failed") => [...byProject(r.jobs!, outcome)].map(([project, jobs]) => item(
      `${outcome}-${project}`, `${project}: ${plural(jobs.length, "job")} ${outcome === "finished" ? "finished" : "did not finish"}`,
      jobs.sort((a, b) => a.at - b.at).map((j) => `${j.toolLabel} at ${hhmm(j.at, zone)}`).join("; ") + ".", SOURCE.jobs, Math.max(...jobs.map((j) => j.at)), outcome === "failed" ? { severity: "attention" as const } : {},
    ));
    input.completed = grouped("finished");
    input.failedAutomations = grouped("failed");
  }

  if (r.hops || r.approvals || r.reviews || r.jobs) {
    const decisions: BriefingItem[] = [];
    for (const h of r.hops ?? []) decisions.push(item(`hop-${h.id}`, `Approve passing ${h.fromLabel}'s reply to ${h.toLabel}?`, `Proposed by Ozo for ${projectName(h.project)}. Nothing is sent until you approve it.`, SOURCE.hops, h.at, { severity: "attention" }));
    for (const a of r.approvals ?? []) decisions.push(item(`approval-${a.id}`, `An agent is waiting for your approval`, `Action: ${clip(a.action, 80)}.`, SOURCE.approvals, a.at, { severity: "attention" }));
    for (const v of r.reviews ?? []) decisions.push(item(`review-${v.id}`, `A review needs your decision`, "The reviewers could not settle it, or a step failed.", SOURCE.reviews, v.at, { severity: "attention" }));
    for (const [project, jobs] of byProject(r.jobs ?? [], "needs_decision")) decisions.push(item(`decision-${project}`, `${project}: ${plural(jobs.length, "job")} need${jobs.length === 1 ? "s" : ""} your decision`, jobs.map((j) => j.toolLabel).join("; ") + ".", SOURCE.jobs, Math.max(...jobs.map((j) => j.at)), { severity: "attention" }));
    input.decisions = decisions;
  }

  // Sys never having evaluated and no monitoring report means there is no reader to ask: unavailable, not "nothing wrong".
  const sysRan = r.incidents !== null;
  const kuma = r.services && r.services.status !== "not_connected";
  if (sysRan || kuma) {
    const infra: BriefingItem[] = [];
    const level = { critical: "urgent", high: "urgent", medium: "attention", low: "info", info: "info" } as const;
    for (const i of (r.incidents ?? []).filter((x) => x.state !== "resolved").slice(0, 10)) {
      infra.push(item(`sys-${i.id}`, `Sys: ${clip(i.title, 100)}`, `${i.severity} severity, ${i.classification.replaceAll("_", " ")}, ${i.state}.`, SOURCE.sys, i.lastSeen, { severity: level[i.severity] }));
    }
    const s = r.services;
    if (s) {
      if (s.status === "current") {
        if (s.allOnline) infra.push(item("services-ok", `All ${plural(s.total, "service")} online`, "From the latest Uptime Kuma report.", SOURCE.services, s.at ?? now));
        else infra.push(item("services-down", `${s.notOnline.length} of ${s.total} services not online`, s.notOnline.slice(0, 6).map((m) => `${clip(m.name, 40)} (${m.state})`).join("; ") + (s.notOnline.length > 6 ? `; and ${s.notOnline.length - 6} more.` : "."), SOURCE.services, s.at ?? now, { severity: "attention" }));
      } else infra.push(item("services-gap", "Service health", s.reason, SOURCE.services, s.at ?? now, s.status === "unavailable" ? { severity: "attention" } : {}));
    }
    input.infrastructure = infra;
  }
  return input;
}

export const ozoSectionTitles: Record<string, string> = {
  completed: "Jobs finished", failedAutomations: "Jobs that did not finish", decisions: "Waiting for you", infrastructure: "Systems and services",
  opportunities: "Business opportunities", deadlines: "Project deadlines",
};

/** Most urgent first: what waits for the owner, then what failed, what finished, and the systems. */
export const ozoSectionOrder = ["decisions", "failedAutomations", "completed", "infrastructure", "opportunities", "deadlines"] as const;
export const inOzoOrder = <T extends { id: string }>(sections: T[]): T[] => [...sections].sort((a, b) => ozoSectionOrder.indexOf(a.id as (typeof ozoSectionOrder)[number]) - ozoSectionOrder.indexOf(b.id as (typeof ozoSectionOrder)[number]));

export type StoredBriefing = { day: string; generatedAt: number; since: number; zone: string; briefing: Briefing; headline: string };

export function ozoHeadline(b: Briefing): string {
  const count = (id: string) => b.sections.find((s) => s.id === id)?.current.filter((item) => item.origin === "evidence").length ?? 0;
  const known = (id: string) => b.sections.find((s) => s.id === id)?.state !== "unavailable";
  const parts: string[] = [];
  if (known("decisions")) parts.push(`${count("decisions")} waiting for you`);
  if (known("completed")) parts.push(`${plural(count("completed"), "project")} with finished jobs`);
  if (known("failedAutomations")) parts.push(`${plural(count("failedAutomations"), "project")} with jobs that did not finish`);
  if (known("infrastructure")) parts.push(`${plural(count("infrastructure"), "system or service note")}`);
  return parts.length ? `${parts.join(", ")}.` : "No source is connected, so there is nothing to report.";
}

const longDate = (ms: number, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(ms);

/** True when any line was supplied as demonstration data. The morning-briefing builder never sets this; a fixture can. */
export function isDemonstration(b: Briefing): boolean {
  return b.sections.some((s) => [...s.current, ...s.stale].some((i) => i.origin === "fixture"));
}

/** Words in front of a current line. A fixture is named as demo even when its source text looks like a real record. */
export function currentBriefingLead(origin: BriefingItem["origin"]): string {
  return origin === "fixture" ? "Demo, not a record: " : "";
}

/** Words in front of a stale line. Stale stays labelled stale, and a stale fixture stays labelled demo as well. */
export function staleBriefingLead(origin: BriefingItem["origin"]): string {
  return origin === "fixture" ? "Older than 36 hours, not counted, demo, not a record: " : "Older than 36 hours, not counted: ";
}

/** The last sentence. It claims every line is a record only when none of them is a demonstration. */
export function briefingClosing(b: Briefing): string {
  return isDemonstration(b)
    ? "This briefing includes demonstration lines. A demo line is not a recorded job, proposal, incident or service report."
    : "Every line comes from a recorded job, proposal, incident or service report. Nothing is estimated.";
}

/** The factual list: the same sections in plain text, for a person or a screen reader. Nothing here needs a model. */
export function briefingText(b: Briefing, o: { since: number | null; zone: string }): string {
  const lines: string[] = [`Morning briefing, ${longDate(b.generatedAt, o.zone)}`];
  lines.push(o.since === null ? "Covers: the last 24 hours (no earlier briefing)." : `Covers: since your last briefing (${longDate(o.since, o.zone)}, ${hhmm(o.since, o.zone)}).`);
  lines.push(ozoHeadline(b), "");
  const unavailable: string[] = [];
  for (const s of inOzoOrder(b.sections)) {
    const title = ozoSectionTitles[s.id] ?? s.title;
    if (s.state === "unavailable") { unavailable.push(title); continue; }
    lines.push(title);
    if (s.state === "empty") lines.push("- Nothing recorded.");
    for (const i of s.current) lines.push(`- ${currentBriefingLead(i.origin)}${i.title}${i.title.endsWith("?") ? "" : "."} ${i.detail}${(i as { overdue: boolean }).overdue ? " Overdue." : ""}`);
    for (const i of s.stale) lines.push(`- ${staleBriefingLead(i.origin)}${i.title}. ${i.detail}`);
    lines.push("");
  }
  if (unavailable.length) lines.push(`Not connected, so not reported: ${unavailable.join(", ")}.`);
  lines.push(briefingClosing(b));
  return lines.join("\n");
}

// ---------- When the briefing is due ----------

export function parseBriefingTime(s: string): number | null {
  const m = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function validZone(zone: string): boolean {
  try { new Intl.DateTimeFormat("en-GB", { timeZone: zone }); return /^[A-Za-z_]+(?:\/[A-Za-z_+-]+){0,2}$/.test(zone); } catch { return false; }
}

/** The local calendar day (YYYY-MM-DD) and minutes since local midnight in a zone, daylight saving included. */
export function localParts(ms: number, zone: string): { day: string; minutes: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(ms).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/**
 * Due when the local time has reached the chosen time and no briefing has been made for today's local date. If the host was
 * off at the chosen time, the briefing is made when it comes back the same day. It is never made twice for one day.
 */
export function briefingDue(now: number, time: string, zone: string, lastDay: string | null): { due: boolean; day: string } {
  const at = parseBriefingTime(time);
  const local = localParts(now, zone);
  return { due: at !== null && local.minutes >= at && lastDay !== local.day, day: local.day };
}

/** "today at 07:30" or "tomorrow at 07:30", for the settings line. */
export function nextBriefingLabel(now: number, time: string, zone: string, lastDay: string | null): string {
  const at = parseBriefingTime(time);
  if (at === null) return "not scheduled";
  const local = localParts(now, zone);
  if (lastDay !== local.day) return local.minutes >= at ? "now, at the next check" : `today at ${time}`;
  return `tomorrow at ${time}`;
}

