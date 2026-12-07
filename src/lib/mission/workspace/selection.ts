import { independent } from "../agents/review.ts";

/**
 * Automatic agent selection for plan parts: which desktop tool does the work and which reviews it.
 *
 * Every candidate pair (author, independent reviewer) gets a deterministic score made of named parts, so the owner can
 * see exactly why a pair was chosen and what came next. Nothing here is learned or random: the same inputs always give
 * the same choice. A pair is excluded, with the reason, when a tool is not verified on an online worker, when the worker
 * is refusing it now by its own admission rule, or when the agent's token budget cannot hold the pair's reservations.
 */
export const selectionTools = ["claude_code", "codex", "gemini", "grok"] as const;
export type SelectionTool = (typeof selectionTools)[number];
export type WorkKind = "code" | "research" | "writing";

const label: Record<SelectionTool, string> = { claude_code: "Claude Code", codex: "Codex", gemini: "Gemini (Antigravity)", grok: "Grok Build" };

/**
 * Declared capability, 1 (weakest) to 4, per kind of work as an author, and as a reviewer. These restate the preference
 * order recorded from live runs on this setup (docs/AI-WORKSPACE.md): Claude Code first for authoring, Codex first for
 * reviewing code, Gemini first for reviewing research. Gemini is last as a repository author because in production it
 * tried to follow an instruction planted in a repository (its tool's rules stopped it). OpenCode is not listed: the local
 * Qwen model cannot use its file tools.
 */
export const capability: Record<WorkKind, { author: Record<SelectionTool, number>; reviewer: Record<SelectionTool, number> }> = {
  code: { author: { claude_code: 4, codex: 3, grok: 2, gemini: 1 }, reviewer: { codex: 4, claude_code: 3, gemini: 2, grok: 1 } },
  research: { author: { claude_code: 4, grok: 3, codex: 2, gemini: 1 }, reviewer: { gemini: 4, codex: 3, claude_code: 2, grok: 1 } },
  writing: { author: { claude_code: 4, codex: 3, grok: 2, gemini: 1 }, reviewer: { codex: 4, gemini: 3, claude_code: 2, grok: 1 } },
};

/** The weights. A capability level is worth more than any evidence bonus, so runs here refine but never overturn it. */
export const selectionWeights = {
  authorCapability: 10,
  reviewerCapability: 5,
  /** One point per completed real run here, capped, for author and for reviewer. */
  evidencePerRun: 1,
  evidenceCap: 5,
  /** The author already has another part at the same time: avoided whenever another pair fits. */
  busy: -25,
  /** Gemini as the author of repository work (the production injection finding). */
  injectionCaution: -6,
} as const;

export type ScorePart = { name: "capability" | "evidence" | "busy" | "caution" | "budget"; points: number; why: string };
export type Candidate = { author: SelectionTool; reviewer: SelectionTool; score: number; parts: ScorePart[]; reservedTokens: number | null };
export type Exclusion = { author: SelectionTool; reviewer: SelectionTool | null; why: string };
export type Selection = { chosen: Candidate | null; runnersUp: Candidate[]; excluded: Exclusion[]; budget: { left: number | null; needed: number | null } };

export type SelectionInput = {
  kind: WorkKind;
  /** Repository work (the injection caution applies to Gemini as author). */
  repo: boolean;
  /** Tools verified on an online desktop worker now. */
  available: string[];
  /** The worker's own admission rule on what it last reported: a reason when it would refuse the tool now. */
  refusal?: (tool: string) => string | null;
  /** Completed real (non-fixture) runs per tool on this host. */
  measured: Record<string, number>;
  /** Authors of other parts that would run at the same time. */
  busy: string[];
  /** Tokens left on the agent's budget after earlier parts of this plan; null when the host cannot tell. */
  budgetLeft: number | null;
  /** The sized reservation for one step, as the agents host would request it; null when the host cannot tell. */
  estimate?: (tool: SelectionTool, role: "author" | "reviewer") => number | null;
};

const route = (t: string) => ({ providerId: `worker-${t}`, modelId: "default" });
const runs = (n: number) => `${n} completed run${n === 1 ? "" : "s"} here`;
const n = (x: number) => x.toLocaleString("en-GB");

