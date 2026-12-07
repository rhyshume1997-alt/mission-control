import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { writeAudit } from "./auth.ts";
import { hashToken, newToken } from "./crypto.ts";
import {
  createTaskRequest, gradeTask, opsLimits, readOnlyOps,
  type OpId, type OpsStep, type StepResult, type StepStatus,
  type opsClaimRequest, type opsCompleteRequest, type opsFailRequest, type opsStartRequest,
} from "../ops/protocol.ts";

/**
 * Mission Control's side of Qwen Ops: "ops" tasks, the ops worker's credential and its leases. The worker pulls; nothing
 * here connects out.
 *
 * - Scoped credential: `Bearer ow-<id>.<secret>`, accepted only on the ops worker routes. A desktop worker's `wk-`
 *   credential is not accepted here, and an ops credential is not accepted on the desktop worker routes.
 * - The lease model is the desktop worker's: a lease per attempt, a token whose hash is stored, a start check immediately
 *   before each step (cancel, global stop, revocation and expiry are checked there), and fencing on every write.
 * - A task whose lease runs out is failed as interrupted and never rerun, so no step can run twice.
 * - Who may start what: the owner's own tasks are approved by creating them. A task Sys asks for runs on the owner's
 *   standing authority only if every step is read-only; otherwise, and for every other source, it waits for the owner.
 */
export { opsMigration } from "./ops-migration.ts";

export class OpsError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) { super(code); this.status = status; this.code = code; }
}

export type OpsSource = "owner" | "sys" | "ozo";
export type OpsTaskState = "awaiting_approval" | "queued" | "running" | "done" | "unverified" | "failed" | "cancelled";
export type OpsTask = {
  id: string; title: string; steps: OpsStep[]; source: OpsSource; sourceRef: string | null; readOnly: boolean; state: OpsTaskState;
  createdAt: number; createdBy: string; approvedAt: number | null; approvedBy: string | null; attempt: number;
  result: StepResult[] | null; reason: string | null; finishedAt: number | null;
};
/** What the Sys store offers (claude/sys-security: claimInvestigation / completeInvestigation). Injected, so this file does not depend on it. */
export type SysInvestigationSource = {
  claimInvestigation(): { id: string; ruleId: string; operations: readonly string[] } | null;
  completeInvestigation(id: string, steps: { op: string; status: StepStatus; evidence: string }[]): unknown;
};
export type OpsStoreOptions = {
  clock?: () => number;
  audit?: (actor: string, action: string, detail: string) => void;
  /** True under the agents' global stop: nothing new is handed out and no further step starts. */
  paused?: () => boolean;
  /** Sys may start read-only investigations without asking (the owner's standing authority). Default true. */
  sysStandingAuthority?: boolean;
  sys?: SysInvestigationSource;
};

type Row = Record<string, unknown>;
type WorkerRow = { id: string; name: string; salt: string; secret_hash: string; created_at: number; revoked_at: number | null; last_seen: number | null };
type LeaseRow = { lease_id: string; task_id: string; attempt: number; worker_id: string; token_hash: string; state: string; expires_at: number; deadline: number; created_at: number; started_at: number | null };
type LeaseAuth = { leaseId: string; leaseToken: string };

const ONLINE_MS = 90_000;
const ENROL_PER_MINUTE = 20;
const TASKS_KEPT = 500;
const SYS_PULL_PER_CLAIM = 5;

const secretHash = (salt: string, secret: string) => createHash("sha256").update(`${salt}:${secret}`).digest("hex");
function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}
const json = <T>(s: unknown): T => JSON.parse(String(s)) as T;

function toTask(r: Row): OpsTask {
  return {
    id: String(r.id), title: String(r.title), steps: json<OpsStep[]>(r.steps), source: String(r.source) as OpsSource, sourceRef: r.source_ref === null ? null : String(r.source_ref),
    readOnly: r.read_only === 1, state: String(r.state) as OpsTaskState, createdAt: Number(r.created_at), createdBy: String(r.created_by),
    approvedAt: r.approved_at === null ? null : Number(r.approved_at), approvedBy: r.approved_by === null ? null : String(r.approved_by), attempt: Number(r.attempt),
    result: r.result === null ? null : json<StepResult[]>(r.result), reason: r.reason === null ? null : String(r.reason), finishedAt: r.finished_at === null ? null : Number(r.finished_at),
  };
}

