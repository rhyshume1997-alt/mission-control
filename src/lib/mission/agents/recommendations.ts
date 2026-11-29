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
