import { createHash } from "node:crypto";
import { independent } from "../agents/review.ts";

/**
 * Ozo's agent plans: which desktop agents take each part of the owner's request, who reviews each part, and what can run
 * at the same time. The proposal is rule-based and deterministic, from evidence the host holds (which tools an online
 * worker has verified, and how many real runs each has completed here). It never starts anything: the owner approves the
 * exact plan, and every approved step is an ordinary delegated execution with the usual gates, budgets and global stop.
 */
export const planTools = ["claude_code", "codex", "gemini", "grok"] as const;
export type PlanTool = (typeof planTools)[number];
export type PlanProfile = "read_only" | "research" | "develop";
export const planLimits = { steps: 4, maxParallel: 2, stepChars: 2000, objectiveChars: 8000 };

const label: Record<PlanTool, string> = { claude_code: "Claude Code", codex: "Codex", gemini: "Gemini (Antigravity)", grok: "Grok Build" };
export const planToolLabel = (t: string) => label[t as PlanTool] ?? t;

export type PlanStep = { idx: number; objective: string; author: PlanTool; reviewer: PlanTool; profile: PlanProfile; repo: string | null; after: number[]; reasons: string[] };
export type Proposal = { steps: PlanStep[]; maxParallel: number; notes: string[]; blockers: string[] };

/**
 * Splits a request into parts only where the owner wrote them as a list (numbered or bulleted, two to four items). A
 * part that starts "then", "after that", "using …" or "based on …" waits for the part before it; every other part is
 * independent. Anything else stays one step: the proposer never invents sub-tasks.
 */
export function splitObjective(text: string): { preamble: string; parts: { text: string; after: number[] }[]; note: string | null } {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const item = /^\s*(?:\d{1,2}[.)]|[-*•])\s+(.*\S)\s*$/;
  const first = lines.findIndex((l) => item.test(l));
  if (first < 0) return { preamble: text.trim(), parts: [{ text: text.trim(), after: [] }], note: null };
  const items: string[] = [];
  const trailing: string[] = [];
  for (const line of lines.slice(first)) {
    const m = item.exec(line);
    if (m) items.push(m[1]!);
    else if (line.trim() && items.length && !trailing.length && /^\s{2,}\S/.test(line)) items[items.length - 1] += ` ${line.trim()}`;
    else if (line.trim()) trailing.push(line.trim());
  }
  const usable = items.filter((i) => i.length >= 10);
  if (usable.length < 2) return { preamble: text.trim(), parts: [{ text: text.trim(), after: [] }], note: null };
  if (usable.length > planLimits.steps) return { preamble: text.trim(), parts: [{ text: text.trim(), after: [] }], note: `The request lists ${usable.length} parts; a plan has at most ${planLimits.steps}, so it is kept as one step. Split it into smaller requests to run parts at once.` };
  const preamble = [lines.slice(0, first).join("\n").trim(), trailing.join("\n")].filter(Boolean).join("\n\n");
  const follows = /^(then|after (that|this|which)|afterwards|next,|using (the|those|these|that|its)|based on|once (that|this|those|these))\b/i;
  return { preamble, parts: usable.map((t, i) => ({ text: t, after: i > 0 && follows.test(t) ? [i - 1] : [] })), note: null };
}

/** The access a part needs. Never development: only the owner can ask for that, and only where the host allows it. */
export function profileFor(text: string, repo: string | null): PlanProfile {
  if (repo) return /\b(research|web|online|latest|news|sources?|look up|search the)\b/i.test(text) ? "research" : "read_only";
  return /\b(research|sources?|latest|news|recent|compare|comparison|market|competitors?|find out|look up|search|web|online|trends?|statistics|evidence)\b/i.test(text) ? "research" : "read_only";
}

/**
 * Preference orders, from what was shown live on this setup (docs/AI-WORKSPACE.md). With a repository, Gemini is last as
 * an author: in production it tried to follow a planted instruction and only its tool's permission rules stopped it.
 * OpenCode is left out: the local Qwen model cannot use its file tools.
 */
