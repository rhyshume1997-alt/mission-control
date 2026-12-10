/**
 * Ozo's agent recommendations. Deterministic and advisory: each item cites the recorded facts it came from,
 * says what the owner could do, and never starts, approves or changes anything.
 */
export type RecInput = {
  now: number;
  gates: { register: boolean; schedule: boolean; execute: boolean };
  stopEngaged: boolean;
  mode: string;
  tasks: { id: string; title: string; state: string; note: string; createdAt: number }[];
  runs: { id: string; review: string; finishedAt: number }[];
  budgets: { id: string; dimension: string; limit: number; remaining: number }[];
  approvals: { id: string; state: string; action: string }[];
  agents: { id: string; status: string }[];
};
export type Recommendation = { id: string; severity: "info" | "attention"; text: string; evidence: string[]; advisory: true };

const day = 86_400_000;
export function agentRecommendations(i: RecInput): Recommendation[] {
  const out: Recommendation[] = [];
  const add = (id: string, severity: Recommendation["severity"], text: string, evidence: string[]) => out.push({ id, severity, text, evidence, advisory: true });
  if (i.stopEngaged) add("stop", "attention", "Global stop is engaged, so no agent work can start. Release it when you are ready.", ["Global stop is engaged."]);
  const pending = i.approvals.filter((a) => a.state === "pending");
  if (pending.length) add("approvals", "attention", `${pending.length} approval${pending.length === 1 ? " is" : "s are"} waiting for you. Approvals are single use and expire.`, pending.map((a) => `${a.id}: ${a.action.replaceAll("_", " ")}`));
  const unreviewed = i.runs.filter((r) => r.review === "pending");
  if (unreviewed.length) add("review", "attention", `${unreviewed.length} output${unreviewed.length === 1 ? " is" : "s are"} waiting for review. Reviewing builds the record used to compare models.`, unreviewed.slice(0, 5).map((r) => r.id));
  const budgetBlocked = i.tasks.filter((t) => t.state === "blocked" && /budget/i.test(t.note));
  if (budgetBlocked.length) add("budget", "attention", `${budgetBlocked.length} task${budgetBlocked.length === 1 ? " is" : "s are"} blocked because no budget is approved or it is used up. Only you can approve a budget.`, budgetBlocked.slice(0, 5).map((t) => `${t.title}: ${t.note}`));
  const failed = i.tasks.filter((t) => (t.state === "failed" || t.state === "timed_out") && i.now - t.createdAt < day);
  if (failed.length) add("failures", "attention", `${failed.length} task${failed.length === 1 ? "" : "s"} failed or timed out in the last day. Check the notes before retrying.`, failed.slice(0, 5).map((t) => `${t.title}: ${t.note || t.state}`));
  const waiting = i.tasks.filter((t) => t.state === "queued").length;
  if (waiting && !i.gates.execute && !i.stopEngaged) add("execute-closed", "info", `${waiting} task${waiting === 1 ? " is" : "s are"} queued, but running tasks is switched off.`, ["Run tasks gate is closed."]);
  if (waiting && i.gates.execute && !i.stopEngaged && ["gaming", "editing", "maintenance"].includes(i.mode)) add("mode", "info", `Work is queued while ${i.mode} mode is active. Switching to overnight or AI development mode would let it run.`, [`Operating mode is ${i.mode}.`]);
  const low = i.budgets.filter((b) => b.limit > 0 && b.remaining / b.limit < 0.1);
  if (low.length) add("budget-low", "info", "A budget is nearly used up.", low.map((b) => `${b.id} ${b.dimension}: ${b.remaining} of ${b.limit} left`));
  if (!i.agents.length) add("no-agents", "info", "No agent is registered. The template library lists the available roles, all inactive until you register one.", ["0 agents registered."]);
  return out;
}

/**
 * Ozo's agent watch: a read-only digest of recorded agent activity. Task titles, notes and names can contain text written by
 * a model or pasted by the owner, so the watch quotes them as untrusted data and never acts on them.
 */