/** Scores every pair and picks the best. Ties break on the fixed tool order (`selectionTools`), author first. */
export function selectPair(input: SelectionInput): Selection {
  const w = selectionWeights;
  const caps = capability[input.kind];
  const excluded: Exclusion[] = [];
  const usable: SelectionTool[] = [];
  for (const t of selectionTools) {
    if (!input.available.includes(t)) { excluded.push({ author: t, reviewer: null, why: `${label[t]} is not verified on an online desktop worker now.` }); continue; }
    const refused = input.refusal?.(t) ?? null;
    if (refused) { excluded.push({ author: t, reviewer: null, why: `${label[t]}: the desktop worker would refuse it now (${refused}).` }); continue; }
    usable.push(t);
  }
  const candidates: Candidate[] = [];
  let needed: number | null = null;
  for (const author of usable) {
    for (const reviewer of usable) {
      if (author === reviewer || !independent(route(author), route(reviewer))) continue;
      const a = input.estimate?.(author, "author") ?? null;
      const r = input.estimate?.(reviewer, "reviewer") ?? null;
      const reservedTokens = a !== null && r !== null ? a + r : null;
      if (reservedTokens !== null && input.budgetLeft !== null && reservedTokens > input.budgetLeft) {
        excluded.push({ author, reviewer, why: `${label[author]} with ${label[reviewer]} would reserve ${n(reservedTokens)} tokens; ${n(Math.max(0, input.budgetLeft))} are left on the agent's budget.` });
        needed = needed === null ? reservedTokens : Math.min(needed, reservedTokens);
        continue;
      }
      const parts: ScorePart[] = [];
      parts.push({ name: "capability", points: caps.author[author] * w.authorCapability + caps.reviewer[reviewer] * w.reviewerCapability,
        why: `${label[author]} as author (${caps.author[author]} of 4 for ${kindName[input.kind]}), ${label[reviewer]} as reviewer (${caps.reviewer[reviewer]} of 4)` });
      const ra = input.measured[author] ?? 0;
      const rr = input.measured[reviewer] ?? 0;
      parts.push({ name: "evidence", points: Math.min(ra, w.evidenceCap) * w.evidencePerRun + Math.min(rr, w.evidenceCap) * w.evidencePerRun,
        why: `${label[author]}: ${ra ? runs(ra) : "no completed run here yet"}; ${label[reviewer]}: ${rr ? runs(rr) : "no completed run here yet"}` });
      if (input.busy.includes(author)) parts.push({ name: "busy", points: w.busy, why: `${label[author]} already has another part at the same time` });
      if (author === "gemini" && input.repo) parts.push({ name: "caution", points: w.injectionCaution, why: "Gemini as a repository author: in production it tried to follow an instruction planted in a repository; its tool refused it" });
      parts.push({ name: "budget", points: 0, why: reservedTokens === null ? "reservation size not known here; the agents host still checks the budget at every step" : input.budgetLeft === null ? `reserves ${n(reservedTokens)} tokens; the budget left is not known here` : `reserves ${n(reservedTokens)} of ${n(input.budgetLeft)} tokens left` });
      candidates.push({ author, reviewer, score: parts.reduce((s, p) => s + p.points, 0), parts, reservedTokens });
    }
  }
  const order = (t: SelectionTool) => selectionTools.indexOf(t);
  candidates.sort((x, y) => y.score - x.score || order(x.author) - order(y.author) || order(x.reviewer) - order(y.reviewer));
  return { chosen: candidates[0] ?? null, runnersUp: candidates.slice(1, 4), excluded, budget: { left: input.budgetLeft, needed: candidates[0]?.reservedTokens ?? needed } };
}

const kindName: Record<WorkKind, string> = { code: "repository work", research: "research with web access", writing: "writing or planning" };

/** The reasons shown on the plan card for a chosen pair, in plain words. */
export function selectionReasons(kind: WorkKind, c: Candidate, runnersUp: Candidate[]): string[] {
  const out = [
    `${label[c.author]} does the work and ${label[c.reviewer]} reviews it (a different company), for ${kindName[kind]}. Score ${c.score}.`,
    ...c.parts.map((p) => `${p.name[0]!.toUpperCase()}${p.name.slice(1)}${p.points ? ` (${p.points > 0 ? "+" : ""}${p.points})` : ""}: ${p.why}.`),
  ];
  if (runnersUp.length) out.push(`Next best: ${runnersUp.map((r) => `${label[r.author]} with ${label[r.reviewer]} (${r.score})`).join("; ")}.`);
  return out;
}
