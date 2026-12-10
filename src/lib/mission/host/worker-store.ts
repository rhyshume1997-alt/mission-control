import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { writeAudit } from "./auth.ts";
import { hashToken, newToken } from "./crypto.ts";
import {
  jobSchema, subscriptionExecutors, workerLimits,
  type Artefact, type ExecutorId, type Job, type Usage,
  type checkpointRequest, type claimRequest, type completeRequest, type failRequest, type heartbeatRequest, type logAppend, type startRequest,
} from "../workers/protocol.ts";

/**
 * Mission Control's side of the desktop worker (the execution plane). Workers pull jobs; nothing here connects out.
 *
 * Every write about a job must present the lease it was given at claim time. A lease is refused once it has expired, been
 * revoked or been superseded by a later attempt (fencing), so a worker that lost its lease can never publish logs or a result.
 * The task queue itself (approvals, budgets, the global stop) stays in the agents store and is injected here as `WorkerQueue`.
 */
export { workerMigration } from "./worker-migration.ts";
export { workerStartSql } from "./rc3-migration.ts";

/** A job as the agents store hands it out. Lease fields and the resume checkpoint are added here. */
export type QueueJob = Omit<Job, "leaseId" | "leaseToken" | "leaseExpiresAt" | "resume">;
export type ClaimFilter = { workerId: string; pairs: { executor: ExecutorId; model: string | null }[]; /** What the worker declared it supports (see workerCapabilities). */ capabilities: string[]; /** The worker's own Claude Code isolation fingerprint and CLI version, when it reported them. */ policy?: { claude: string; claudeVersion: string | null } };
/**
 * What the agents store must provide. `claim` must be atomic (take one queued, approved, in-budget task matching the filter
 * and mark it running for this attempt) and must return null under the global stop. `fail` and `complete` must ignore a task
 * that is no longer running for that attempt. `cancelled` reports an owner cancel or global stop for a running attempt.
 */
export type WorkerQueue = {
  claim(filter: ClaimFilter): QueueJob | null;
  complete(taskId: string, attempt: number, result: { output: string; usage: Usage; artefacts: Artefact[]; workerId: string }): void;
  /** `nothingRan`: refused before any tool was launched for this attempt, so its reservation is released, not charged. */
  fail(taskId: string, attempt: number, reason: string, retryable: boolean, nothingRan?: boolean): void;
  cancelled(taskId: string, attempt: number): boolean;
  /** True under the global stop or while the workforce gate is closed. */
  paused?(): boolean;
  /** True when this task is a restricted Claude Code step of device work, which only a worker that isolates it may start. */
  requiresIsolation?(taskId: string): boolean;
};

export class WorkerError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message?: string) {
    super(message ?? code);
    this.status = status;
    this.code = code;
  }
}
/** A refusal whose clean-up (an ended lease, a task back in the queue) must be committed before the refusal is returned. */
class Refusal extends Error {
  error: WorkerError;
  constructor(error: WorkerError) {
    super(error.message);
    this.error = error;
  }
}

export type WorkerRow = { id: string; name: string; salt: string; secret_hash: string; created_at: number; created_by: string; revoked_at: number | null; last_seen: number | null; resources: string | null; executors: string | null };
type LeaseRow = {
  lease_id: string; task_id: string; attempt: number; worker_id: string; token_hash: string; executor: string; state: string;
  expires_at: number; deadline: number; created_at: number; max_log_bytes: number; log_bytes: number; log_truncated: number;
  /** When Mission Control first allowed the tool to start (`jobs/start`). Null until then. */
  started_at: number | null;
};
type LeaseAuth = { leaseId: string; leaseToken: string };

export type WorkerStoreOptions = {
  queue: WorkerQueue;
  clock?: () => number;
  /** Audit sink. Defaults to the host audit log. */
  audit?: (actor: string, action: string, detail: string) => void;
};

const ORPHAN_GRACE_MS = 30_000;
const ONLINE_MS = 45_000;
const DEADLINE_GRACE_MS = 60_000;
const ENROL_ATTEMPTS_PER_MINUTE = 20;
const MAX_ACTIVE_PER_WORKER = 2;

function secretHash(salt: string, secret: string): string {
  return createHash("sha256").update(`${salt}:${secret}`).digest("hex");
}
function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}
const parseJson = (s: string | null): unknown => {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
};