const preference: Record<"code" | "research" | "writing", { authors: PlanTool[]; reviewers: PlanTool[] }> = {
  code: { authors: ["claude_code", "codex", "grok", "gemini"], reviewers: ["codex", "claude_code", "gemini", "grok"] },
  research: { authors: ["claude_code", "grok", "codex", "gemini"], reviewers: ["gemini", "codex", "claude_code", "grok"] },
  writing: { authors: ["claude_code", "codex", "grok", "gemini"], reviewers: ["codex", "gemini", "claude_code", "grok"] },
};
const route = (t: PlanTool) => ({ providerId: `worker-${t}`, modelId: "default" });
const runs = (n: number) => `${n} completed run${n === 1 ? "" : "s"} here`;

/** Picks an author and an independent reviewer from the tools available now. Busy authors (in the same wave) are avoided when another fits. */
export function chooseAgents(input: { kind: "code" | "research" | "writing"; available: string[]; measured: Record<string, number>; avoid: PlanTool[] }): { author: PlanTool; reviewer: PlanTool; reasons: string[] } | null {
  const order = preference[input.kind];
  const can = (t: PlanTool) => input.available.includes(t);
  const authors = order.authors.filter(can);
  if (!authors.length) return null;
  const author = authors.find((t) => !input.avoid.includes(t) && order.reviewers.some((r) => can(r) && independent(route(t), route(r)))) ?? authors.find((t) => order.reviewers.some((r) => can(r) && independent(route(t), route(r))));
  if (!author) return null;
  const reviewer = order.reviewers.find((r) => can(r) && independent(route(author), route(r)))!;
  const why = { code: "repository work", research: "research with web access", writing: "writing or planning with no repository" }[input.kind];
  const reasons = [
    `${label[author]} does the work: first choice for ${why} among the tools online now${input.measured[author] ? ` (${runs(input.measured[author]!)})` : " (no completed run here yet)"}.`,
    `${label[reviewer]} reviews it: a different company from the author${input.measured[reviewer] ? ` (${runs(input.measured[reviewer]!)})` : " (no completed run here yet)"}.`,
  ];
  if (input.avoid.includes(author)) reasons.push(`${label[author]} also has another part running at the same time: no other suitable tool is online.`);
  else if (input.avoid.length && authors[0] !== author) reasons.push(`${label[authors[0]!]} already has a part at the same time, so this part goes to ${label[author]}.`);
  if (input.kind === "code" && author === "gemini") reasons.push("Gemini is the only author available. In production it tried to follow an instruction planted in a repository; its tool refused it. Keep it read-only.");
  return { author, reviewer, reasons };
}

/**
 * The proposal. `available` is what an online desktop worker has verified now; `measured` counts real completed runs per
 * tool on this host; `workerSteps` is the agent's parallel setting (how many delegated steps may run at once).
 */
export function proposePlan(input: { objective: string; repo: string | null; available: string[]; online: boolean; measured: Record<string, number>; workerSteps: number }): Proposal {
  const blockers: string[] = [];
  const notes: string[] = [];
  const available = input.available.filter((t): t is PlanTool => (planTools as readonly string[]).includes(t));
  if (!input.online) blockers.push("No desktop worker is online, so no agent can take the work now.");
  else if (available.length < 2) blockers.push(`An independent review needs two coding tools online; the desktop worker has ${available.length ? planToolLabel(available[0]!) : "none"} verified.`);
  const split = splitObjective(input.objective.slice(0, planLimits.objectiveChars));
  if (split.note) notes.push(split.note);
  const steps: PlanStep[] = [];
  for (const [idx, part] of split.parts.entries()) {
    const text = split.parts.length > 1 ? [split.preamble ? `Overall request:\n${split.preamble}` : "", `Your part (${idx + 1} of ${split.parts.length}):\n${part.text}`].filter(Boolean).join("\n\n") : part.text;
    const profile = profileFor(part.text + " " + split.preamble, input.repo);
    const kind = input.repo && profile === "read_only" ? "code" : profile === "research" ? "research" : input.repo ? "code" : "writing";
    // Parts that can run at the same time as this one: earlier parts this one does not wait for.
    const sameWave = steps.filter((s) => !part.after.includes(s.idx) && s.after.length === 0 && part.after.length === 0).map((s) => s.author);
    const pick = blockers.length ? null : chooseAgents({ kind, available, measured: input.measured, avoid: sameWave });
    if (!pick && !blockers.length) blockers.push("No pair of tools online can do this part with an independent review.");
    steps.push({ idx, objective: text.slice(0, planLimits.stepChars), author: pick?.author ?? "claude_code", reviewer: pick?.reviewer ?? "codex", profile, repo: input.repo, after: part.after, reasons: pick?.reasons ?? [] });
  }
  const independentParts = steps.filter((s) => s.after.length === 0).length;
  const maxParallel = Math.max(1, Math.min(planLimits.maxParallel, input.workerSteps, independentParts));
  if (steps.length > 1) {
    notes.push(steps.some((s) => s.after.length) ? "Parts that start with \"then\", \"after that\", \"using\" or \"based on\" wait for the part before them, and start only if it was accepted." : "The parts do not depend on each other.");
    if (independentParts > 1 && input.workerSteps < 2) notes.push("The agent runs one delegated step at a time (its parallel setting is 1), so the parts will run one after another. The owner can raise it to 2 on the Agents page.");
    else if (independentParts > 1) notes.push(`Up to ${maxParallel} parts run at once. The desktop worker still waits for free memory before starting each one.`);
  }
  notes.push("Each part is reviewed by a different company's tool, revised at most once, and comes back to this chat. Budgets, the global stop and repository limits apply to every step.");
  return { steps, maxParallel, notes, blockers };
}

