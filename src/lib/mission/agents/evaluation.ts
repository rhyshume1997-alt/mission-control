/**
 * Model evaluation laboratory. Identical tasks are run on different models and compared. Results adjust
 * routing only when the evidence is sufficient. Physical benchmarks and chargeable evaluations never run
 * without explicit approval: a plan that needs one reports `needsApproval` and nothing is started.
 */
import type { CapabilityKind } from "./template-contract.ts";

export type EvalRun = {
  taskId: string;
  kind: CapabilityKind;
  providerId: string;
  modelId: string;
  /** Fraction of the grader's checks that passed, 0 to 1. */
  correctness: number;
  testsPassed: number | null;
  testsTotal: number | null;
  wallMs: number;
  tokens: number | null;
  peakMemoryBytes: number | null;
  toolCalls: number | null;
  toolCallFailures: number | null;
  humanCorrections: number;
  costUsd: number | null;
};
export type EvalSummary = {
  modelKey: string;
  kind: CapabilityKind;
  runs: number;
  correctness: number;
  testPassRate: number | null;
  medianWallMs: number;
  meanTokens: number | null;
  peakMemoryBytes: number | null;
  toolReliability: number | null;
  correctionsPerRun: number;
  totalCostUsd: number | null;
  score: number;
};

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : 0; };
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
export const minRunsForRouting = 3;

export function summariseRuns(runs: EvalRun[]): EvalSummary[] {
  const groups = new Map<string, EvalRun[]>();
  for (const r of runs) {
    if (!(r.correctness >= 0 && r.correctness <= 1) || r.wallMs < 0 || r.humanCorrections < 0) throw new Error("invalid evaluation run");
    const key = `${r.providerId}/${r.modelId}|${r.kind}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups].map(([key, g]) => {
    const tests = g.filter((r) => r.testsTotal);
    const tools = g.filter((r) => r.toolCalls);
    const costs = g.map((r) => r.costUsd);
    const testPassRate = tests.length ? tests.reduce((n, r) => n + (r.testsPassed ?? 0), 0) / tests.reduce((n, r) => n + (r.testsTotal ?? 0), 0) : null;
    const toolReliability = tools.length ? 1 - tools.reduce((n, r) => n + (r.toolCallFailures ?? 0), 0) / tools.reduce((n, r) => n + (r.toolCalls ?? 0), 0) : null;
    const correctionsPerRun = g.reduce((n, r) => n + r.humanCorrections, 0) / g.length;
    const correctness = g.reduce((n, r) => n + r.correctness, 0) / g.length;
    // Quality dominates. Speed and cost are deliberately not in the score so a fast wrong answer never wins.
    const score = Math.round((0.5 * correctness + 0.25 * (testPassRate ?? correctness) + 0.15 * (toolReliability ?? correctness) + 0.1 * Math.max(0, 1 - correctionsPerRun / 5)) * 1000) / 10;
    const [modelKey, kind] = key.split("|") as [string, CapabilityKind];
    return {
      modelKey, kind, runs: g.length, correctness, testPassRate, medianWallMs: median(g.map((r) => r.wallMs)), meanTokens: mean(g.filter((r) => r.tokens !== null).map((r) => r.tokens!)),
      peakMemoryBytes: g.some((r) => r.peakMemoryBytes !== null) ? Math.max(...g.map((r) => r.peakMemoryBytes ?? 0)) : null,
      toolReliability, correctionsPerRun, totalCostUsd: costs.some((c) => c === null) ? null : costs.reduce<number>((n, c) => n + (c ?? 0), 0), score,
    };
  }).sort((a, b) => a.kind.localeCompare(b.kind) || b.score - a.score || a.modelKey.localeCompare(b.modelKey));
}

/** Compare models on the same task ids only, so differing task difficulty cannot skew the result. */
export function commonTaskRuns(runs: EvalRun[]): EvalRun[] {
  const modelsByTask = new Map<string, Set<string>>();
  for (const r of runs) modelsByTask.set(r.taskId, (modelsByTask.get(r.taskId) ?? new Set()).add(`${r.providerId}/${r.modelId}`));
  const all = new Set(runs.map((r) => `${r.providerId}/${r.modelId}`));
  return runs.filter((r) => modelsByTask.get(r.taskId)!.size === all.size);
}

export type Adjustment = { modelKey: string; kind: CapabilityKind; points: number; runs: number; reason: string };
/**
 * Routing adjustments in [-10, +10], produced only when a model has enough runs on tasks every compared
 * model attempted. The adjustment is relative to the group mean score, so one model alone moves nothing.
 */
export function routingAdjustments(runs: EvalRun[]): { adjustments: Adjustment[]; insufficient: string[] } {
  const common = summariseRuns(commonTaskRuns(runs));
  const adjustments: Adjustment[] = [];
  const insufficient: string[] = [];
  for (const kind of [...new Set(common.map((s) => s.kind))]) {
    const group = common.filter((s) => s.kind === kind);
    const mine = group.filter((s) => s.runs >= minRunsForRouting);
    for (const s of group.filter((x) => x.runs < minRunsForRouting)) insufficient.push(`${s.modelKey} (${kind}): ${s.runs} run(s), ${minRunsForRouting} needed`);
    if (mine.length < 2) { if (group.length) insufficient.push(`${kind}: fewer than two models have enough comparable runs`); continue; }
    const avg = mine.reduce((n, s) => n + s.score, 0) / mine.length;
    for (const s of mine) adjustments.push({ modelKey: s.modelKey, kind, points: Math.max(-10, Math.min(10, Math.round((s.score - avg) / 2))), runs: s.runs, reason: `Score ${s.score} against a group mean of ${avg.toFixed(1)} over comparable tasks.` });
  }
  return { adjustments, insufficient: [...new Set(insufficient)] };
}

export type EvalPlan = { startsWork: false; needsApproval: string[]; models: string[]; tasks: number };
export function planEvaluation(models: { id: string; chargeable: boolean }[], tasks: number, physicalBenchmark: boolean): EvalPlan {
  const needs: string[] = [];
  if (models.some((m) => m.chargeable)) needs.push("approve_chargeable_evaluation");
  if (physicalBenchmark) needs.push("approve_physical_benchmark");
  return { startsWork: false, needsApproval: needs, models: models.map((m) => m.id), tasks };
}
