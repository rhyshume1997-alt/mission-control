import type { ExecutorId, JobProfile } from "../workers/protocol.ts";

/**
 * Token reservations for delegated desktop-worker steps, sized by the task instead of one fixed figure.
 *
 * This only decides how much a step asks to reserve. Every hard safeguard stays in the agents store: the approved
 * limit, the atomic reservation at claim time (refused when reserved + spent + amount would pass the limit), unknown
 * usage charged as the whole reservation, overruns recorded and charged as far as the limit allows, and the global stop.
 *
 * Three figures are kept apart: what a run MEASURED (the provider's reported tokens, stored on the run), what this
 * ESTIMATES before it runs, and what was RESERVED (the estimate after rounding and clamping, held against the budget).
 * Every estimate carries a plain-English basis so the owner can see where the number came from.
 */
export type StepRole = "author" | "reviewer" | "revision";
export type MeasuredRun = { tokens: number; role: StepRole; profile: JobProfile | null };
export type ReservationInput = {
  tool: ExecutorId;
  role: StepRole;
  profile: JobProfile;
  /** True when a repository is attached (the tool reads code as well as the brief). */
  repo: boolean;
  /** Characters in the prompt or brief this step is given. */
  promptChars: number;
  /** Recent measured runs for this tool, newest first. Runs whose usage was unknown must not be included. */
  history?: MeasuredRun[];
};
export type Reservation = { tokens: number; source: "measured" | "default"; basis: string };

export const reservationLimits = {
  /** No step reserves less than this, whatever its history says. */
  floor: 8_000,
  /** The old fixed reservation. No estimate may exceed it. */
  ceiling: 200_000,
  /** How many recent measured runs are considered. */
  window: 20,
  /** Fewer measured runs than this and the default is used instead. */
  minSamples: 3,
  percentile: 0.9,
  /** Safety margin over the measured percentile. */
  margin: 1.25,
  /** Estimates are rounded up to this. */
  step: 1_000,
} as const;

/**
 * Defaults for an author step with read-only access and a repository attached, before any history exists. Set from
 * the production runs recorded in docs/AI-WORKSPACE.md (a Codex review reads about 115,000 tokens; Grok answered a
 * read-only repository question in about 21,000; OpenCode with local Qwen reviewed in about 2,500).
 */
export const defaultBase: Record<ExecutorId, number> = { claude_code: 50_000, codex: 110_000, gemini: 50_000, grok: 40_000, chatgpt: 40_000, opencode: 10_000, ollama: 6_000 };
/** Research searches and reads web pages; development reads, edits and runs checks. Both cost more than reading. */
export const profileFactor: Record<JobProfile, number> = { read_only: 1, research: 1.8, develop: 1.5 };
/** A revision rereads the brief, its previous work and the findings, so it costs a little more than the first draft. */
export const roleFactor: Record<StepRole, number> = { author: 1, reviewer: 1, revision: 1.2 };
/** With no repository there is no code to read. */
export const noRepoFactor = 0.8;
/** The prompt is counted at three characters a token (as elsewhere), and reread on about four turns of an agent's loop. */
export const promptRereads = 4;

const toolName: Record<ExecutorId, string> = { claude_code: "Claude Code", codex: "Codex", gemini: "Gemini", grok: "Grok", chatgpt: "ChatGPT", opencode: "OpenCode", ollama: "Ollama" };
const profileName: Record<JobProfile, string> = { read_only: "read-only", research: "research", develop: "develop" };
const n = (x: number) => x.toLocaleString("en-GB");

/** The role of a chain step, from the title the review chain gives it ("Review work: …", "Revision 1: …"). */
export function stepRole(title: string): StepRole {
  if (/^Review (work|revision \d+):/.test(title)) return "reviewer";
  if (/^Revision \d+:/.test(title)) return "revision";
  return "author";
}

/** Nearest-rank percentile (p between 0 and 1) of a non-empty list. */
export function percentile(values: number[], p: number): number {
  if (!values.length) throw new Error("percentile of an empty list");
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

function clamp(raw: number): { tokens: number; note: string } {
  const { floor, ceiling, step } = reservationLimits;
  // Rounded to whole tokens first, so floating-point noise in the factors never adds a whole step.
  const rounded = Math.ceil(Math.round(raw) / step) * step;
  if (rounded < floor) return { tokens: floor, note: `; raised to the ${n(floor)} floor` };
  if (rounded > ceiling) return { tokens: ceiling, note: `; capped at the ${n(ceiling)} ceiling` };
  return { tokens: rounded, note: "" };
}

/**
 * How many tokens a step should reserve. With enough measured history for this tool and role (the same access profile
 * preferred), the 90th percentile of the most recent runs plus a 25% margin; otherwise a default from the tool, role,
 * access, repository and prompt size. Always clamped to the floor and ceiling.
 */
export function estimateReservation(input: ReservationInput): Reservation {
  const { window, minSamples, margin } = reservationLimits;
  const sameRole = (input.history ?? []).filter((r) => r.role === input.role && Number.isFinite(r.tokens) && r.tokens >= 0);
  const sameProfile = sameRole.filter((r) => r.profile === input.profile);
  const pool = sameProfile.length >= minSamples ? { runs: sameProfile, label: `, ${profileName[input.profile]}` } : sameRole.length >= minSamples ? { runs: sameRole, label: ", any access" } : null;
  const who = `${toolName[input.tool]} ${input.role}`;
  if (pool) {
    const runs = pool.runs.slice(0, window).map((r) => r.tokens);
    const p90 = percentile(runs, reservationLimits.percentile);
    const c = clamp(p90 * margin);
    return { tokens: c.tokens, source: "measured", basis: `measured: 90th percentile of the last ${runs.length} ${who} runs${pool.label} was ${n(p90)} tokens, plus ${Math.round((margin - 1) * 100)}% margin${c.note}` };
  }
  const chars = Math.max(0, Math.floor(input.promptChars));
  const prompt = Math.ceil(chars / 3) * promptRereads;
  const base = defaultBase[input.tool] * profileFactor[input.profile] * roleFactor[input.role] * (input.repo ? 1 : noRepoFactor);
  const c = clamp(base + prompt);
  const history = sameRole.length ? ` (only ${sameRole.length} measured run${sameRole.length === 1 ? "" : "s"} so far)` : "";
  return { tokens: c.tokens, source: "default", basis: `default for ${who}, ${profileName[input.profile]}, ${input.repo ? "with a repository" : "no repository"}, ${n(chars)}-character prompt${history}${c.note}` };
}