export function createWorkerStore(db: DatabaseSync, options: WorkerStoreOptions) {
  const clock = options.clock ?? Date.now;
  const queue = options.queue;
  const audit = options.audit ?? ((actor: string, action: string, detail: string) => writeAudit(db, actor, action, detail));
  const windows = new Map<string, number[]>();
  /** Workers that asked for work without the start check, so the owner can be told to upgrade them. In memory only. */
  const outdated = new Map<string, number>();
  /** What each lease's worker declared at claim. Not kept across a restart: a restricted device step then fails closed at start. */
  const leaseCapabilities = new Map<string, string[]>();

  /**
   * One immediate transaction. A `Refusal` commits what was done (the clean-up that goes with the refusal) and then
   * throws its error; anything else rolls back. Joins a transaction that is already open.
   */
  function atomically<T>(body: () => T): T {
    if (db.isTransaction) {
      try { return body(); } catch (error) { throw error instanceof Refusal ? error.error : error; }
    }
    db.exec("begin immediate");
    try {
      const out = body();
      db.exec("commit");
      return out;
    } catch (error) {
      if (error instanceof Refusal && db.isTransaction) { db.exec("commit"); throw error.error; }
      if (db.isTransaction) db.exec("rollback");
      throw error;
    }
  }

  function rateOk(key: string, perMinute: number): boolean {
    const now = clock();
    const hits = (windows.get(key) ?? []).filter((t) => now - t < 60_000);
    if (hits.length >= perMinute) { windows.set(key, hits); return false; }
    hits.push(now);
    windows.set(key, hits);
    return true;
  }

  function endLease(lease: LeaseRow, state: "completed" | "failed" | "expired" | "revoked", reason: string) {
    db.prepare("update worker_leases set state = ?, ended_at = ?, end_reason = ? where lease_id = ? and state = 'active'").run(state, clock(), reason.slice(0, 300), lease.lease_id);
  }

  /** Expire leases that ran out of time. Expired leases go back to the queue as retryable; a job past its deadline is a timeout. */
  function sweep(): number {
    const now = clock();
    const stale = db.prepare("select * from worker_leases where state = 'active' and (expires_at <= ? or deadline <= ?)").all(now, now) as LeaseRow[];
    for (const lease of stale) {
      const timedOut = lease.deadline <= now;
      const reason = timedOut ? "the job ran past its time limit" : "the worker stopped renewing its lease";
      endLease(lease, "expired", reason);
      queue.fail(lease.task_id, lease.attempt, reason, !timedOut, lease.started_at === null);
    }
    db.prepare("delete from worker_enrolments where expires_at < ?").run(now - 24 * 3600_000);
    return stale.length;
  }

  /** The fencing check. Returns the lease only if it belongs to this worker, matches its token and is still active. */
  function fenced(worker: WorkerRow, auth: LeaseAuth, allowEnded?: "completed" | "failed"): LeaseRow {
    const lease = db.prepare("select * from worker_leases where lease_id = ?").get(auth.leaseId) as LeaseRow | undefined;
    if (!lease || lease.worker_id !== worker.id || !sameHex(lease.token_hash, hashToken(auth.leaseToken))) throw new WorkerError(409, "lease_lost");
    if (allowEnded && lease.state === allowEnded) return lease;
    if (lease.state !== "active") throw new WorkerError(409, "lease_lost");
    if (lease.expires_at <= clock() || lease.deadline <= clock()) {
      sweep();
      throw new WorkerError(409, "lease_lost");
    }
    return lease;
  }

  /** Extends a lease that is still active and unexpired. Throws `lease_lost` if the update matched no row. */
  function renew(lease: LeaseRow): { expiresAt: number; validForMs: number } {
    const now = clock();
    const expiresAt = Math.min(now + workerLimits.leaseMs, lease.deadline);
    const res = db.prepare("update worker_leases set expires_at = ? where lease_id = ? and state = 'active' and expires_at > ? and deadline > ?").run(expiresAt, lease.lease_id, now, now);
    if (Number(res.changes) !== 1) throw new WorkerError(409, "lease_lost");
    return { expiresAt, validForMs: Math.max(0, expiresAt - now) };
  }

  /**
   * Ends the lease of a cancelled or stopped attempt. The task itself was normally cancelled already (and ignores this);
   * a step whose plan was stopped while its chain was being created is settled here as a final failure, so it neither
   * runs nor waits for ever.
   */
  function endCancelled(lease: LeaseRow, reason: string): void {
    endLease(lease, "revoked", reason);
    queue.fail(lease.task_id, lease.attempt, reason, false, lease.started_at === null);
  }

  /**
   * Checkpoints and results are accepted only for a lease whose tool Mission Control allowed to start. The worker says it
   * did work it was never allowed to start, so what it used is unknown and the reservation is charged, not released.
   */
  function requireStarted(lease: LeaseRow): void {
    if (lease.started_at !== null) return;
    endLease(lease, "revoked", "a result or checkpoint arrived for a job Mission Control never allowed to start");
    queue.fail(lease.task_id, lease.attempt, "the worker reported work for a job it was never allowed to start", true);
    throw new Refusal(new WorkerError(409, "not_started"));
  }

  function activeLeases(workerId: string): LeaseRow[] {
    return db.prepare("select * from worker_leases where worker_id = ? and state = 'active'").all(workerId) as LeaseRow[];
  }

  return {
    sweep,

    /** Owner: a single-use enrolment token, valid for 15 minutes. Only its hash is stored. */
    createEnrolment(actor: string): { token: string; expiresAt: number } {
      const token = newToken();
      const expiresAt = clock() + workerLimits.enrolmentMs;
      db.prepare("insert into worker_enrolments (token_hash, expires_at, used_at, created_by, created_at) values (?, ?, null, ?, ?)").run(hashToken(token), expiresAt, actor, clock());
      audit(actor, "Worker enrolment created", `Expires ${new Date(expiresAt).toISOString()}`);
      return { token, expiresAt };
    },

    /** Worker: exchange an enrolment token for a worker id and secret. The secret is shown once and stored salted and hashed. */
    enrol(token: string, name: string): { workerId: string; secret: string } {
      if (!rateOk("enrol", ENROL_ATTEMPTS_PER_MINUTE)) throw new WorkerError(429, "rate_limited");
      const now = clock();
      const used = db.prepare("update worker_enrolments set used_at = ? where token_hash = ? and used_at is null and expires_at > ?").run(now, hashToken(token), now);
      if (Number(used.changes) !== 1) throw new WorkerError(401, "enrolment_invalid");
      const workerId = `wk-${randomBytes(8).toString("hex")}`;
      const secret = newToken();
      const salt = randomBytes(16).toString("hex");
      db.prepare("insert into workers (id, name, salt, secret_hash, created_at, created_by, revoked_at, last_seen, resources, executors) values (?, ?, ?, ?, ?, 'enrolment', null, null, null, null)")
        .run(workerId, name, salt, secretHash(salt, secret), now);
      audit(workerId, "Worker enrolled", name);
      return { workerId, secret };
    },

    /** Worker: `authorization: Bearer <workerId>.<secret>`. Revoked or unknown workers get null. */
    authenticate(header: string | null): WorkerRow | null {
      const m = /^Bearer (wk-[a-z0-9]{6,40})\.([A-Za-z0-9_-]{32,128})$/.exec(header ?? "");
      if (!m) return null;
      const row = db.prepare("select * from workers where id = ?").get(m[1]!) as WorkerRow | undefined;
      const ok = sameHex(row?.secret_hash ?? "00", secretHash(row?.salt ?? "none", m[2]!));
      if (!row || !ok || row.revoked_at !== null) return null;
      return row;
    },

    /**
     * Per-worker request limits, one allowance per kind of traffic so that none can crowd out another: logs, claims,
     * checkpoints and results; heartbeats; start checks; and cancel notices (see `pendingCancels`).
     */
    allow(workerId: string, kind: "general" | "heartbeat" | "start" | "cancel" = "general"): boolean {
      if (kind === "heartbeat") return rateOk(`h:${workerId}`, workerLimits.heartbeatsPerMinute);
      if (kind === "start") return rateOk(`s:${workerId}`, workerLimits.startChecksPerMinute);
      if (kind === "cancel") return rateOk(`x:${workerId}`, workerLimits.cancelNoticesPerMinute);
      return rateOk(`w:${workerId}`, workerLimits.requestsPerMinute);
    },

    /**
     * The worker's active leases whose attempt was cancelled or stopped. Read only (the cancel itself is already durable
     * on the task; the lease ends when the worker reports or the lease expires). Sent with a rate-limited reply, under its
     * own allowance, so a worker whose other allowances are used up still hears of a cancel at once.
     */
    pendingCancels(workerId: string): string[] {
      return activeLeases(workerId).filter((l) => l.expires_at > clock() && queue.cancelled(l.task_id, l.attempt)).map((l) => l.lease_id).slice(0, 8);
    },

    heartbeat(worker: WorkerRow, body: z.infer<typeof heartbeatRequest>): { cancel: string[]; lost: string[]; renewed: { leaseId: string; expiresAt: number }[]; pauseClaims: boolean } {
      const now = clock();
      sweep();
      db.prepare("update workers set last_seen = ?, resources = ?, executors = ? where id = ?").run(now, JSON.stringify(body.resources), JSON.stringify(body.executors), worker.id);
      const cancel: string[] = [];
      const lost: string[] = [];
      const renewed: { leaseId: string; expiresAt: number }[] = [];
      const reported = new Set<string>();
      for (const auth of body.running) {
        reported.add(auth.leaseId);
        let lease: LeaseRow;
        try { lease = fenced(worker, auth); } catch { lost.push(auth.leaseId); continue; }
        if (queue.cancelled(lease.task_id, lease.attempt)) { cancel.push(lease.lease_id); continue; }
        try { renewed.push({ leaseId: lease.lease_id, ...renew(lease) }); } catch { lost.push(lease.lease_id); }
      }
      // A lease the worker no longer reports (for example a claim reply lost in transit) goes back to the queue.
      for (const lease of activeLeases(worker.id)) {
        if (reported.has(lease.lease_id) || now - lease.created_at < ORPHAN_GRACE_MS) continue;
        endLease(lease, "expired", "the worker is not running this job");
        queue.fail(lease.task_id, lease.attempt, "the worker is not running this job", true, lease.started_at === null);
      }
      return { cancel: cancel.slice(0, 8), lost: lost.slice(0, 8), renewed, pauseClaims: queue.paused?.() ?? false };
    },

    claim(worker: WorkerRow, body: z.infer<typeof claimRequest>): { job: Job | null; retryAfterMs: number } {
      sweep();
      // A worker that does not check with Mission Control immediately before launching gets no jobs until it is upgraded.
      if (!body.capabilities?.includes("start_check")) {
        if (!outdated.has(worker.id)) audit(worker.id, "Worker needs upgrading", "It asked for work without the start check, so it is given none.");
        outdated.set(worker.id, clock());
        return { job: null, retryAfterMs: 60_000 };
      }
      outdated.delete(worker.id);
      if (queue.paused?.()) return { job: null, retryAfterMs: 60_000 };
      if (activeLeases(worker.id).length >= MAX_ACTIVE_PER_WORKER) return { job: null, retryAfterMs: workerLimits.heartbeatMs };
      if (body.admissible.length === 0) return { job: null, retryAfterMs: workerLimits.heartbeatMs };
      const pairs = body.admissible.map((p) => ({ executor: p.executor, model: p.model }));
      const taken = queue.claim({ workerId: worker.id, pairs, capabilities: body.capabilities ?? [], ...(body.policy ? { policy: body.policy } : {}) });
      if (!taken) return { job: null, retryAfterMs: workerLimits.heartbeatMs * 2 };
      // Second line of defence: the queue is trusted to filter, but authority is re-checked here.
      if (subscriptionExecutors.includes(taken.executor) && !taken.ownerInitiated) {
        queue.fail(taken.taskId, taken.attempt, "subscription executors only run jobs the owner started", false, true);
        return { job: null, retryAfterMs: 0 };
      }
      if (!pairs.some((p) => p.executor === taken.executor && p.model === taken.model)) {
        queue.fail(taken.taskId, taken.attempt, "the queue offered a job this worker did not ask for", true, true);
        return { job: null, retryAfterMs: workerLimits.heartbeatMs };
      }
      // Creative work names the worker's own creative workspace, so only a worker that knows about it may be given it.
      if (taken.workspace.creative && !body.capabilities?.includes("creative_workspace")) {
        queue.fail(taken.taskId, taken.attempt, "this worker needs updating before it can run creative work", true, true);
        return { job: null, retryAfterMs: workerLimits.heartbeatMs };
      }
      const now = clock();
      const leaseId = `ls-${randomBytes(10).toString("hex")}`;
      const leaseToken = newToken();
      const deadline = now + taken.limits.timeoutMs + DEADLINE_GRACE_MS;
      const leaseExpiresAt = Math.min(now + workerLimits.leaseMs, deadline);
      const checkpoint = db.prepare("select payload from worker_checkpoints where task_id = ?").get(taken.taskId) as { payload: string } | undefined;
      // A worker that does not say it can continue sessions is given the job without the session fields, so it runs as a new session.
      const { sessionKey: _key, resumeSessionId: _id, ...withoutResume } = taken;
      const parsed = jobSchema.safeParse({ ...(body.capabilities?.includes("resume_sessions") ? taken : withoutResume), leaseId, leaseToken, leaseExpiresAt, resume: (parseJson(checkpoint?.payload ?? null) as Record<string, unknown> | null) ?? null });
      if (!parsed.success) {
        queue.fail(taken.taskId, taken.attempt, "the job could not be sent to a worker", false, true);
        return { job: null, retryAfterMs: 0 };
      }
      try {
        db.prepare(`insert into worker_leases (lease_id, task_id, attempt, worker_id, token_hash, executor, state, expires_at, deadline, created_at, ended_at, end_reason, max_log_bytes, log_bytes, log_truncated)
          values (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, null, null, ?, 0, 0)`)
          .run(leaseId, taken.taskId, taken.attempt, worker.id, hashToken(leaseToken), taken.executor, leaseExpiresAt, deadline, now, taken.limits.maxLogBytes);
      } catch {
        queue.fail(taken.taskId, taken.attempt, "the task already has an active lease", true, true);
        return { job: null, retryAfterMs: workerLimits.heartbeatMs };
      }
      leaseCapabilities.set(leaseId, body.capabilities ?? []);
      return { job: parsed.data, retryAfterMs: 0 };
    },

    /**
     * Worker: the last check before a tool is launched, and again as soon as it runs. A claim reply can be in transit while
     * the owner cancels the task, engages the global stop or the lease runs out; the worker launches nothing unless this
     * succeeds, and kills the tool if the second check is refused. In one immediate transaction: the worker's credential,
     * the lease (this attempt, still active, unexpired), the cancel, stop and pause gates, then a renewal that must match
     * exactly one row. A refusal's clean-up is committed before the refusal is returned. On success the start is recorded
     * against the lease (checkpoints and results need it) and the lease runs from now.
     */
    start(worker: WorkerRow, body: z.infer<typeof startRequest>): { ok: true; expiresAt: number; validForMs: number } {
      return atomically(() => {
        const current = db.prepare("select revoked_at from workers where id = ?").get(worker.id) as { revoked_at: number | null } | undefined;
        if (!current || current.revoked_at !== null) throw new WorkerError(401, "unauthorised");
        const now = clock();
        const lease = db.prepare("select * from worker_leases where lease_id = ?").get(body.leaseId) as LeaseRow | undefined;
        if (!lease || lease.worker_id !== worker.id || !sameHex(lease.token_hash, hashToken(body.leaseToken)) || lease.state !== "active") throw new WorkerError(409, "lease_lost");
        if (lease.expires_at <= now || lease.deadline <= now) {
          const timedOut = lease.deadline <= now;
          endLease(lease, "expired", timedOut ? "the job ran past its time limit" : "the worker stopped renewing its lease");
          queue.fail(lease.task_id, lease.attempt, timedOut ? "the job ran past its time limit" : "the worker stopped renewing its lease", !timedOut, lease.started_at === null);
          throw new Refusal(new WorkerError(409, "lease_lost"));
        }
        if (queue.cancelled(lease.task_id, lease.attempt)) {
          endCancelled(lease, lease.started_at === null ? "cancelled before the tool was launched" : "cancelled as the tool was launched");
          throw new Refusal(new WorkerError(409, "cancelled"));
        }
        if (queue.requiresIsolation?.(lease.task_id) && !leaseCapabilities.get(lease.lease_id)?.includes("claude_isolation_v1")) {
          endLease(lease, "revoked", "the worker does not isolate Claude Code");
          queue.fail(lease.task_id, lease.attempt, "this step needs a desktop worker that holds Claude Code to reading only", true, lease.started_at === null);
          throw new Refusal(new WorkerError(409, "isolation_required"));
        }
        if (queue.paused?.()) {
          endLease(lease, "revoked", "paused before the tool was launched");
          queue.fail(lease.task_id, lease.attempt, "Mission Control paused new work before the tool was launched", true, lease.started_at === null);
          throw new Refusal(new WorkerError(409, "paused"));
        }
        const expiresAt = Math.min(now + workerLimits.leaseMs, lease.deadline);
        const res = db.prepare("update worker_leases set expires_at = ?, started_at = coalesce(started_at, ?) where lease_id = ? and state = 'active' and expires_at > ? and deadline > ?")
          .run(expiresAt, now, lease.lease_id, now, now);
        if (Number(res.changes) !== 1) throw new WorkerError(409, "lease_lost");
        return { ok: true as const, expiresAt, validForMs: expiresAt - now };
      });
    },

    /** Idempotent by (task, attempt, seq, line). A retried batch is accepted without being stored twice. */
    appendLog(worker: WorkerRow, body: z.infer<typeof logAppend>): { ok: true; cancel: boolean } {
      const lease = fenced(worker, body);
      // Cancelled, stopped or (for device work) revoked or unreadable: nothing is stored and the lease is not renewed. The
      // worker is told to stop; its next result or check ends the lease.
      if (queue.cancelled(lease.task_id, lease.attempt)) return { ok: true, cancel: true };
      const now = clock();
      let bytes = lease.log_bytes;
      let truncated = lease.log_truncated === 1;
      const insert = db.prepare("insert or ignore into worker_logs (task_id, attempt, seq, line_no, line, at) values (?, ?, ?, ?, ?, ?)");
      body.lines.forEach((line, i) => {
        if (truncated) return;
        const size = Buffer.byteLength(line) + 1;
        if (bytes + size > lease.max_log_bytes) {
          truncated = true;
          insert.run(lease.task_id, lease.attempt, body.seq, i, "[log truncated: the job's log limit was reached]", now);
          return;
        }
        if (Number(insert.run(lease.task_id, lease.attempt, body.seq, i, line, now).changes) === 1) bytes += size;
      });
      db.prepare("update worker_leases set log_bytes = ?, log_truncated = ? where lease_id = ?").run(bytes, truncated ? 1 : 0, lease.lease_id);
      db.prepare("delete from worker_logs where rowid <= (select max(rowid) - ? from worker_logs)").run(workerLimits.logRowsTotal);
      try { renew(lease); } catch { /* the lines are kept; the worker learns the lease is gone at its next call */ }
      return { ok: true, cancel: queue.cancelled(lease.task_id, lease.attempt) };
    },

    /** Accepted only for a started, uncancelled attempt; a checkpoint for a cancelled one ends its lease and is refused. */
    checkpoint(worker: WorkerRow, body: z.infer<typeof checkpointRequest>): { ok: true; cancel: boolean } {
      return atomically(() => {
        const lease = fenced(worker, body);
        if (queue.cancelled(lease.task_id, lease.attempt)) {
          endCancelled(lease, "cancelled while the tool was running");
          throw new Refusal(new WorkerError(409, "cancelled"));
        }
        requireStarted(lease);
        db.prepare("insert into worker_checkpoints (task_id, attempt, payload, at) values (?, ?, ?, ?) on conflict(task_id) do update set attempt = excluded.attempt, payload = excluded.payload, at = excluded.at")
          .run(lease.task_id, lease.attempt, JSON.stringify(body.payload), clock());
        renew(lease);
        return { ok: true as const, cancel: false };
      });
    },

    /**
     * Idempotent: a retried completion of a completed lease succeeds without completing the task twice. Refused for a
     * cancelled or stopped attempt and for one Mission Control never allowed to start. The check, the end of the lease and
     * the task's completion are one transaction: a cancel cannot land between them, and a failure part-way leaves the
     * lease active so the worker's retry is accepted.
     */
    complete(worker: WorkerRow, body: z.infer<typeof completeRequest>): { ok: true; cancel: boolean } {
      atomically(() => {
        const l = fenced(worker, body, "completed");
        if (l.state === "completed") return;
        if (queue.cancelled(l.task_id, l.attempt)) {
          endCancelled(l, "cancelled before the result arrived");
          throw new Refusal(new WorkerError(409, "cancelled"));
        }
        requireStarted(l);
        const res = db.prepare("update worker_leases set state = 'completed', ended_at = ?, end_reason = 'completed' where lease_id = ? and state = 'active'").run(clock(), l.lease_id);
        if (Number(res.changes) !== 1) throw new WorkerError(409, "lease_lost");
        // The task itself ignores a result for an attempt that is no longer running, so a late result never marks it done.
        queue.complete(l.task_id, l.attempt, { output: body.output, usage: body.usage, artefacts: body.artefacts, workerId: worker.id });
        db.prepare("delete from worker_checkpoints where task_id = ?").run(l.task_id);
      });
      return { ok: true, cancel: false };
    },

    fail(worker: WorkerRow, body: z.infer<typeof failRequest>): { ok: true; cancel: boolean } {
      const lease = fenced(worker, body, "failed");
      if (lease.state === "failed") return { ok: true, cancel: false };
      endLease(lease, "failed", body.reason);
      // The worker launches a tool only after the start check succeeds, so a lease never started ran nothing.
      if (!queue.cancelled(lease.task_id, lease.attempt)) queue.fail(lease.task_id, lease.attempt, body.reason, body.retryable, lease.started_at === null);
      return { ok: true, cancel: false };
    },

    /** Owner: workers with their last reported resources and current leases. Secrets and hashes are never returned. */
    list() {
      const now = clock();
      const rows = db.prepare("select * from workers order by created_at").all() as WorkerRow[];
      return rows.map((w) => ({
        id: w.id, name: w.name, createdAt: w.created_at, revokedAt: w.revoked_at, lastSeen: w.last_seen,
        online: w.revoked_at === null && w.last_seen !== null && now - w.last_seen < ONLINE_MS,
        /** It asked for work without the start check in the last ten minutes: it gets no jobs until it is upgraded. */
        upgradeNeeded: (outdated.get(w.id) ?? -Infinity) > now - 600_000,
        resources: parseJson(w.resources), executors: parseJson(w.executors),
        leases: activeLeases(w.id).map((l) => ({ leaseId: l.lease_id, taskId: l.task_id, attempt: l.attempt, executor: l.executor, expiresAt: l.expires_at })),
      }));
    },

    /** Owner: revoke at once. The worker's credential stops working and its leases go back to the queue. */
    revoke(workerId: string, actor: string): boolean {
      const changed = db.prepare("update workers set revoked_at = ? where id = ? and revoked_at is null").run(clock(), workerId);
      if (Number(changed.changes) !== 1) return false;
      for (const lease of activeLeases(workerId)) {
        endLease(lease, "revoked", "the worker was revoked");
        queue.fail(lease.task_id, lease.attempt, "the worker was revoked", true, lease.started_at === null);
      }
      audit(actor, "Worker revoked", workerId);
      return true;
    },

    /** Owner: a job's log, oldest first, up to `limit` lines from the end. */
    logs(taskId: string, attempt: number | null, limit = 2000): { attempt: number; line: string; at: number }[] {
      const rows = (attempt === null
        ? db.prepare("select attempt, line, at from worker_logs where task_id = ? order by attempt desc, seq desc, line_no desc limit ?").all(taskId, limit)
        : db.prepare("select attempt, line, at from worker_logs where task_id = ? and attempt = ? order by seq desc, line_no desc limit ?").all(taskId, attempt, limit)) as { attempt: number; line: string; at: number }[];
      return rows.reverse();
    },

    /** For the agents store: the lease state of a task, so the UI can show which worker is running it. */
    leaseFor(taskId: string): { workerId: string; attempt: number; expiresAt: number } | null {
      const row = db.prepare("select worker_id, attempt, expires_at from worker_leases where task_id = ? and state = 'active'").get(taskId) as { worker_id: string; attempt: number; expires_at: number } | undefined;
      return row ? { workerId: row.worker_id, attempt: row.attempt, expiresAt: row.expires_at } : null;
    },
  };
}
export type WorkerStore = ReturnType<typeof createWorkerStore>;