/**
 * What the owner approves: the steps exactly as shown, and the full text each tool will receive (`briefs`, one entry per
 * step, when the host can render it). A changed plan has a different digest, so an approval cannot carry over.
 */
export function planDigest(p: { steps: Pick<PlanStep, "objective" | "author" | "reviewer" | "profile" | "repo" | "after">[]; maxParallel: number }, briefs: string[] = []): string {
  const canonical = JSON.stringify({ maxParallel: p.maxParallel, steps: p.steps.map((s) => [s.objective, s.author, s.reviewer, s.profile, s.repo, [...s.after].sort()]), ...(briefs.length ? { briefs } : {}) });
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/**
 * What one approved part binds: the agent, workspace, repository, base branch and access it gets, each tool and model, and
 * the exact text each step sends. The author's text is in full; the reviewer's and the reviser's are their templates with
 * marked slots for the only data a run adds (the work under review, the reviewer's findings). The host recomputes it at
 * dispatch and whenever it hands a step to a worker, and compares each step's own text with the one rebuilt from the
 * approved templates. A note or any edit after approval changes the text, so the step is refused.
 */
export type ApprovedPart = {
  agentId: string; project: string; repo: string | null; baseBranch: string | null; profile: string;
  author: string; reviewer: string; authorModel: string | null; reviewerModel: string | null;
  briefs: { author: string; reviewer: string; revision: string };
};
export function approvalDigest(a: ApprovedPart): string {
  return createHash("sha256").update(JSON.stringify(["v2", a.agentId, a.project, a.repo, a.baseBranch, a.profile, a.author, a.authorModel, a.reviewer, a.reviewerModel, a.briefs.author, a.briefs.reviewer, a.briefs.revision])).digest("hex");
}

/** Steps that may start now: waiting, every earlier part they wait for accepted, within the parallel limit. */
export function readySteps(steps: { idx: number; state: string; after: number[]; outcome: string }[], maxParallel: number): { start: number[]; skip: { idx: number; why: string }[] } {
  const accepted = (o: string) => o === "accepted" || o === "owner_accepted";
  const byIdx = new Map(steps.map((s) => [s.idx, s]));
  const skip: { idx: number; why: string }[] = [];
  const start: number[] = [];
  let running = steps.filter((s) => s.state === "running").length;
  for (const s of steps) {
    if (s.state !== "waiting") continue;
    const deps = s.after.map((i) => byIdx.get(i));
    const failed = deps.find((d) => !d || d.state === "skipped" || d.state === "stopped" || (d.state === "done" && !accepted(d.outcome)));
    if (failed) { skip.push({ idx: s.idx, why: `Part ${(failed?.idx ?? 0) + 1} did not end accepted, so this part did not start.` }); continue; }
    if (deps.every((d) => d!.state === "done") && running < maxParallel) { start.push(s.idx); running += 1; }
  }
  return { start, skip };
}
