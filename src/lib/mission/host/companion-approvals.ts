import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { writeAudit } from "./auth.ts";
import { agentLimits, blockingApprovals } from "./agents-store.ts";
import { canTransition, type TaskState } from "../agents/task-state.ts";

/**
 * Approvals as the interactive companion sees and decides them. The companion shows the details a decision rests on and
 * a version that covers them; a decision must carry that version, and is checked and recorded in one transaction: the
 * approval is still pending and unexpired, its task is still waiting for approval and on the same attempt, and nothing the
 * operator was shown, or that decides what runs, has changed. A task cancelled, retried or edited after the list was read
 * is refused, and nothing is recorded.
 *
 * Only a task waiting for approval is offered or decided. Nothing on the host consumes an approval for a queued or running
 * task (agents-store `consumeApproval` has no caller), so a decision there would change nothing: a denial would look as
 * if it stopped work that carries on. Refusing those means a denial from the companion always cancels the task, and a
 * grant always releases exactly what was shown.
 *
 * The recorded effect is the same as a decision on the Agents page (agents-store `decide`): the approval's state, who
 * decided and when, the task released from awaiting approval or cancelled, an event and an audit entry.
 */
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const eligible: readonly string[] = ["awaiting_approval"];
export const companionApprovalLimits = { list: 50, inputChars: 600 } as const;

type Joined = {
  id: string; action: string; digest: string; state: string; created_at: number; expires_at: number;
  task_id: string; title: string; input: string; agent_id: string; task_state: string; state_note: string; attempt: number;
  kind: string; route: string; budget_id: string; budget_request: string; params: string; timeout_ms: number; max_attempts: number;
};

const select = `select a.id, a.action, a.digest, a.state, a.created_at, a.expires_at, t.id as task_id, t.title, t.input, t.agent_id,
  t.state as task_state, t.state_note, t.attempt,
  t.kind, t.route, t.budget_id, t.budget_request, t.params, t.timeout_ms, t.max_attempts from agent_approvals a join agent_tasks t on t.id = a.task_id`;

/**
 * The version a decision must carry: every detail shown, the approval's binding to this task attempt, and every task field
 * that decides what runs (agent, prompt, kind, model route, budget, parameters such as the project, time limit, retries).
 * JSON-encoded as one array, so two different snapshots never produce the same text.
 */
function version(r: Joined): string {
  return sha(JSON.stringify(["companion-approval-v2", r.id, r.action, r.digest, r.expires_at, r.task_id, r.agent_id, r.task_state, r.attempt, r.title, r.input,
    r.kind, r.route, r.budget_id, r.budget_request, r.params, r.timeout_ms, r.max_attempts]));
}

/** The model route as shown: provider and model. */
function routeText(route: string): string {
  try {
    const r = JSON.parse(route) as { providerId?: unknown; modelId?: unknown };
    return [r.providerId, r.modelId].filter((v) => typeof v === "string").join(" / ").slice(0, 120);
  } catch { return ""; }
}

export type CompanionApproval = {
  id: string; action: string; requestedAt: number; expiresAt: number; version: string;
  task: {
    id: string; agentId: string; title: string; state: string; stateNote: string; attempt: number; input: string; inputTruncated: boolean;
    kind: string; route: string; params: string; paramsTruncated: boolean;
    budgetId: string; budget: string; timeoutMs: number; maxAttempts: number;
  };
};

/**
 * Pending, unexpired approvals whose task is waiting for approval on the attempt they were asked for, oldest first. Rows are
 * read one at a time and the cap counts only those that pass every check, so records that no longer count, however many,
 * never hide one that does.
 */
