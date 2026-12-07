import { createHash } from "node:crypto";
import { selectPair, selectionReasons, type Candidate, type Exclusion, type WorkKind } from "./selection.ts";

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

/** How a part's pair was chosen: Ozo's score with its parts and the runners-up, or the owner's own choice and reason. */
export type StepSelection = { by: "ozo"; kind: WorkKind; score: number; parts: Candidate["parts"]; runnersUp: { author: string; reviewer: string; score: number }[]; excluded: Exclusion[]; reservedTokens: number | null; budgetLeft: number | null } | { by: "owner"; reason: string };
export type PlanStep = { idx: number; objective: string; author: PlanTool; reviewer: PlanTool; profile: PlanProfile; repo: string | null; after: number[]; reasons: string[]; selection?: StepSelection | null };
export type Proposal = { steps: PlanStep[]; maxParallel: number; notes: string[]; blockers: string[] };

type Part = { text: string; after: number[]; why: string[] };
/** A part that names "part N" or "step N" of an earlier part waits for it, and says so. */
function withReferences(parts: Part[]): Part[] {
  return parts.map((p, i) => {
    const after = new Set(p.after);
    const why = [...p.why];
    for (const m of p.text.matchAll(/\b(?:part|step)\s+([1-9])\b/gi)) {
      const ref = Number(m[1]) - 1;
      if (ref < i && !after.has(ref)) { after.add(ref); why.push(`Waits for part ${ref + 1}: it names "${m[0]}".`); }
    }
    return { text: p.text, after: [...after].sort((a, b) => a - b), why };
  });
}

/**
 * Prose written as a sequence ("research X, then write Y"; "… . After that, …"; "… and then …") becomes parts that run
 * in order. Only a "then" that follows punctuation, or "and then" / "after that", splits, so "if it fails then …" stays
 * whole. Every piece must be at least ten characters, and there are at most four.
 */
function splitProse(text: string): Part[] | null {
  const pieces = text.trim().split(/(?:[,;.]\s+(?:and\s+)?then,?\s+|\s+and then,?\s+|[,;.]\s+after (?:that|this),?\s+)/i).map((s) => s.trim()).filter(Boolean);
  if (pieces.length < 2 || pieces.length > planLimits.steps || pieces.some((p) => p.length < 10)) return null;
  return pieces.map((p, i) => ({ text: p.replace(/^\w/, (c) => c.toUpperCase()), after: i > 0 ? [i - 1] : [], why: i > 0 ? [`Waits for part ${i}: you wrote it as the next step ("then").`] : [] }));
}

/**
 * Splits a request into parts where the owner wrote them as a list (numbered or bulleted, two to four items) or as a
 * sequence in prose. In a list, a part that starts "then", "after that", "using …" or "based on …" waits for the part
 * before it; in prose every part waits for the one before. A part that names "part N" waits for that part. Anything else
 * stays one step: the proposer never invents sub-tasks, and the parts are the owner's own words.
 */
export function splitObjective(text: string): { preamble: string; parts: Part[]; note: string | null } {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const item = /^\s*(?:\d{1,2}[.)]|[-*•])\s+(.*\S)\s*$/;
  const first = lines.findIndex((l) => item.test(l));
  const whole = (note: string | null = null) => ({ preamble: text.trim(), parts: [{ text: text.trim(), after: [] as number[], why: [] as string[] }], note });
  if (first < 0) {
    const prose = splitProse(text);
    return prose ? { preamble: "", parts: withReferences(prose), note: null } : whole();
  }
  const items: string[] = [];
  const trailing: string[] = [];
  for (const line of lines.slice(first)) {
    const m = item.exec(line);
    if (m) items.push(m[1]!);
    else if (line.trim() && items.length && !trailing.length && /^\s{2,}\S/.test(line)) items[items.length - 1] += ` ${line.trim()}`;
    else if (line.trim()) trailing.push(line.trim());
  }
  const usable = items.filter((i) => i.length >= 10);
  if (usable.length < 2) return whole();
  if (usable.length > planLimits.steps) return whole(`The request lists ${usable.length} parts; a plan has at most ${planLimits.steps}, so it is kept as one step. Split it into smaller requests to run parts at once.`);
  const preamble = [lines.slice(0, first).join("\n").trim(), trailing.join("\n")].filter(Boolean).join("\n\n");
  const follows = /^(then|after (that|this|which)|afterwards|next,|using (the|those|these|that|its)|based on|once (that|this|those|these))\b/i;
  return { preamble, parts: withReferences(usable.map((t, i) => {
    const waits = i > 0 && follows.test(t);
    return { text: t, after: waits ? [i - 1] : [], why: waits ? [`Waits for part ${i}: it starts "${(follows.exec(t)?.[0] ?? "").toLowerCase()}".`] : [] };
  })), note: null };
}

/** The access a part needs. Never development: only the owner can ask for that, and only where the host allows it. */
export function profileFor(text: string, repo: string | null): PlanProfile {
  if (repo) return /\b(research|web|online|latest|news|sources?|look up|search the)\b/i.test(text) ? "research" : "read_only";
  return /\b(research|sources?|latest|news|recent|compare|comparison|market|competitors?|find out|look up|search|web|online|trends?|statistics|evidence)\b/i.test(text) ? "research" : "read_only";
}