export type WatchInput = {
  now: number;
  agents: { id: string; status: string; name: string }[];
  displayNames: Record<string, string>;
  tasks: { id: string; agentId: string; title: string; state: string; note: string; createdAt: number }[];
  runs: { taskId: string; finishedAt: number }[];
  budgets: { id: string; dimension: string; limit: number; remaining: number }[];
  approvals: { id: string; taskId: string; state: string; action: string }[];
  proposedMemories: Record<string, number>;
};
export type WatchRow = { agentId: string; name: string; status: string; runs24h: number; lastRunAt: number | null; failures24h: number; blocked: number; waitingLong: number; approvals: number; proposals: number; notes: string[] };
export type AgentWatch = { rows: WatchRow[]; budgetsNearLimit: string[]; untrusted: true };

/** A queued task older than this is reported as waiting a long time. */
export const watchWaitingMs = 60 * 60_000;
export function agentWatch(i: WatchInput): AgentWatch {
  const taskAgent = new Map(i.tasks.map((t) => [t.id, t.agentId]));
  const rows = i.agents.filter((a) => a.status !== "retired").map((a): WatchRow => {
    const tasks = i.tasks.filter((t) => t.agentId === a.id);
    const runs = i.runs.filter((r) => taskAgent.get(r.taskId) === a.id);
    const failed = tasks.filter((t) => (t.state === "failed" || t.state === "timed_out") && i.now - t.createdAt < day);
    const blocked = tasks.filter((t) => t.state === "blocked");
    const waiting = tasks.filter((t) => t.state === "queued" && i.now - t.createdAt > watchWaitingMs);
    const ids = new Set(tasks.map((t) => t.id));
    const approvals = i.approvals.filter((p) => p.state === "pending" && ids.has(p.taskId)).length;
    return {
      agentId: a.id, name: (i.displayNames[a.id] ?? a.name).slice(0, 40), status: a.status,
      runs24h: runs.filter((r) => i.now - r.finishedAt < day).length,
      lastRunAt: runs.reduce<number | null>((m, r) => (m === null || r.finishedAt > m ? r.finishedAt : m), null),
      failures24h: failed.length, blocked: blocked.length, waitingLong: waiting.length, approvals,
      proposals: i.proposedMemories[a.id] ?? 0,
      notes: [...failed, ...blocked, ...waiting].slice(0, 3).map((t) => `${t.state.replaceAll("_", " ")}: ${t.title.slice(0, 80)}${t.note ? ` (${t.note.slice(0, 120)})` : ""}`),
    };
  });
  const budgetsNearLimit = i.budgets.filter((b) => b.limit > 0 && b.remaining / b.limit < 0.2).map((b) => `${b.id} ${b.dimension}: ${b.remaining} of ${b.limit} left`);
  return { rows, budgetsNearLimit, untrusted: true };
}

/**
 * A compact plain-text digest of the agent watch for Ozo. Built by the host from its own records, never from the browser, and
 * handed to the model as untrusted data: it reports state and cannot ask Ozo to do anything.
 */
export function activityDigest(w: AgentWatch, now: number, maxBytes = 2000): string {
  const ago = (t: number | null) => (t === null ? "never" : `${Math.max(0, Math.round((now - t) / 60_000))} min ago`);
  const lines = [
    `Agents: ${w.rows.length}. Runs in the last 24 h: ${w.rows.reduce((n, r) => n + r.runs24h, 0)}. Failures: ${w.rows.reduce((n, r) => n + r.failures24h, 0)}. Pending approvals: ${w.rows.reduce((n, r) => n + r.approvals, 0)}.`,
    ...w.rows.map((r) => `- ${r.name} (${r.status}): ${r.runs24h} runs, last ${ago(r.lastRunAt)}; ${r.failures24h} failed, ${r.blocked} blocked, ${r.waitingLong} waiting long, ${r.approvals} approvals, ${r.proposals} memory proposals${r.notes.length ? `; ${r.notes.join(" | ")}` : ""}`),
    ...(w.budgetsNearLimit.length ? [`Budgets near their limit: ${w.budgetsNearLimit.join("; ")}`] : []),
  ];
  let out = "";
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line;
    if (new TextEncoder().encode(next).length > maxBytes) return `${out}\n(more agents omitted)`;
    out = next;
  }
  return out;
}