export function companionApprovals(db: DatabaseSync, now: number): CompanionApproval[] {
  const rows: Joined[] = [];
  for (const r of db.prepare(`${select} where a.state = 'pending' and a.expires_at > ? and t.state = 'awaiting_approval' order by a.created_at asc, a.id`).iterate(now) as Iterable<Joined>) {
    if (eligible.includes(r.task_state) && r.digest === sha(`${r.task_id}|${r.action}|${r.attempt}`)) rows.push(r);
    if (rows.length >= companionApprovalLimits.list) break;
  }
  return rows.map((r) => ({
    id: r.id, action: r.action, requestedAt: r.created_at, expiresAt: r.expires_at, version: version(r),
    task: {
      id: r.task_id, agentId: r.agent_id, title: r.title, state: r.task_state, stateNote: r.state_note.slice(0, 300), attempt: r.attempt,
      input: r.input.slice(0, companionApprovalLimits.inputChars), inputTruncated: r.input.length > companionApprovalLimits.inputChars,
      kind: r.kind, route: routeText(r.route), budgetId: r.budget_id, budget: r.budget_request.slice(0, 300),
      timeoutMs: r.timeout_ms, maxAttempts: r.max_attempts,
      params: r.params.slice(0, companionApprovalLimits.inputChars), paramsTruncated: r.params.length > companionApprovalLimits.inputChars,
    },
  }));
}

export type CompanionDecision =
  | { ok: true }
  | { ok: false; status: 404 | 409; error: "not_found" | "already_decided" | "expired" | "stale" | "task_not_active" };

/** Decide one approval for the operator `actor` names, if and only if what the companion was shown still holds. */
export function decideForCompanion(db: DatabaseSync, input: { approvalId: string; grant: boolean; version: string; actor: string; credentialId: string; now: number }): CompanionDecision {
  db.exec("begin immediate");
  try {
    const result = ((): CompanionDecision => {
      const r = db.prepare(`${select} where a.id = ?`).get(input.approvalId) as Joined | undefined;
      if (!r) return { ok: false, status: 404, error: "not_found" };
      if (r.state !== "pending") return { ok: false, status: 409, error: "already_decided" };
      if (input.now > r.expires_at) {
        db.prepare("update agent_approvals set state = 'expired' where id = ? and state = 'pending'").run(r.id);
        return { ok: false, status: 409, error: "expired" };
      }
      if (!eligible.includes(r.task_state)) return { ok: false, status: 409, error: "task_not_active" };
      if (r.digest !== sha(`${r.task_id}|${r.action}|${r.attempt}`)) return { ok: false, status: 409, error: "stale" };
      if (input.version !== version(r)) return { ok: false, status: 409, error: "stale" };
      const changed = db.prepare("update agent_approvals set state = ?, decided_by = ?, decided_at = ? where id = ? and state = 'pending'")
        .run(input.grant ? "granted" : "denied", input.actor, input.now, r.id);
      if (Number(changed.changes) !== 1) return { ok: false, status: 409, error: "already_decided" };
      // A grant releases the task only when every other approval asked for on this attempt was granted. One still pending,
      // or one that expired unanswered, keeps it waiting: running out the clock is not consent. Records from an earlier
      // attempt do not count.
      const others = blockingApprovals(db, r.task_id, r.id, r.attempt, input.now);
      if (input.grant && others > 0) {
        const note = `Approval granted for ${r.action}; ${others} more still needed (decide them in Mission Control or here).`;
        db.prepare("update agent_tasks set state_note = ? where id = ? and state = 'awaiting_approval'").run(note, r.task_id);
        db.prepare("insert into agent_events(task_id, at, kind, detail) values (?, ?, ?, ?)").run(r.task_id, input.now, "approval", note);
      } else if (r.task_state === "awaiting_approval") {
        const to: TaskState = input.grant ? "queued" : "cancelled";
        if (!canTransition(r.task_state, to)) throw new Error("illegal transition");
        const note = input.grant ? "Approval granted." : "Approval denied.";
        const moved = db.prepare("update agent_tasks set state = ?, state_note = ?, finished_at = coalesce(?, finished_at), lease_until = null where id = ? and state = ?")
          .run(to, note, input.grant ? null : input.now, r.task_id, r.task_state);
        if (Number(moved.changes) !== 1) throw new Error("task changed during the decision");
        db.prepare("insert into agent_events(task_id, at, kind, detail) values (?, ?, ?, ?)").run(r.task_id, input.now, to, note);
        db.prepare("delete from agent_events where seq in (select seq from agent_events order by seq desc limit -1 offset ?)").run(agentLimits.events);
      }
      writeAudit(db, input.actor, input.grant ? "Agent approval granted" : "Agent approval denied", `${r.id} ${r.action} (companion ${input.credentialId})`);
      return { ok: true };
    })();
    db.exec("commit");
    return result;
  } catch (error) {
    try { db.exec("rollback"); } catch { /* already rolled back */ }
    throw error;
  }
}
