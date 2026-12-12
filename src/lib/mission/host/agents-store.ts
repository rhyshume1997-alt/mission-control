import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { writeAudit, type SessionUser } from "./auth.ts";
import { templateById } from "../agents/templates.ts";
import { emptyPolicy, untrustedText, type Policy } from "../agents/policy.ts";
import { canTransition, dependencyViolations, retryDecision, type TaskState } from "../agents/task-state.ts";
import { modeIds, type ModeId } from "../agents/modes.ts";
import { providerSchema } from "../agents/providers.ts";

export const agentLimits = { agents: 64, queuedTasks: 500, tasks: 5000, events: 20_000, runs: 5000, outputChars: 20_000, titleChars: 120, inputChars: 40_000, runningTotal: 2, runningPerAgent: 1, approvalTtlMs: 15 * 60_000, leaseMs: 60_000, parallelTokenMargin: 0.5 };
export const gateNames = ["register", "schedule", "execute"] as const;
export type AgentGates = Record<(typeof gateNames)[number], boolean>;
export const dimensions = ["tokens", "api_usd_micro", "runtime_seconds"] as const;
export type Dimension = (typeof dimensions)[number];
export type BudgetRequest = Partial<Record<Dimension, number>>;

export class AgentsError extends Error {
  readonly status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}
// Raised by delegation before it creates a task.
export class DelegationGateClosed extends AgentsError {
  constructor() {
    super(403, "gate_closed");
  }
}

const fail = (status: number, code: string): never => {
  throw new AgentsError(status, code);
};

export const gatesSchema = z.strictObject({ register: z.boolean(), schedule: z.boolean(), execute: z.boolean() });
export const budgetRequest = z.strictObject({
  tokens: z.number().int().min(0).max(10_000_000).optional(),
  api_usd_micro: z.number().int().min(0).max(100_000_000).optional(),
  runtime_seconds: z.number().int().min(0).max(86_400).optional(),
});
export const taskInput = z.strictObject({
  agentId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,39}$/),
  title: z.string().min(3).max(agentLimits.titleChars),
  input: z.string().max(agentLimits.inputChars),
  priority: z.number().int().min(0).max(9).default(5),
  dependsOn: z.array(z.string().max(60)).max(8).default([]),
  runAfter: z.number().int().min(0).optional(),
  timeoutMs: z.number().int().min(1000).max(3_600_000).default(120_000),
  maxAttempts: z.number().int().min(1).max(5).default(3),
  baseDelayMs: z.number().int().min(100).max(600_000).default(5000),
  budgetId: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/),
  budget: budgetRequest,
  /** The recommendation this task was created from. It is evidence only, never authorisation. */
  route: z.strictObject({ providerId: z.string().max(60), modelId: z.string().max(120) }),
  /** Workflow parameters (sites, repository, workspace). Validated against the workflow before they reach here. */
  params: z.record(z.string(), z.unknown()).default({}),
});
export type TaskInput = z.infer<typeof taskInput>;
export const registerInput = z.strictObject({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,39}$/), templateId: z.string().max(60), name: z.string().min(3).max(60) });

export type TaskRow = {
  id: string; agentId: string; title: string; input: string; kind: string; priority: number; state: TaskState; note: string;
  attempt: number; maxAttempts: number; baseDelayMs: number; timeoutMs: number; runAfter: number; budgetId: string;
  budgetRequest: BudgetRequest; route: { providerId: string; modelId: string }; params: Record<string, unknown>; startedAt: number | null; finishedAt: number | null; createdAt: number; dependsOn: string[];
  /** Who created the task: an operator email, or "scheduler" for scheduled work. */
  createdBy: string;
};

/** The owner's global cap on cloud spending. Every cloud run reserves against it as well as its own budget. */
export const cloudCapBudget = "cloud-cap";
export const isCloudRoute = (providerId: string) => providerId.startsWith("cloud-");
/** Routes that spend tokens: the desktop worker's tools and the cloud APIs. Each run needs a positive token reservation. */
export const tokenConsuming = (providerId: string) => providerId.startsWith("worker-") || isCloudRoute(providerId);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** Persistence and transactional rules for agents, the task queue, budgets, approvals, stop, recovery and audit. */
/**
 * How many approvals still stand between this task's current attempt and its release, besides the one being granted. Every
 * other live pending request counts, even for the same action (each was asked for, so each is decided). One that expired
 * unanswered counts until a grant for its action replaces it; only a grant still in date (or already used) replaces one.
 * A grant that has itself gone out of date counts like an unanswered one: a task is released only on approvals that are
 * all in date at that moment. Records from an earlier attempt never count.
 * A denied one never counts here, because a denial cancels the task. Shared by the Agents page and the companion.
 */
export function blockingApprovals(db: DatabaseSync, taskId: string, exceptId: string, attempt: number, now: number): number {
  const rows = (db.prepare("select id, action, digest, state, expires_at from agent_approvals where task_id = ?").all(taskId) as { id: string; action: string; digest: string; state: string; expires_at: number }[])
    .filter((a) => a.id !== exceptId || a.state === "granted").filter((a) => a.digest === sha(`${taskId}|${a.action}|${attempt}`));
  const lapsed = (a: { state: string; expires_at: number }) => a.state === "expired" || ((a.state === "pending" || a.state === "granted") && a.expires_at < now);
  const live = rows.filter((a) => a.id !== exceptId && a.state === "pending" && !lapsed(a)).length;
  const granted = new Set(rows.filter((a) => a.id === exceptId || a.state === "used" || (a.state === "granted" && a.expires_at >= now)).map((a) => a.action));
  const unreplaced = new Set(rows.filter((a) => a.id !== exceptId && lapsed(a) && !granted.has(a.action)).map((a) => a.action)).size;
  return live + unreplaced;
}