export function createOpsStore(db: DatabaseSync, options: OpsStoreOptions = {}) {
  const clock = options.clock ?? Date.now;
  const audit = options.audit ?? ((actor: string, action: string, detail: string) => writeAudit(db, actor, action, detail));
  const standing = options.sysStandingAuthority !== false;
  const windows = new Map<string, number[]>();

  function rateOk(key: string, perMinute: number): boolean {
    const now = clock();
    const hits = (windows.get(key) ?? []).filter((t) => now - t < 60_000);
    const ok = hits.length < perMinute;
    if (ok) hits.push(now);
    windows.set(key, hits);
    return ok;
  }

  /** One immediate transaction. A thrown OpsError rolls back unless it is marked to keep the clean-up already done. */
  function atomically<T>(fn: () => T): T {
    db.exec("begin immediate");
    try {
      const out = fn();
      db.exec("commit");
      return out;
    } catch (e) {
      if (e instanceof Committed) { db.exec("commit"); throw e.error; }
      db.exec("rollback");
      throw e;
    }
  }
  class Committed { error: OpsError; constructor(error: OpsError) { this.error = error; } }

  const task = (id: string) => { const r = db.prepare("select * from ops_tasks where id = ?").get(id) as Row | undefined; return r ? toTask(r) : null; };

  function finish(taskId: string, state: OpsTaskState, reason: string | null, result: StepResult[] | null) {
    db.prepare("update ops_tasks set state = ?, reason = ?, result = coalesce(?, result), finished_at = ? where id = ?").run(state, reason, result === null ? null : JSON.stringify(result), clock(), taskId);
    const t = task(taskId);
    if (t && t.source === "sys" && t.sourceRef && options.sys) {
      // The steps go back to Sys's incident as they were graded. Steps that never ran are reported as unverified.
      const ran = result ?? [];
      const steps = t.steps.map((s, i) => ran[i] ?? { op: s.op, status: "unverified" as const, evidence: reason ?? "did not run" });
      try { options.sys.completeInvestigation(t.sourceRef, steps); } catch { /* the incident may have been retired; the ops task keeps the record */ }
    }
  }

  function endLease(lease: LeaseRow, state: "completed" | "failed" | "expired" | "revoked", reason: string) {
    db.prepare("update ops_leases set state = ?, ended_at = ?, end_reason = ? where lease_id = ? and state = 'active'").run(state, clock(), reason.slice(0, 300), lease.lease_id);
  }

  /** Leases that ran out: the task is failed as interrupted and never rerun, so no step runs twice. */
  function sweep(): number {
    const now = clock();
    const stale = db.prepare("select * from ops_leases where state = 'active' and (expires_at <= ? or deadline <= ?)").all(now, now) as LeaseRow[];
    for (const lease of stale) {
      endLease(lease, "expired", "the ops worker stopped renewing its lease");
      finish(lease.task_id, "failed", "interrupted: the ops worker stopped during this task; not rerun, so no step runs twice", null);
    }
    db.prepare("delete from ops_enrolments where expires_at < ?").run(now - 24 * 3600_000);
    db.prepare(`delete from ops_tasks where id in (select id from ops_tasks where state in ('done','unverified','failed','cancelled') order by created_at desc limit -1 offset ?)`).run(TASKS_KEPT);
    return stale.length;
  }

  function fenced(worker: WorkerRow, auth: LeaseAuth): LeaseRow {
    const lease = db.prepare("select * from ops_leases where lease_id = ?").get(auth.leaseId) as LeaseRow | undefined;
    if (!lease || lease.worker_id !== worker.id || !sameHex(lease.token_hash, hashToken(auth.leaseToken)) || lease.state !== "active") throw new OpsError(409, "lease_lost");
    if (lease.expires_at <= clock() || lease.deadline <= clock()) {
      endLease(lease, "expired", "the lease ran out");
      finish(lease.task_id, "failed", "interrupted: the lease ran out; not rerun, so no step runs twice", null);
      throw new Committed(new OpsError(409, "lease_lost"));
    }
    return lease;
  }

  function insertTask(source: OpsSource, actor: string, input: z.infer<typeof createTaskRequest>, sourceRef: string | null): OpsTask {
    const steps = input.steps.map((s) => ({ op: s.op as OpId, params: s.params }));
    const readOnly = steps.every((s) => readOnlyOps.includes(s.op));
    const approved = source === "owner" ? actor : source === "sys" && readOnly && standing ? "standing authority: read-only investigation" : null;
    const id = `ot-${randomBytes(6).toString("hex")}`;
    const now = clock();
    db.prepare(`insert into ops_tasks (id, title, steps, source, source_ref, read_only, state, created_at, created_by, approved_at, approved_by, attempt, result, reason, finished_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, null, null, null)`)
      .run(id, input.title, JSON.stringify(steps), source, sourceRef, readOnly ? 1 : 0, approved ? "queued" : "awaiting_approval", now, actor, approved ? now : null, approved);
    audit(actor, "Ops task created", `${id} ${source} ${steps.map((s) => s.op).join(",")}${approved ? "" : " (awaiting approval)"}`);
    return task(id)!;
  }

  /**
   * Turns Sys's queued investigations into ops tasks. An operation Qwen Ops does not offer is reported back as refused.
   * Runs outside any ops transaction: Sys's store opens its own when an investigation is claimed.
   */
  function pullSys() {
    if (!options.sys) return;
    for (let i = 0; i < SYS_PULL_PER_CLAIM; i++) {
      const inv = options.sys.claimInvestigation();
      if (!inv) return;
      const parsed = createTaskRequest.safeParse({ title: `Sys investigation for ${inv.ruleId}`.slice(0, opsLimits.titleChars), steps: inv.operations.map((op) => ({ op, params: {} })) });
      if (!parsed.success) {
        options.sys.completeInvestigation(inv.id, inv.operations.map((op) => ({ op, status: "refused" as const, evidence: "Qwen Ops does not offer this operation" })));
        continue;
      }
      try { atomically(() => insertTask("sys", "sys", parsed.data, inv.id)); } catch { /* already bridged (unique source reference) */ }
    }
  }

  return {
    sweep,

    // ---- Owner and Sys ----------------------------------------------------------------------------------------------

    createTask(source: OpsSource, actor: string, body: unknown, sourceRef: string | null = null): OpsTask {
      const parsed = createTaskRequest.safeParse(body);
      if (!parsed.success) throw new OpsError(400, "invalid_task");
      return atomically(() => insertTask(source, actor, parsed.data, sourceRef));
    },

    approve(actor: string, id: string): OpsTask {
      return atomically(() => {
        const res = db.prepare("update ops_tasks set state = 'queued', approved_at = ?, approved_by = ? where id = ? and state = 'awaiting_approval'").run(clock(), actor, id);
        if (Number(res.changes) !== 1) throw new OpsError(409, "not_awaiting_approval");
        audit(actor, "Ops task approved", id);
        return task(id)!;
      });
    },

    cancel(actor: string, id: string): OpsTask {
      return atomically(() => {
        const t = task(id);
        if (!t || !["awaiting_approval", "queued", "running"].includes(t.state)) throw new OpsError(409, "not_cancellable");
        const lease = db.prepare("select * from ops_leases where task_id = ? and state = 'active'").get(id) as LeaseRow | undefined;
        if (lease) endLease(lease, "revoked", "cancelled by the owner");
        finish(id, "cancelled", `cancelled by ${actor}`, null);
        audit(actor, "Ops task cancelled", id);
        return task(id)!;
      });
    },

    tasks(limit = 100): OpsTask[] {
      return (db.prepare("select * from ops_tasks order by created_at desc limit ?").all(Math.min(500, limit)) as Row[]).map(toTask);
    },
    task,

    createEnrolment(actor: string): { token: string; expiresAt: number } {
      const token = newToken();
      const expiresAt = clock() + opsLimits.enrolmentMs;
      db.prepare("insert into ops_enrolments (token_hash, expires_at, used_at, created_by, created_at) values (?, ?, null, ?, ?)").run(hashToken(token), expiresAt, actor, clock());
      audit(actor, "Ops worker enrolment created", `Expires ${new Date(expiresAt).toISOString()}`);
      return { token, expiresAt };
    },

    workers() {
      const now = clock();
      return (db.prepare("select * from ops_workers order by created_at").all() as WorkerRow[]).map((w) => ({
        id: w.id, name: w.name, createdAt: w.created_at, revokedAt: w.revoked_at, lastSeen: w.last_seen,
        online: w.revoked_at === null && w.last_seen !== null && now - w.last_seen < ONLINE_MS,
      }));
    },

    revoke(actor: string, workerId: string): boolean {
      return atomically(() => {
        const changed = db.prepare("update ops_workers set revoked_at = ? where id = ? and revoked_at is null").run(clock(), workerId);
        if (Number(changed.changes) !== 1) return false;
        for (const lease of db.prepare("select * from ops_leases where worker_id = ? and state = 'active'").all(workerId) as LeaseRow[]) {
          endLease(lease, "revoked", "the ops worker was revoked");
          finish(lease.task_id, "failed", "the ops worker was revoked during this task; not rerun", null);
        }
        audit(actor, "Ops worker revoked", workerId);
        return true;
      });
    },

    // ---- The ops worker ---------------------------------------------------------------------------------------------

    enrol(token: string, name: string): { workerId: string; secret: string } {
      if (!rateOk("enrol", ENROL_PER_MINUTE)) throw new OpsError(429, "rate_limited");
      return atomically(() => {
        const now = clock();
        const used = db.prepare("update ops_enrolments set used_at = ? where token_hash = ? and used_at is null and expires_at > ?").run(now, hashToken(token), now);
        if (Number(used.changes) !== 1) throw new OpsError(401, "enrolment_invalid");
        const workerId = `ow-${randomBytes(8).toString("hex")}`;
        const secret = newToken();
        const salt = randomBytes(16).toString("hex");
        db.prepare("insert into ops_workers (id, name, salt, secret_hash, created_at, revoked_at, last_seen) values (?, ?, ?, ?, ?, null, null)").run(workerId, name, salt, secretHash(salt, secret), now);
        audit(workerId, "Ops worker enrolled", name);
        return { workerId, secret };
      });
    },

    /** `authorization: Bearer ow-<id>.<secret>`. Anything else, including a desktop worker's credential, gets null. */
    authenticate(header: string | null): WorkerRow | null {
      const m = /^Bearer (ow-[a-z0-9]{6,40})\.([A-Za-z0-9_-]{32,128})$/.exec(header ?? "");
      if (!m) return null;
      const row = db.prepare("select * from ops_workers where id = ?").get(m[1]!) as WorkerRow | undefined;
      const ok = sameHex(row?.secret_hash ?? "00", secretHash(row?.salt ?? "none", m[2]!));
      if (!row || !ok || row.revoked_at !== null) return null;
      return row;
    },

    allow(workerId: string): boolean { return rateOk(`w:${workerId}`, opsLimits.requestsPerMinute); },

    claim(worker: WorkerRow, _body: z.infer<typeof opsClaimRequest>): { task: null | { taskId: string; attempt: number; leaseId: string; leaseToken: string; leaseExpiresAt: number; title: string; steps: OpsStep[] }; retryAfterMs: number } {
      if (!options.paused?.()) pullSys();
      return atomically(() => {
        const now = clock();
        db.prepare("update ops_workers set last_seen = ? where id = ?").run(now, worker.id);
        sweep();
        if (options.paused?.()) return { task: null, retryAfterMs: 60_000 };
        if (db.prepare("select 1 from ops_leases where worker_id = ? and state = 'active'").get(worker.id)) return { task: null, retryAfterMs: 30_000 };
        const next = db.prepare("select * from ops_tasks where state = 'queued' order by created_at, id limit 1").get() as Row | undefined;
        if (!next) return { task: null, retryAfterMs: 30_000 };
        const t = toTask(next);
        const attempt = t.attempt + 1;
        const leaseId = `ol-${randomBytes(10).toString("hex")}`;
        const leaseToken = newToken();
        const deadline = now + t.steps.length * opsLimits.perStepMs + opsLimits.leaseMs;
        const expiresAt = Math.min(now + opsLimits.leaseMs, deadline);
        db.prepare("update ops_tasks set state = 'running', attempt = ? where id = ? and state = 'queued'").run(attempt, t.id);
        db.prepare(`insert into ops_leases (lease_id, task_id, attempt, worker_id, token_hash, state, expires_at, deadline, created_at, started_at, ended_at, end_reason)
          values (?, ?, ?, ?, ?, 'active', ?, ?, ?, null, null, null)`).run(leaseId, t.id, attempt, worker.id, hashToken(leaseToken), expiresAt, deadline, now);
        return { task: { taskId: t.id, attempt, leaseId, leaseToken, leaseExpiresAt: expiresAt, title: t.title, steps: t.steps }, retryAfterMs: 0 };
      });
    },

    /**
     * The check immediately before each step (the desktop worker's `jobs/start`): the credential is still valid, the lease
     * is this worker's, active and unexpired, and the task is not cancelled and not under the global stop. A refusal's
     * clean-up is committed before it is returned. On success the lease runs from now.
     */
    start(worker: WorkerRow, body: z.infer<typeof opsStartRequest>): { ok: true; expiresAt: number; validForMs: number } {
      return atomically(() => {
        const current = db.prepare("select revoked_at from ops_workers where id = ?").get(worker.id) as { revoked_at: number | null } | undefined;
        if (!current || current.revoked_at !== null) throw new OpsError(401, "unauthorised");
        const lease = fenced(worker, body);
        const t = task(lease.task_id);
        if (!t || t.state !== "running") { endLease(lease, "revoked", "the task is no longer running"); throw new Committed(new OpsError(409, "cancelled")); }
        if (body.step >= t.steps.length) throw new OpsError(400, "no_such_step");
        if (options.paused?.()) {
          endLease(lease, "revoked", "paused before the step started");
          finish(t.id, "failed", "Mission Control's global stop was engaged before a step started; not rerun", null);
          throw new Committed(new OpsError(409, "paused"));
        }
        const now = clock();
        const expiresAt = Math.min(now + opsLimits.leaseMs, lease.deadline);
        db.prepare("update ops_leases set expires_at = ?, started_at = coalesce(started_at, ?) where lease_id = ? and state = 'active'").run(expiresAt, now, lease.lease_id);
        return { ok: true as const, expiresAt, validForMs: expiresAt - now };
      });
    },

    /** The graded steps. Each must be the task's own operation, in order; the task's state follows from the grades. */
    complete(worker: WorkerRow, body: z.infer<typeof opsCompleteRequest>): { ok: true; state: OpsTaskState } {
      return atomically(() => {
        const lease = fenced(worker, body);
        const t = task(lease.task_id)!;
        if (body.steps.length > t.steps.length || body.steps.some((s, i) => s.op !== t.steps[i]!.op)) throw new OpsError(400, "steps_mismatch");
        const steps: StepResult[] = body.steps.map((s) => ({ op: s.op, status: s.status, evidence: s.evidence }));
        const graded = gradeTask(steps.map((s) => s.status));
        const state: OpsTaskState = steps.length < t.steps.length && graded !== "failed" ? "unverified" : graded;
        endLease(lease, "completed", "completed");
        finish(t.id, state, null, steps);
        return { ok: true as const, state };
      });
    },

    fail(worker: WorkerRow, body: z.infer<typeof opsFailRequest>): { ok: true } {
      return atomically(() => {
        const lease = fenced(worker, body);
        endLease(lease, "failed", body.reason);
        finish(lease.task_id, "failed", body.reason.slice(0, 300) || "the ops worker reported a failure", null);
        return { ok: true as const };
      });
    },
  };
}
export type OpsStore = ReturnType<typeof createOpsStore>;