/** The kind of work a part is, for capability: repository work, research, or writing and planning. */
export function kindOf(profile: PlanProfile, repo: string | null): WorkKind {
  return repo && profile === "read_only" ? "code" : profile === "research" ? "research" : repo ? "code" : "writing";
}

/**
 * Picks an author and an independent reviewer from the tools available now (see `selection.ts` for the score). Kept as
 * the simple entry point: no budget or refusal information, so only capability, evidence, busy tools and the caution
 * count.
 */
export function chooseAgents(input: { kind: WorkKind; available: string[]; measured: Record<string, number>; avoid: PlanTool[] }): { author: PlanTool; reviewer: PlanTool; reasons: string[] } | null {
  const sel = selectPair({ kind: input.kind, repo: input.kind === "code", available: input.available, measured: input.measured, busy: input.avoid, budgetLeft: null });
  if (!sel.chosen) return null;
  return { author: sel.chosen.author, reviewer: sel.chosen.reviewer, reasons: selectionReasons(input.kind, sel.chosen, sel.runnersUp) };
}

export type ProposalInput = {
  objective: string; repo: string | null; available: string[]; online: boolean; measured: Record<string, number>; workerSteps: number;
  /** The worker's own admission rule: a reason when it would refuse the tool now. */
  refusal?: (tool: string) => string | null;
  /** Tokens left on the agent's budget now; null when the host cannot tell. */
  budgetLeft?: number | null;
  /** The sized reservation for one step, as the agents host would request it. */
  estimate?: (tool: PlanTool, role: "author" | "reviewer", profile: PlanProfile, repo: string | null, promptChars: number) => number | null;
};

/**
 * The proposal. `available` is what an online desktop worker has verified now; `measured` counts real completed runs per
 * tool on this host; `workerSteps` is the agent's parallel setting (how many delegated steps may run at once). Each part's
 * pair is scored (`selection.ts`); a part's budget fit counts what the earlier parts of this plan would reserve.
 */
export function proposePlan(input: ProposalInput): Proposal {
  const blockers: string[] = [];
  const notes: string[] = [];
  const available = input.available.filter((t): t is PlanTool => (planTools as readonly string[]).includes(t));
  if (!input.online) blockers.push("No desktop worker is online, so no agent can take the work now.");
  else if (available.length < 2) blockers.push(`An independent review needs two coding tools online; the desktop worker has ${available.length ? planToolLabel(available[0]!) : "none"} verified.`);
  const split = splitObjective(input.objective.slice(0, planLimits.objectiveChars));
  if (split.note) notes.push(split.note);
  const steps: PlanStep[] = [];
  let left = input.budgetLeft ?? null;
  for (const [idx, part] of split.parts.entries()) {
    const text = split.parts.length > 1 ? [split.preamble ? `Overall request:\n${split.preamble}` : "", `Your part (${idx + 1} of ${split.parts.length}):\n${part.text}`].filter(Boolean).join("\n\n") : part.text;
    const profile = profileFor(part.text + " " + split.preamble, input.repo);
    const kind = kindOf(profile, input.repo);
    // Parts that can run at the same time as this one: earlier parts this one does not wait for.
    const sameWave = steps.filter((s) => !part.after.includes(s.idx) && s.after.length === 0 && part.after.length === 0).map((s) => s.author);
    const objective = text.slice(0, planLimits.stepChars);
    const sel = blockers.length ? null : selectPair({
      kind, repo: input.repo !== null, available, refusal: input.refusal, measured: input.measured, busy: sameWave, budgetLeft: left,
      estimate: input.estimate ? (tool, role) => input.estimate!(tool, role, profile, input.repo, objective.length) : undefined,
    });
    if (sel && !sel.chosen && !blockers.length) {
      const budget = sel.excluded.find((e) => e.reviewer !== null);
      blockers.push(budget && left !== null
        ? `Part ${idx + 1}: no pair of tools fits the agent's token budget (${(sel.budget.needed ?? 0).toLocaleString("en-GB")} tokens needed at least, ${Math.max(0, left).toLocaleString("en-GB")} left after the parts before it). Raise the budget on the Agents page or shorten the request.`
        : `Part ${idx + 1}: no pair of tools online can do this part with an independent review.`);
    }
    const c = sel?.chosen ?? null;
    if (c && left !== null && c.reservedTokens !== null) left -= c.reservedTokens;
    steps.push({
      idx, objective, author: c?.author ?? "claude_code", reviewer: c?.reviewer ?? "codex", profile, repo: input.repo, after: part.after,
      reasons: c ? [...selectionReasons(kind, c, sel!.runnersUp), ...part.why] : [...part.why],
      selection: c ? { by: "ozo", kind, score: c.score, parts: c.parts, runnersUp: sel!.runnersUp.map((r) => ({ author: r.author, reviewer: r.reviewer, score: r.score })), excluded: sel!.excluded, reservedTokens: c.reservedTokens, budgetLeft: sel!.budget.left } : null,
    });
  }
  const independentParts = steps.filter((s) => s.after.length === 0).length;
  const maxParallel = Math.max(1, Math.min(planLimits.maxParallel, input.workerSteps, independentParts));
  if (steps.length > 1) {
    notes.push(steps.some((s) => s.after.length) ? "A part that waits for another starts only once that part was accepted. Each part says why it waits." : "The parts do not depend on each other.");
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