export function createAgentsStore(db: DatabaseSync, clock: () => number = Date.now) {
  let depth = 0;
  /**
   * Re-entrant: a nested call joins the outer transaction, so a caller can make several store changes atomic. A
   * transaction another module opened on this connection is joined too (plan dispatch creates a chain inside its own).
   */
  function tx<T>(body: () => T): T {
    if (depth > 0 || db.isTransaction) return body();
    db.exec("begin immediate");
    depth += 1;
    try {
      const result = body();
      db.exec("commit");
      return result;
    } catch (error) {
      try { db.exec("rollback"); } catch { /* already rolled back */ }
      throw error;
    } finally {
      depth -= 1;
    }
  }
  const event = (taskId: string, kind: string, detail: string) => {
    db.prepare("insert into agent_events(task_id,at,kind,detail) values (?,?,?,?)").run(taskId, clock(), kind, detail.slice(0, 300));
    db.prepare("delete from agent_events where seq in (select seq from agent_events order by seq desc limit -1 offset ?)").run(agentLimits.events);
  };
  const toTask = (r: Record<string, unknown>): TaskRow => ({
    id: String(r.id), agentId: String(r.agent_id), title: String(r.title), input: String(r.input), kind: String(r.kind), priority: Number(r.priority),
    state: String(r.state) as TaskState, note: String(r.state_note), attempt: Number(r.attempt), maxAttempts: Number(r.max_attempts),
    baseDelayMs: Number(r.base_delay_ms), timeoutMs: Number(r.timeout_ms), runAfter: Number(r.run_after), budgetId: String(r.budget_id),
    budgetRequest: JSON.parse(String(r.budget_request)), route: JSON.parse(String(r.route)), params: JSON.parse(String(r.params ?? "{}")),
    startedAt: r.started_at == null ? null : Number(r.started_at), finishedAt: r.finished_at == null ? null : Number(r.finished_at), createdAt: Number(r.created_at), createdBy: String(r.created_by ?? ""),
    dependsOn: db.prepare("select depends_on from agent_task_deps where task_id=? order by depends_on").all(String(r.id)).map((d) => String(d.depends_on)),
  });
  const task = (id: string): TaskRow | null => {
    const row = db.prepare("select * from agent_tasks where id=?").get(id);
    return row ? toTask(row) : null;
  };
  const requireTask = (id: string) => task(id) ?? fail(404, "not_found");

  function setState(t: TaskRow, to: TaskState, note: string, extra: { started?: number | null; finished?: number | null; runAfter?: number; attempt?: number } = {}) {
    if (!canTransition(t.state, to)) fail(409, `illegal_transition_${t.state}_to_${to}`);
    db.prepare(
      "update agent_tasks set state=?, state_note=?, started_at=coalesce(?,started_at), finished_at=coalesce(?,finished_at), run_after=coalesce(?,run_after), attempt=coalesce(?,attempt), lease_until=null where id=? and state=?",
    ).run(to, note.slice(0, 600), extra.started ?? null, extra.finished ?? null, extra.runAfter ?? null, extra.attempt ?? null, t.id, t.state);
    event(t.id, to, note);
  }

  /**
   * Release held reservations. `consumed` is what was really used per dimension; the rest returns to the budget. Usage above
   * the reservation is never silently dropped: it is charged as far as the approved limit allows, and the excess, the amount
   * charged and the amount that could not be charged are recorded as an event and returned.
   */
  function settle(taskId: string, consumed: BudgetRequest | "all", why: string): string[] {
    const held = db.prepare("select * from agent_reservations where task_id=? and state='held'").all(taskId);
    const notes: string[] = [];
    // This step no longer holds anything back: a hold it was part of ends once every step in it has settled.
    if (held.length) db.prepare("delete from agent_budget_holds where task_id=?").run(taskId);
    for (const r of held) {
      const amount = Number(r.amount);
      const dim = String(r.dimension) as Dimension;
      const reported = consumed === "all" ? amount : consumed[dim] ?? 0;
      // A figure that is not a finite number cannot be charged truthfully, so the whole reservation is.
      const used = Number.isFinite(reported) ? Math.max(0, Math.floor(reported)) : amount;
      const spend = Math.min(used, amount);
      db.prepare("update agent_budgets set reserved=reserved-?, spent=spent+?, updated_at=? where id=? and dimension=?").run(amount, spend, clock(), r.budget_id, dim);
      let charged = spend;
      if (used > amount) {
        const row = db.prepare("select limit_amount, reserved, spent from agent_budgets where id=? and dimension=?").get(r.budget_id, dim)!;
        const room = Math.max(0, Number(row.limit_amount) - Number(row.reserved) - Number(row.spent));
        const extra = Math.min(used - amount, room);
        if (extra > 0) db.prepare("update agent_budgets set spent=spent+?, updated_at=? where id=? and dimension=?").run(extra, clock(), r.budget_id, dim);
        charged += extra;
        const note = `OVERRUN ${dim}: used ${used}, reserved ${amount}, charged ${charged}${used > charged ? `, ${used - charged} could not be charged (limit reached)` : ""}`;
        notes.push(note);
        event(taskId, "budget_overrun", note);
        // Recorded against the steps running on this budget right now, not inferred later from events (which are pruned):
        // nothing new starts on it until each of them has settled, since any of them could overrun as well.
        if (dim === "tokens") {
          db.prepare(`insert or ignore into agent_budget_holds (budget_id, task_id, attempt, since, reason)
            select r.budget_id, t.id, t.attempt, ?, ? from agent_reservations r join agent_tasks t on t.id=r.task_id
            where r.state='held' and r.budget_id=? and r.dimension='tokens' and t.state='running' and t.id<>?`).run(clock(), note.slice(0, 300), String(r.budget_id), taskId);
        }
      }
      db.prepare("update agent_reservations set state=?, amount=? where task_id=? and budget_id=? and dimension=?").run(charged > 0 ? "settled" : "released", charged, taskId, r.budget_id, dim);
    }
    if (held.length) event(taskId, "budget", why);
    return notes;
  }

  const gates = (): AgentGates => {
    const out = { register: false, schedule: false, execute: false };
    for (const row of db.prepare("select gate, enabled from agent_gates").all()) out[String(row.gate) as keyof AgentGates] = row.enabled === 1;
    return out;
  };
  const control = (key: "global_stop" | "mode") => db.prepare("select value, changed_at, changed_by, reason from agent_control where key=?").get(key) as { value: string; changed_at: number; changed_by: string; reason: string };
  const stopped = () => control("global_stop").value === "1";

  function retryOrFinish(t: TaskRow, outcome: "failed" | "timed_out", why: string) {
    setState(t, outcome, why, { finished: clock() });
    const decision = retryDecision(t.attempt, { maxAttempts: t.maxAttempts, baseDelayMs: t.baseDelayMs, maxDelayMs: 600_000 });
    if (decision.retry) {
      const fresh = requireTask(t.id);
      setState(fresh, "queued", `Retry scheduled. ${decision.reason}`, { runAfter: clock() + decision.delayMs });
    } else event(t.id, "retries_exhausted", decision.reason);
  }

  /**
   * The global stop ends every agent plan in the same transaction that cancels the tasks, so no part of a plan approved
   * before the stop can start after a release, whether or not the plan scheduler ran in between. A plan still waiting
   * for approval is discarded as well, so nothing from before the stop can be approved after it. The plan tables belong
   * to the workspace (migration 0026); a host without them has no plans to end.
   */
  function endPlans(): void {
    if (!db.prepare("select 1 from sqlite_master where type='table' and name='ws_plans'").get()) return;
    const now = clock();
    const open = "select id from ws_plans where state in ('running','proposed')";
    db.prepare(`update ws_plan_steps set state='skipped', outcome='global_stop' where state='waiting' and plan_id in (${open})`).run();
    db.prepare(`update ws_plan_steps set state='stopped', outcome='global_stop' where state='running' and plan_id in (${open})`).run();
    db.prepare("update ws_plans set state = case state when 'running' then 'cancelled' else 'discarded' end, updated_at=? where state in ('running','proposed')").run(now);
  }

  /**
   * Subscription tools cannot be capped while they run: a step's tokens are reserved before it starts and settled from
   * its own report afterwards, so one step can overrun its reservation. Two things keep parallel steps conservative:
   * a step joining another that already holds tokens on the same budget is admitted only if what is left covers both
   * reservations with a margin, and after an overrun nothing new is admitted on that budget until every step that was
   * running at the time has settled. Both defer the step (it stays queued); neither blocks it. The hold applies to every
   * step on the budget, whatever it reserves.
   */
  function parallelTokenRoom(budgetId: string, amount: number): string | null {
    const hold = db.prepare("select 1 from agent_budget_holds h join agent_tasks t on t.id=h.task_id where h.budget_id=? and t.state='running' and t.attempt=h.attempt limit 1").get(budgetId);
    if (hold) return "a step on this budget used more than it reserved; nothing more starts on it until the steps running then have settled";
    if (amount <= 0) return null;
    const row = db.prepare("select limit_amount, reserved, spent from agent_budgets where id=? and dimension='tokens'").get(budgetId);
    if (!row) return null;
    const held = db.prepare("select r.amount, r.task_id from agent_reservations r join agent_tasks t on t.id=r.task_id where r.state='held' and r.budget_id=? and r.dimension='tokens' and t.state='running'").all(budgetId);
    if (!held.length) return null;
    // A step the plain reservation cannot fit is left to the hard limit below, which blocks it as before.
    if (Number(row.reserved) + Number(row.spent) + amount > Number(row.limit_amount)) return null;
    const need = Math.ceil((Number(row.reserved) + amount) * (1 + agentLimits.parallelTokenMargin));
    if (Number(row.spent) + need > Number(row.limit_amount)) return `another step holds tokens on this budget, and what is left does not cover both reservations with a ${Math.round(agentLimits.parallelTokenMargin * 100)}% margin`;
    return null;
  }

  /** The owner's setting for how many delegated desktop-worker steps one agent may run at once. No row means one. */
  const workerSteps = (agentId: string) => {
    const n = Number(db.prepare("select worker_steps from agent_parallel where agent_id=?").get(agentId)?.worker_steps ?? 1);
    return Math.min(Math.max(1, Number.isInteger(n) ? n : 1), agentLimits.runningTotal);
  };
  /**
   * The per-agent running cap for a task. Delegated desktop-worker steps (not conversations) may use the agent's parallel
   * setting; everything else stays one at a time per agent. The total cap, budgets and the worker's own admission still apply.
   */
  const perAgentCap = (t: TaskRow) => (t.route.providerId.startsWith("worker-") && !("conversation" in t.params) ? workerSteps(t.agentId) : agentLimits.runningPerAgent);

  /**
   * A task waiting for approval with nothing left open to decide is settled: released when every action asked for has an
   * in-date grant, otherwise stopped (an approval expired unanswered and no one can approve it any more, so it would wait
   * forever). Run by the sweep and whenever the agents state is read, so it also happens where the ticker is off.
   */
  const settleWaiting = () => tx(() => {
    const now = clock();
    for (const row of db.prepare("select * from agent_tasks where state='awaiting_approval'").all()) {
      const t = toTask(row);
      const rows = (db.prepare("select id, action, digest, state, expires_at from agent_approvals where task_id=?").all(t.id) as { id: string; action: string; digest: string; state: string; expires_at: number }[])
        .filter((a) => a.digest === sha(`${t.id}|${a.action}|${t.attempt}`));
      if (rows.some((a) => a.state === "pending" && a.expires_at >= now)) continue;
      const lapsed = rows.filter((a) => a.state === "pending" || a.state === "expired" || (a.state === "granted" && a.expires_at < now));
      if (lapsed.length === 0) continue;
      if (blockingApprovals(db, t.id, "", t.attempt, now) === 0) {
        setState(t, "queued", "Approval granted.");
        continue;
      }
      for (const a of lapsed) db.prepare("update agent_approvals set state='expired' where id=? and state='pending'").run(a.id);
      const actions = [...new Set(lapsed.map((a) => a.action))].join(", ");
      // (an out-of-date grant keeps its "granted" record for the audit trail)
      setState(t, "cancelled", `Approval for ${actions} expired unanswered, so the task was stopped.`.slice(0, 600), { finished: now });
    }
  });

  return {
    settleWaiting,
    transaction: tx,
    gates,
    setGates(user: SessionUser, next: AgentGates) {
      const current = gates();
      tx(() => {
        for (const g of gateNames) if (current[g] !== next[g]) {
          db.prepare("update agent_gates set enabled=?, changed_at=?, changed_by=? where gate=?").run(Number(next[g]), clock(), user.email, g);
          writeAudit(db, user.email, "Agent gate changed", `${g} ${current[g] ? "on" : "off"} to ${next[g] ? "on" : "off"}`);
        }
      });
    },
    stopped,
    controlState: () => ({ globalStop: { engaged: stopped(), ...(({ changed_at, changed_by, reason }) => ({ at: changed_at, by: changed_by, reason }))(control("global_stop")) }, mode: control("mode").value as ModeId }),
    /** Engaging stop is persisted, cancels every unfinished task and releases every reservation. Releasing it never restarts anything. */
    setStop(user: SessionUser, engaged: boolean, reason: string) {
      return tx(() => {
        db.prepare("update agent_control set value=?, changed_at=?, changed_by=?, reason=? where key='global_stop'").run(engaged ? "1" : "0", clock(), user.email, untrustedText(reason).slice(0, 200));
        writeAudit(db, user.email, engaged ? "Agent global stop engaged" : "Agent global stop released", reason.slice(0, 120));
        let cancelled = 0;
        if (engaged) {
          for (const row of db.prepare("select * from agent_tasks where state in ('queued','blocked','awaiting_approval','running')").all()) {
            const t = toTask(row);
            if (t.state === "running") settle(t.id, "all", "global stop: usage unknown, counted as spent");
            setState(t, "cancelled", "Cancelled by global stop.", { finished: clock() });
            cancelled += 1;
          }
          endPlans();
        }
        return { engaged, cancelled };
      });
    },
    setMode(user: SessionUser, mode: string) {
      if (!(modeIds as readonly string[]).includes(mode)) fail(400, "invalid");
      db.prepare("update agent_control set value=?, changed_at=?, changed_by=?, reason='' where key='mode'").run(mode, clock(), user.email);
      writeAudit(db, user.email, "Agent operating mode changed", mode);
    },

    agents: () => db.prepare("select * from agents order by id").all().map((r) => ({ id: String(r.id), templateId: String(r.template_id), name: String(r.name), status: String(r.status) as "active" | "paused" | "retired", policy: JSON.parse(String(r.policy)) as Policy, createdAt: Number(r.created_at) })),
    register(user: SessionUser, input: z.infer<typeof registerInput>) {
      const template = templateById.get(input.templateId) ?? fail(404, "unknown_template");
      if (Number(db.prepare("select count(*) as n from agents").get()?.n) >= agentLimits.agents) fail(409, "too_many_agents");
      if (db.prepare("select 1 from agents where id=?").get(input.id)) fail(409, "exists");
      // The policy comes only from the template. A registered agent never receives more than the template names.
      const policy: Policy = { ...emptyPolicy(1), tools: template.tools as Policy["tools"], approvals: [...template.approvals], workspace: `workspaces/${input.id}` };
      db.prepare("insert into agents values (?,?,?,?,?,?,?)").run(input.id, template.id, input.name, "active", JSON.stringify(policy), clock(), user.email);
      writeAudit(db, user.email, "Agent registered", `${input.id} from ${template.id}`);
      return { id: input.id, templateId: template.id, policy };
    },
    setAgentStatus(user: SessionUser, id: string, status: "active" | "paused" | "retired") {
      const row = db.prepare("select status from agents where id=?").get(id) ?? fail(404, "not_found");
      if (row.status === "retired") fail(409, "retired");
      db.prepare("update agents set status=? where id=?").run(status, id);
      writeAudit(db, user.email, "Agent status changed", `${id} ${status}`);
    },
    workerSteps,
    /** The owner allows one agent's delegated desktop-worker steps to run one or two at a time. Audited. */
    setWorkerSteps(user: SessionUser, id: string, steps: number) {
      if (!Number.isInteger(steps) || steps < 1 || steps > agentLimits.runningTotal) fail(400, "invalid");
      const row = db.prepare("select status from agents where id=?").get(id) ?? fail(404, "not_found");
      if (row.status === "retired") fail(409, "retired");
      db.prepare("insert into agent_parallel values (?,?,?,?) on conflict(agent_id) do update set worker_steps=excluded.worker_steps, updated_at=excluded.updated_at, updated_by=excluded.updated_by").run(id, steps, clock(), user.email);
      writeAudit(db, user.email, "Agent parallel steps set", `${id} ${steps}`);
    },

    budgets: () => db.prepare("select * from agent_budgets order by id, dimension").all().map((r) => ({ id: String(r.id), dimension: String(r.dimension) as Dimension, limit: Number(r.limit_amount), reserved: Number(r.reserved), spent: Number(r.spent), remaining: Number(r.limit_amount) - Number(r.reserved) - Number(r.spent) })),
    /** Approving a budget is an owner decision. Lowering a limit below what is reserved or spent is refused. */
    setBudget(user: SessionUser, id: string, dimension: Dimension, limit: number) {
      if (!Number.isInteger(limit) || limit < 0) fail(400, "invalid");
      tx(() => {
        const row = db.prepare("select * from agent_budgets where id=? and dimension=?").get(id, dimension);
        if (!row) db.prepare("insert into agent_budgets values (?,?,?,0,0,?)").run(id, dimension, limit, clock());
        else if (limit < Number(row.reserved) + Number(row.spent)) fail(409, "below_committed");
        else db.prepare("update agent_budgets set limit_amount=?, updated_at=? where id=? and dimension=?").run(limit, clock(), id, dimension);
        writeAudit(db, user.email, "Agent budget set", `${id} ${dimension} ${limit}`);
      });
    },

    tasks: (states?: TaskState[]) => db.prepare("select * from agent_tasks order by created_at desc, id limit 500").all().map(toTask).filter((t) => !states || states.includes(t.state)),
    task,
    events: (taskId?: string) => db.prepare(taskId ? "select * from agent_events where task_id=? order by seq desc limit 200" : "select * from agent_events order by seq desc limit 200").all(...(taskId ? [taskId] : [])).map((e) => ({ at: Number(e.at), taskId: String(e.task_id), kind: String(e.kind), detail: String(e.detail) })),

    /**
     * `reservationBasis`, when given, says how the token reservation was sized (an estimate, not a measurement). It is
     * recorded as the task's "reservation" event, so measured, estimated and reserved tokens stay distinguishable.
     */
    createTask(user: SessionUser, raw: unknown, reservationBasis?: string): TaskRow {
      const input = taskInput.parse(raw);
      if (tokenConsuming(input.route.providerId) && !((input.budget.tokens ?? 0) > 0)) fail(400, "token_reservation_required");
      return tx(() => {
        const agent = db.prepare("select status, template_id from agents where id=?").get(input.agentId) ?? fail(404, "unknown_agent");
        if (agent.status !== "active") fail(409, "agent_not_active");
        if (Number(db.prepare("select count(*) as n from agent_tasks where state in ('queued','blocked','awaiting_approval')").get()?.n) >= agentLimits.queuedTasks) fail(429, "queue_full");
        if (Number(db.prepare("select count(*) as n from agent_tasks").get()?.n) >= agentLimits.tasks) fail(429, "task_history_full");
        const id = `t-${randomUUID().slice(0, 12)}`;
        const edges = new Map<string, string[]>();
        for (const e of db.prepare("select task_id, depends_on from agent_task_deps").all()) edges.set(String(e.task_id), [...(edges.get(String(e.task_id)) ?? []), String(e.depends_on)]);
        const violations = dependencyViolations(id, input.dependsOn, edges);
        for (const dep of input.dependsOn) if (!task(dep)) violations.push(`unknown dependency ${dep}`);
        if (violations.length) fail(400, `dependency: ${violations[0]}`);
        const template = templateById.get(String(agent.template_id)) ?? fail(409, "template_missing");
        db.prepare("insert into agent_tasks(id,agent_id,title,input,kind,priority,state,max_attempts,base_delay_ms,timeout_ms,run_after,budget_id,budget_request,route,params,created_at,created_by) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
          id, input.agentId, untrustedText(input.title).slice(0, agentLimits.titleChars), untrustedText(input.input, agentLimits.inputChars), template.model.capability, input.priority, "queued", input.maxAttempts, input.baseDelayMs,
          input.timeoutMs, input.runAfter ?? clock(), input.budgetId, JSON.stringify(input.budget), JSON.stringify(input.route), JSON.stringify(input.params).slice(0, 4000), clock(), user.email,
        );
        for (const dep of input.dependsOn) db.prepare("insert into agent_task_deps values (?,?)").run(id, dep);
        event(id, "created", `priority ${input.priority}; ${input.dependsOn.length} dependencies`);
        if (reservationBasis) event(id, "reservation", `${input.budget.tokens ?? 0} tokens reserved; ${reservationBasis}`.slice(0, 600));
        writeAudit(db, user.email, "Agent task created", `${id} agent=${input.agentId}`);
        return requireTask(id);
      });
    },
    /** The owner returns a blocked task to the queue, for example after approving a budget. It is rechecked at dispatch. */
    requeue(user: SessionUser, id: string) {
      tx(() => {
        const t = requireTask(id);
        if (t.state !== "blocked") fail(409, "not_blocked");
        setState(t, "queued", "Returned to the queue by the owner.");
        writeAudit(db, user.email, "Agent task requeued", id);
      });
    },
    cancel(user: SessionUser, id: string, reason = "Cancelled by owner.") {
      return tx(() => {
        const t = requireTask(id);
        if (!canTransition(t.state, "cancelled")) fail(409, "not_cancellable");
        if (t.state === "running") settle(id, "all", "cancelled while running: usage unknown, counted as spent");
        setState(t, "cancelled", reason, { finished: clock() });
        writeAudit(db, user.email, "Agent task cancelled", id);
      });
    },

    /**
     * Atomically move one runnable task to running and reserve its budget. Everything, including the caller's dispatch-time
     * check, happens inside one immediate transaction, so two dispatchers can never both spend the same remaining budget.
     */
    claim(check: (t: TaskRow) => { ok: boolean; reason: string; defer?: boolean }): { task: TaskRow } | { refused: string; taskId?: string } {
      return tx(() => {
        if (stopped()) return { refused: "global_stop" };
        if (!gates().execute) return { refused: "gate_closed" };
        const now = clock();
        const running = db.prepare("select agent_id, count(*) as n from agent_tasks where state='running' group by agent_id").all();
        if (running.reduce((n, r) => n + Number(r.n), 0) >= agentLimits.runningTotal) return { refused: "concurrency_total" };
        const candidates = db.prepare(
          `select t.* from agent_tasks t join agents a on a.id=t.agent_id
           where t.state='queued' and t.run_after<=? and a.status='active'
           order by t.priority desc, t.run_after, t.created_at, t.id limit 50`,
        ).all(now).map(toTask);
        for (const t of candidates) {
          if (running.some((r) => r.agent_id === t.agentId && Number(r.n) >= perAgentCap(t))) continue;
          const deps = t.dependsOn.map((d) => task(d)?.state);
          if (deps.some((s) => s === "cancelled")) { setState(t, "blocked", "A dependency was cancelled."); continue; }
          if (!deps.every((s) => s === "succeeded")) continue;
          const verdict = check(t);
          // A deferral is a transient condition such as the operating mode. The task stays queued untouched.
          if (!verdict.ok && verdict.defer) continue;
          if (!verdict.ok) { setState(t, "blocked", `Dispatch refused: ${verdict.reason}`); continue; }
          // The check may have moved the task to its fallback route, so reserve against the row as it is now.
          const current = requireTask(t.id);
          // A tool that spends tokens runs only against a positive token reservation (older rows may lack one).
          if (tokenConsuming(current.route.providerId) && !((current.budgetRequest.tokens ?? 0) > 0)) { setState(t, "blocked", "Dispatch refused: this tool spends tokens, so it needs a token reservation."); continue; }
          const tight = parallelTokenRoom(current.budgetId, current.budgetRequest.tokens ?? 0);
          if (tight) {
            if (t.note !== `Waiting: ${tight}.`) db.prepare("update agent_tasks set state_note=? where id=? and state='queued'").run(`Waiting: ${tight}.`.slice(0, 600), t.id);
            continue;
          }
          if (t.note.startsWith("Waiting: ")) db.prepare("update agent_tasks set state_note='' where id=? and state='queued'").run(t.id);
          let short: string | null = null;
          const reserve = (budgetId: string, dim: Dimension, amount: number) => {
            const res = db.prepare("update agent_budgets set reserved=reserved+?, updated_at=? where id=? and dimension=? and reserved+spent+?<=limit_amount").run(amount, now, budgetId, dim, amount);
            if (Number(res.changes) !== 1) return false;
            db.prepare("insert or replace into agent_reservations values (?,?,?,?,'held')").run(t.id, budgetId, dim, amount);
            return true;
          };
          for (const dim of dimensions) {
            const amount = current.budgetRequest[dim] ?? 0;
            if (amount <= 0) continue;
            if (!reserve(current.budgetId, dim, amount)) { short = dim; break; }
          }
          // A cloud run also reserves against the owner's global cloud spending cap, so no set of agent budgets can exceed it.
          const cloudSpend = current.budgetRequest.api_usd_micro ?? 0;
          if (!short && isCloudRoute(current.route.providerId) && cloudSpend > 0 && current.budgetId !== cloudCapBudget && !reserve(cloudCapBudget, "api_usd_micro", cloudSpend)) short = "api_usd_micro (global cloud cap)";
          if (short) {
            // Undo any dimension reserved before the shortfall was found.
            settle(t.id, {}, "partial reservation released");
            setState(t, "blocked", `Budget exhausted or not approved: ${short}.`);
            continue;
          }
          setState(t, "running", `Attempt ${t.attempt + 1} started.`, { started: now, attempt: t.attempt + 1 });
          db.prepare("update agent_tasks set lease_until=? where id=?").run(now + t.timeoutMs + agentLimits.leaseMs, t.id);
          return { task: requireTask(t.id) };
        }
        return { refused: "nothing_runnable" };
      });
    },
    heartbeat: (id: string) => db.prepare("update agent_tasks set lease_until=? where id=? and state='running'").run(clock() + agentLimits.leaseMs, id),

    /** Move a queued task to another route (the agent's fallback). Called inside the claim transaction only. */
    setRoute(id: string, route: { providerId: string; modelId: string }, note: string) {
      // A move off a cloud route no longer needs API spending, so that request is dropped rather than reserved.
      const t = requireTask(id);
      const budget = isCloudRoute(route.providerId) ? t.budgetRequest : Object.fromEntries(Object.entries(t.budgetRequest).filter(([k]) => k !== "api_usd_micro"));
      db.prepare("update agent_tasks set route=?, budget_request=? where id=? and state='queued'").run(JSON.stringify(route), JSON.stringify(budget), id);
      event(id, "fallback", note.slice(0, 300));
    },

    complete(id: string, run0: { profileVersion?: number | null; providerId: string; modelId: string; locality: "local" | "cloud" | "fixture"; tokens: number | null; apiUsdMicro: number | null; electricityUsdMicro: number | null; hardwareUsdMicro: number | null; energyWhMilli: number | null; localSeconds: number | null; costBasis: string; output: string; evalSet?: string | null; actions?: { priority: 1 | 2 | 3; title: string; detail: string; evidence: string; effort: string }[] }) {
      return tx(() => {
        // A usage figure that is not a whole, non-negative number is not a measurement: it is stored as unknown, so the
        // step is charged its whole reservation and the figure never feeds later reservations.
        const count = (n: number | null) => (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null);
        const invalid = [run0.tokens !== null && count(run0.tokens) === null ? "tokens" : null, run0.apiUsdMicro !== null && count(run0.apiUsdMicro) === null ? "API cost" : null].filter(Boolean);
        let run = { ...run0, tokens: count(run0.tokens), apiUsdMicro: count(run0.apiUsdMicro) };
        if (invalid.length) run = { ...run, costBasis: `${run.costBasis}; reported ${invalid.join(" and ")} not a valid count, treated as unknown and charged as reserved` };
        const t = requireTask(id);
        if (t.state !== "running") fail(409, "not_running");
        const now = clock();
        const seconds = Math.ceil((now - (t.startedAt ?? now)) / 1000);
        const overrun = settle(id, { tokens: run.tokens ?? t.budgetRequest.tokens ?? 0, api_usd_micro: run.apiUsdMicro ?? t.budgetRequest.api_usd_micro ?? 0, runtime_seconds: seconds }, "completed");
        if (overrun.length) run = { ...run, costBasis: `${run.costBasis}; ${overrun.join("; ")}` };
        const runId = `r-${randomUUID().slice(0, 12)}`;
        db.prepare("insert into agent_runs(id,task_id,attempt,provider_id,model_id,locality,started_at,finished_at,outcome,tokens,api_usd_micro,electricity_usd_micro,hardware_usd_micro,energy_wh_milli,local_seconds,cost_basis,output,eval_set,profile_version) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
          runId, id, t.attempt, run.providerId, run.modelId, run.locality, t.startedAt ?? now, now, "succeeded", run.tokens, run.apiUsdMicro, run.electricityUsdMicro, run.hardwareUsdMicro, run.energyWhMilli, run.localSeconds, run.costBasis.slice(0, 600), untrustedText(run.output).slice(0, agentLimits.outputChars), run.evalSet ?? null, run.profileVersion ?? null,
        );
        db.prepare("delete from agent_runs where id in (select id from agent_runs order by started_at desc limit -1 offset ?)").run(agentLimits.runs);
        (run.actions ?? []).slice(0, 30).forEach((a, i) => db.prepare("insert into agent_actions(id,run_id,seq,priority,title,detail,evidence,effort,state,note,updated_at) values (?,?,?,?,?,?,?,?,'proposed','',?)").run(`ac-${randomUUID().replaceAll("-", "").slice(0, 12)}`, runId, i, a.priority, untrustedText(a.title).slice(0, 200), untrustedText(a.detail).slice(0, 500), untrustedText(a.evidence).slice(0, 300), a.effort.slice(0, 12), now));
        setState(t, "succeeded", "Completed. Output awaits review.", { finished: now });
        return runId;
      });
    },
    /**
     * A failed or timed-out attempt settles its whole reservation (usage is unknown) then retries only within bounds. When
     * `nothingRan` is set (refused before any tool was launched: a closed gate, a lease that ran out before the start check,
     * a claim the worker never took up, a job that could not be prepared), nothing was used, so the reservation is released.
     */
    fail(id: string, outcome: "failed" | "timed_out", why: string, retry = true, nothingRan = false) {
      tx(() => {
        const t = requireTask(id);
        if (t.state !== "running") fail(409, "not_running");
        if (nothingRan) settle(id, {}, `${outcome} before any tool was launched: nothing ran, reservation released`);
        else settle(id, "all", `${outcome}: usage unknown, counted as spent`);
        if (retry) retryOrFinish(t, outcome, untrustedText(why).slice(0, 160));
        else {
          setState(t, outcome, untrustedText(why).slice(0, 160), { finished: clock() });
          event(t.id, "retries_exhausted", "Not retryable.");
        }
      });
    },
    /** Time out every running task past its deadline, after settling waiting approvals. Safe to call repeatedly. */
    expire(): string[] {
      return tx(() => {
        settleWaiting();
        const out: string[] = [];
        for (const row of db.prepare("select * from agent_tasks where state='running'").all()) {
          const t = toTask(row);
          if (t.startedAt != null && clock() > t.startedAt + t.timeoutMs) {
            settle(t.id, "all", "timed out: usage unknown, counted as spent");
            retryOrFinish(t, "timed_out", `Exceeded ${Math.round(t.timeoutMs / 1000)} second limit.`);
            out.push(t.id);
          }
        }
        return out;
      });
    },
    /** On start, nothing is believed to be running. Interrupted work is failed, charged conservatively, and retried only if allowed. */
    recover(): string[] {
      return tx(() => {
        const out: string[] = [];
        for (const row of db.prepare("select * from agent_tasks where state='running'").all()) {
          const t = toTask(row);
          // A desktop worker job keeps running on the desktop across a host restart. Its lease decides: the worker renews and
          // finishes it, or the lease expires and the job goes back to the queue with its checkpoint (persistent recovery).
          if (t.route.providerId.startsWith("worker-") && !stopped()) continue;
          settle(t.id, "all", "restart: usage unknown, counted as spent");
          if (stopped()) setState(t, "cancelled", "Cancelled during restart recovery because global stop is engaged.", { finished: clock() });
          else retryOrFinish(t, "failed", "Interrupted by a host restart.");
          out.push(t.id);
        }
        return out;
      });
    },

    requestApproval(taskId: string, action: string): string {
      return tx(() => {
        const t = requireTask(taskId);
        // A running task cannot be paused for approval, so a request for one could never be decided: refused.
        if (t.state !== "queued" && t.state !== "awaiting_approval") fail(409, "task_not_active");
        const id = `ap-${randomUUID().slice(0, 12)}`;
        db.prepare("insert into agent_approvals values (?,?,?,?,?,?,?,null,null)").run(id, taskId, action.slice(0, 60), sha(`${taskId}|${action}|${t.attempt}`), "pending", clock(), clock() + agentLimits.approvalTtlMs);
        if (t.state === "queued") setState(t, "awaiting_approval", `Needs approval for ${action}.`);
        return id;
      });
    },
    decide(user: SessionUser, approvalId: string, grant: boolean) {
      tx(() => {
        const now = clock(); // one reading for the whole decision, so its expiry check and release check agree
        const a = db.prepare("select * from agent_approvals where id=?").get(approvalId) ?? fail(404, "not_found");
        if (a.state !== "pending") fail(409, "already_decided");
        if (now > Number(a.expires_at)) {
          db.prepare("update agent_approvals set state='expired' where id=?").run(approvalId);
          fail(409, "expired");
        }
        // Only a task waiting for approval can be decided. For a queued or running task a decision would change nothing (no
        // step consumes it), so a denial would be recorded and audited while the work carried on. Refused before anything is
        // written; the same rule as the desktop companion's.
        const t = requireTask(String(a.task_id));
        if (t.state !== "awaiting_approval") fail(409, "task_not_active");
        db.prepare("update agent_approvals set state=?, decided_by=?, decided_at=? where id=?").run(grant ? "granted" : "denied", user.email, now, approvalId);
        // As from the companion: a grant releases the task only when no other approval for this attempt is still needed.
        const others = grant && t.state === "awaiting_approval" ? blockingApprovals(db, t.id, approvalId, t.attempt, now) : 0;
        if (others > 0) {
          db.prepare("update agent_tasks set state_note=? where id=? and state='awaiting_approval'").run(`Approval granted for ${String(a.action)}; ${others} more still needed.`, t.id);
          event(t.id, "approval", `Approval granted for ${String(a.action)}; ${others} more still needed.`);
        } else if (t.state === "awaiting_approval") setState(t, grant ? "queued" : "cancelled", grant ? "Approval granted." : "Approval denied.", grant ? {} : { finished: now });
        writeAudit(db, user.email, grant ? "Agent approval granted" : "Agent approval denied", `${approvalId} ${a.action}`);
      });
    },
    /** One use only, bound to this task, action and attempt, and to a lifetime. A replay finds it already used. */
    consumeApproval(taskId: string, action: string): boolean {
      return tx(() => {
        const t = requireTask(taskId);
        const digest = sha(`${taskId}|${action}|${t.attempt}`);
        // One grant is used per call, even when the same action was granted more than once.
        const res = db.prepare("update agent_approvals set state='used' where id = (select id from agent_approvals where task_id=? and action=? and digest=? and state='granted' and expires_at>=? order by decided_at, id limit 1)").run(taskId, action, digest, clock());
        return Number(res.changes) === 1;
      });
    },
    /** Measured tokens of recent successful runs on one route, newest first. Runs whose usage was unknown are left out. */
    measuredRuns: (providerId: string, limit = 200) => db.prepare(
      "select r.tokens, t.title, t.params from agent_runs r join agent_tasks t on t.id=r.task_id where r.provider_id=? and r.outcome='succeeded' and r.tokens is not null order by r.finished_at desc, r.id limit ?",
    ).all(providerId, limit).map((r) => {
      let profile: unknown = null;
      try { profile = (JSON.parse(String(r.params ?? "{}")) as { profile?: unknown }).profile ?? null; } catch { /* unreadable params: no profile */ }
      return { tokens: Number(r.tokens), title: String(r.title), profile: typeof profile === "string" ? profile : null };
    }),
    /** How a task's token reservation was sized, when it was estimated rather than set by the owner. */
    reservationBasis: (taskId: string) => {
      const r = db.prepare("select detail from agent_events where task_id=? and kind='reservation' order by seq desc limit 1").get(taskId);
      return r ? String(r.detail) : null;
    },
    approvedForRoute: (taskId: string) => !!db.prepare("select 1 from agent_approvals where task_id=? and state in ('granted','used') limit 1").get(taskId),
    /** `taskState` says whether a pending approval can be decided now: only while its task is waiting for approval. */
    approvals: () => db.prepare("select a.*, t.state as task_state from agent_approvals a left join agent_tasks t on t.id = a.task_id order by a.created_at desc limit 200").all().map((a) => ({ id: String(a.id), taskId: String(a.task_id), action: String(a.action), state: a.state === "pending" && Number(a.expires_at) < clock() ? "expired" : String(a.state), expiresAt: Number(a.expires_at), taskState: String(a.task_state ?? "") })),

    runs: (taskId?: string) => db.prepare(`select * from agent_runs ${taskId ? "where task_id=?" : ""} order by started_at desc limit 500`).all(...(taskId ? [taskId] : [])).map((r) => ({
      id: String(r.id), taskId: String(r.task_id), attempt: Number(r.attempt), providerId: String(r.provider_id), modelId: String(r.model_id), locality: String(r.locality) as "local" | "cloud" | "fixture",
      startedAt: Number(r.started_at), finishedAt: Number(r.finished_at), outcome: String(r.outcome), tokens: r.tokens as number | null, apiUsdMicro: r.api_usd_micro as number | null,
      electricityUsdMicro: r.electricity_usd_micro as number | null, hardwareUsdMicro: r.hardware_usd_micro as number | null, energyWhMilli: r.energy_wh_milli as number | null, localSeconds: r.local_seconds as number | null,
      profileVersion: r.profile_version == null ? null : Number(r.profile_version), costBasis: String(r.cost_basis), output: String(r.output), review: String(r.review) as "pending" | "accepted" | "rejected", reviewNote: String(r.review_note), humanCorrections: Number(r.human_corrections), evalSet: r.eval_set as string | null,
    })),
    actions: (runId?: string) => db.prepare(`select * from agent_actions ${runId ? "where run_id=?" : ""} order by run_id desc, seq limit 500`).all(...(runId ? [runId] : [])).map((a) => ({ id: String(a.id), runId: String(a.run_id), priority: Number(a.priority) as 1 | 2 | 3, title: String(a.title), detail: String(a.detail), evidence: String(a.evidence), effort: String(a.effort), state: String(a.state) as "proposed" | "accepted" | "dismissed" | "done", note: String(a.note) })),
    setAction(user: SessionUser, id: string, state: "accepted" | "dismissed" | "done", note: string) {
      const res = db.prepare("update agent_actions set state=?, note=?, updated_at=?, updated_by=? where id=?").run(state, untrustedText(note).slice(0, 300), clock(), user.email, id);
      if (Number(res.changes) !== 1) fail(404, "not_found");
      writeAudit(db, user.email, "Agent action decided", `${id} ${state}`);
    },
    review(user: SessionUser, runId: string, verdict: "accepted" | "rejected", note: string, corrections = 0) {
      const res = db.prepare("update agent_runs set review=?, review_note=?, reviewed_by=?, human_corrections=? where id=? and review='pending'").run(verdict, untrustedText(note).slice(0, 300), user.email, Math.max(0, Math.min(99, corrections)), runId);
      if (Number(res.changes) !== 1) fail(409, "not_pending");
      writeAudit(db, user.email, "Agent output reviewed", `${runId} ${verdict}`);
    },

    providers: () => db.prepare("select payload from agent_providers order by id").all().map((r) => providerSchema.parse(JSON.parse(String(r.payload)))),
    saveProvider(user: SessionUser, raw: unknown) {
      const provider = providerSchema.parse(raw);
      db.prepare("insert into agent_providers values (?,?,?,?) on conflict(id) do update set payload=excluded.payload, updated_at=excluded.updated_at, updated_by=excluded.updated_by").run(provider.id, JSON.stringify(provider), clock(), user.email);
      writeAudit(db, user.email, "Agent provider saved", `${provider.id} status=${provider.status}`);
      return provider;
    },
    roles: () => Object.fromEntries(db.prepare("select role, payload from agent_roles").all().map((r) => [String(r.role), JSON.parse(String(r.payload))])) as Record<string, unknown>,
    saveRole(user: SessionUser, role: string, assignment: unknown) {
      const parsed = z.strictObject({
        primary: z.strictObject({ providerId: z.string().max(60), modelId: z.string().max(120) }).nullable(),
        alternatives: z.array(z.strictObject({ providerId: z.string().max(60), modelId: z.string().max(120) })).max(5),
      }).parse(assignment);
      if (!/^[a-z][a-z0-9-]{2,47}$/.test(role)) fail(400, "invalid");
      db.prepare("insert into agent_roles values (?,?,?,?) on conflict(role) do update set payload=excluded.payload, updated_at=excluded.updated_at, updated_by=excluded.updated_by").run(role, JSON.stringify(parsed), clock(), user.email);
      writeAudit(db, user.email, "Agent role preference saved", role);
    },
    recordHandover(user: SessionUser, h: { id: string; taskId: string; target: string; digest: string }) {
      db.prepare("insert or ignore into agent_handovers(id,task_id,target,digest,created_at,created_by) values (?,?,?,?,?,?)").run(h.id, h.taskId, h.target, h.digest, clock(), user.email);
      writeAudit(db, user.email, "Agent handover generated", `${h.taskId} ${h.target}`);
    },
    attachReport(user: SessionUser, id: string, digest: string, report: string) {
      const res = db.prepare("update agent_handovers set report_digest=?, report=? where id=? and report_digest is null").run(digest, report.slice(0, agentLimits.outputChars), id);
      if (Number(res.changes) !== 1) fail(409, "report_exists_or_unknown");
      writeAudit(db, user.email, "Agent handover report attached", id);
    },
    handovers: () => db.prepare("select id, task_id, target, digest, created_at, report_digest from agent_handovers order by created_at desc limit 100").all().map((r) => ({ id: String(r.id), taskId: String(r.task_id), target: String(r.target), digest: String(r.digest), at: Number(r.created_at), reportAttached: r.report_digest != null })),
  };
}
export type AgentsStore = ReturnType<typeof createAgentsStore>;
