export const taskStates = ["queued", "blocked", "awaiting_approval", "running", "succeeded", "failed", "cancelled", "timed_out"] as const;
export type TaskState = (typeof taskStates)[number];

/** The only legal transitions. Everything else is refused, and a terminal state never changes. */
export const transitions: Record<TaskState, readonly TaskState[]> = {
  queued: ["running", "blocked", "awaiting_approval", "cancelled"],
  blocked: ["queued", "cancelled"],
  awaiting_approval: ["queued", "cancelled"],
  running: ["succeeded", "failed", "timed_out", "cancelled"],
  failed: ["queued"], // only through a bounded retry
  timed_out: ["queued"], // only through a bounded retry
  succeeded: [],
  cancelled: [],
};
export const canTransition = (from: TaskState, to: TaskState) => transitions[from].includes(to);
/** Final states never change. Failed and timed-out tasks are settled but may be retried within the ceiling. */
export const isFinal = (s: TaskState) => s === "succeeded" || s === "cancelled";
export const active = (s: TaskState) => s === "queued" || s === "blocked" || s === "awaiting_approval" || s === "running";

/** Hard ceiling on attempts whatever a policy says. */
export const attemptCeiling = 5;
export type RetryPolicy = { maxAttempts: number; baseDelayMs: number; maxDelayMs: number };
export const defaultRetry: RetryPolicy = { maxAttempts: 3, baseDelayMs: 30_000, maxDelayMs: 900_000 };
export function retryDecision(attempt: number, policy: RetryPolicy = defaultRetry): { retry: boolean; delayMs: number; reason: string } {
  const max = Math.max(1, Math.min(policy.maxAttempts, attemptCeiling));
  if (attempt >= max) return { retry: false, delayMs: 0, reason: `Attempt ${attempt} reached the limit of ${max}.` };
  return { retry: true, delayMs: Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1)), reason: `Retry ${attempt + 1} of ${max} after backoff.` };
}

/** Dependencies must form an acyclic graph of bounded depth and width. Returns violations. */
export function dependencyViolations(taskId: string, dependsOn: string[], edges: Map<string, string[]>, limits = { depth: 6, width: 8 }): string[] {
  const problems: string[] = [];
  if (dependsOn.length > limits.width) problems.push(`at most ${limits.width} dependencies`);
  if (new Set(dependsOn).size !== dependsOn.length) problems.push("duplicate dependency");
  if (dependsOn.includes(taskId)) problems.push("a task cannot depend on itself");
  const walk = (id: string, depth: number, seen: Set<string>): void => {
    if (depth > limits.depth) { problems.push(`dependency chain deeper than ${limits.depth}`); return; }
    for (const next of edges.get(id) ?? []) {
      if (next === taskId) { problems.push("dependency cycle"); continue; }
      if (!seen.has(next)) { seen.add(next); walk(next, depth + 1, seen); }
    }
  };
  for (const d of dependsOn) walk(d, 1, new Set([d]));
  return [...new Set(problems)];
}
