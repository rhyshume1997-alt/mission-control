import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { createFakeQueue, fakeJob } from "../workers/fake-queue.ts";
import type { QueueJob } from "./worker-store.ts";
import { createWorkerStore, workerMigration, workerStartSql, WorkerError, type WorkerRow } from "./worker-store.ts";

const GiB = 1024 ** 3;
const resources = (at: number) => ({ ramFreeBytes: 20 * GiB, ramTotalBytes: 32 * GiB, vramFreeBytes: 14 * GiB, vramTotalBytes: 16 * GiB, gpuUtil: 2, mode: "Dev" as const, at });
const pair = { executor: "ollama" as const, model: "qwen2.5-coder:14b" };

function setup(jobs: QueueJob[] = [fakeJob()], extra: { requiresIsolation?: (taskId: string) => boolean } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(workerMigration.sql);
  db.exec(workerStartSql);
  let now = 1_000_000;
  const audits: string[] = [];
  const fq = createFakeQueue(jobs);
  const store = createWorkerStore(db, { queue: { ...fq.queue, ...extra }, clock: () => now, audit: (actor, action) => audits.push(`${actor}: ${action}`) });
  const { token } = store.createEnrolment("owner@example.test");
  const { workerId, secret } = store.enrol(token, "Desktop");
  const worker = store.authenticate(`Bearer ${workerId}.${secret}`) as WorkerRow;
  return { db, store, fq, worker, workerId, secret, audits, tick: (ms: number) => { now += ms; }, now: () => now };
}
/** Claims one job; by default also passes the start check, as a current worker does before it launches anything. */
const claimOne = (s: ReturnType<typeof setup>, started = true) => {
  const r = s.store.claim(s.worker, { capabilities: ["start_check"], resources: resources(s.now()), admissible: [pair] });
  assert.ok(r.job, "expected a job");
  if (started) s.store.start(s.worker, { leaseId: r.job.leaseId, leaseToken: r.job.leaseToken });
  return r.job;
};
it("a restricted device Claude step is started only by a worker that declared claude_isolation_v1", () => {
  const claim = (caps: string[]) => {
    const s = setup([fakeJob({ executor: "claude_code", model: null, ownerInitiated: true })], { requiresIsolation: () => true });
    const r = s.store.claim(s.worker, { capabilities: caps as never, resources: resources(s.now()), admissible: [{ executor: "claude_code", model: null }] });
    assert.ok(r.job);
    return { s, job: r.job };
  };
  const old = claim(["start_check"]);
  assert.throws(() => old.s.store.start(old.s.worker, { leaseId: old.job.leaseId, leaseToken: old.job.leaseToken }), (e: unknown) => e instanceof WorkerError && e.code === "isolation_required");
  assert.equal(old.s.fq.task(old.job.taskId)?.state, "queued", "the step goes back to wait for an updated worker");
  const current = claim(["start_check", "claude_isolation_v1"]);
  assert.equal(current.s.store.start(current.s.worker, { leaseId: current.job.leaseId, leaseToken: current.job.leaseToken }).ok, true);
});

const lost = (fn: () => unknown) => assert.throws(fn, (e: unknown) => e instanceof WorkerError && e.status === 409);

it("a heartbeat keeps an unverified executor's reason for the owner to read", () => {
  const s = setup();
  const reason = "needs sign-in (OpenAI is not connected in OpenCode yet)";
  s.store.heartbeat(s.worker, { resources: resources(s.now()), executors: [{ id: "chatgpt", version: "opencode v2.4.5", verified: false, reason, models: [] }], running: [] });
  const listed = s.store.list().find((w) => w.id === s.workerId);
  assert.deepEqual(listed?.executors, [{ id: "chatgpt", version: "opencode v2.4.5", verified: false, reason, models: [] }]);
});

it("enrolment tokens are single use, expire after 15 minutes and are stored only as hashes", () => {
  const s = setup();
  const { token } = s.store.createEnrolment("owner@example.test");
  assert.equal((s.db.prepare("select count(*) as n from worker_enrolments where token_hash = ?").get(token) as { n: number }).n, 0);
  s.store.enrol(token, "Second");
  assert.throws(() => s.store.enrol(token, "Again"), (e: unknown) => e instanceof WorkerError && e.status === 401);
  const late = s.store.createEnrolment("owner@example.test");
  s.tick(15 * 60_000 + 1);
  assert.throws(() => s.store.enrol(late.token, "Late"), (e: unknown) => e instanceof WorkerError && e.status === 401);
  const row = s.db.prepare("select * from workers where id = ?").get(s.workerId) as WorkerRow;
  assert.notEqual(row.secret_hash, s.secret);
  assert.ok(!JSON.stringify(row).includes(s.secret));
  assert.ok(s.audits.includes("owner@example.test: Worker enrolment created"));
});

it("authenticates only the exact secret and stops a revoked worker at once", () => {
  const s = setup();
  assert.equal(s.store.authenticate(`Bearer ${s.workerId}.${"x".repeat(43)}`), null);
  assert.equal(s.store.authenticate(`Bearer ${s.workerId}`), null);
  assert.equal(s.store.authenticate(null), null);
  const job = claimOne(s);
  assert.equal(s.store.revoke(s.workerId, "owner@example.test"), true);
  assert.equal(s.store.authenticate(`Bearer ${s.workerId}.${s.secret}`), null);
  assert.equal(s.fq.task(job.taskId)?.state, "queued");
  assert.equal(s.fq.task(job.taskId)?.attempt, 2);
  lost(() => s.store.complete(s.worker, { leaseId: job.leaseId, leaseToken: job.leaseToken, output: "late", usage: { inputTokens: null, outputTokens: null, source: "local" }, artefacts: [] }));
});

it("fences every write: a wrong token, another worker or an expired lease cannot publish", () => {
  const s = setup();
  const job = claimOne(s);
  const auth = { leaseId: job.leaseId, leaseToken: job.leaseToken };
  assert.deepEqual(s.store.appendLog(s.worker, { ...auth, seq: 0, lines: ["started"] }), { ok: true, cancel: false });
  lost(() => s.store.appendLog(s.worker, { ...auth, leaseToken: "y".repeat(43), seq: 1, lines: ["forged"] }));
  const other = s.store.enrol(s.store.createEnrolment("owner@example.test").token, "Other");
  const otherRow = s.store.authenticate(`Bearer ${other.workerId}.${other.secret}`) as WorkerRow;
  lost(() => s.store.appendLog(otherRow, { ...auth, seq: 2, lines: ["hijack"] }));
  s.tick(91_000);
  lost(() => s.store.appendLog(s.worker, { ...auth, seq: 3, lines: ["too late"] }));
  lost(() => s.store.complete(s.worker, { ...auth, output: "stale", usage: { inputTokens: 1, outputTokens: 1, source: "local" }, artefacts: [] }));
  assert.equal(s.fq.task(job.taskId)?.state, "queued");
  const hb = s.store.heartbeat(s.worker, { resources: resources(s.now()), executors: [], running: [auth] });
  assert.deepEqual([hb.lost, hb.cancel, hb.renewed], [[job.leaseId], [], []], "an expired lease is reported as lost, not renewed");
  assert.deepEqual(s.store.logs(job.taskId, null).map((l) => l.line), ["started"]);
  // The next attempt gets a new lease; the old one stays dead even though the task is running again.
  const second = claimOne(s);
  assert.equal(second.attempt, 2);
  lost(() => s.store.appendLog(s.worker, { ...auth, seq: 4, lines: ["superseded"] }));
});

it("heartbeats renew leases, report cancellations and release jobs the worker has lost track of", () => {
  const s = setup([fakeJob(), fakeJob({ taskId: "t-demo2" })]);
  const a = claimOne(s);
  const b = claimOne(s);
  s.tick(60_000);
  const hb = s.store.heartbeat(s.worker, { resources: resources(s.now()), executors: [], running: [{ leaseId: a.leaseId, leaseToken: a.leaseToken }] });
  assert.deepEqual(hb.renewed.map((r) => r.leaseId), [a.leaseId]);
  assert.equal(s.fq.task(b.taskId)?.state, "queued", "unreported lease goes back to the queue");
  s.fq.cancel(a.taskId);
  const hb2 = s.store.heartbeat(s.worker, { resources: resources(s.now()), executors: [], running: [{ leaseId: a.leaseId, leaseToken: a.leaseToken }] });
  assert.deepEqual(hb2.cancel, [a.leaseId]);
  assert.equal(s.store.appendLog(s.worker, { leaseId: a.leaseId, leaseToken: a.leaseToken, seq: 0, lines: ["stopping"] }).cancel, true);
  assert.throws(() => s.store.complete(s.worker, { leaseId: a.leaseId, leaseToken: a.leaseToken, output: "x", usage: { inputTokens: null, outputTokens: null, source: "local" }, artefacts: [] }), (e: unknown) => e instanceof WorkerError && e.code === "cancelled");
  assert.ok(!s.fq.calls.some((c) => c.startsWith("complete")));
});

it("completion is idempotent and clears the checkpoint; failures carry the retry decision", () => {
  const s = setup([fakeJob(), fakeJob({ taskId: "t-demo2" })]);
  const job = claimOne(s);
  const auth = { leaseId: job.leaseId, leaseToken: job.leaseToken };
  s.store.checkpoint(s.worker, { ...auth, payload: { step: 2 } });
  const done = { ...auth, output: "Hello", usage: { inputTokens: 5, outputTokens: 2, source: "local" as const }, artefacts: [] };
  s.store.complete(s.worker, done);
  s.store.complete(s.worker, done);
  assert.equal(s.fq.calls.filter((c) => c.startsWith("complete")).length, 1);
  assert.equal(s.fq.task(job.taskId)?.result?.output, "Hello");
  assert.equal(s.db.prepare("select count(*) as n from worker_checkpoints").get()?.n, 0);
  const second = claimOne(s);
  s.store.fail(s.worker, { leaseId: second.leaseId, leaseToken: second.leaseToken, reason: "model refused", retryable: false });
  s.store.fail(s.worker, { leaseId: second.leaseId, leaseToken: second.leaseToken, reason: "model refused", retryable: false });
  assert.equal(s.fq.task(second.taskId)?.state, "failed");
  assert.equal(s.fq.calls.filter((c) => c.startsWith("fail")).length, 1);
});

it("resumes from the last checkpoint of an interrupted attempt", () => {
  const s = setup([fakeJob({ executor: "claude_code", model: null, ownerInitiated: true })]);
  const first = s.store.claim(s.worker, { capabilities: ["start_check"], resources: resources(s.now()), admissible: [{ executor: "claude_code", model: null }] }).job!;
  assert.equal(first.resume, null);
  s.store.start(s.worker, { leaseId: first.leaseId, leaseToken: first.leaseToken });
  s.store.checkpoint(s.worker, { leaseId: first.leaseId, leaseToken: first.leaseToken, payload: { claudeSessionId: "abc-123" } });
  s.tick(100_000); // past the 90 s lease, inside the job deadline
  s.store.sweep();
  const second = s.store.claim(s.worker, { capabilities: ["start_check"], resources: resources(s.now()), admissible: [{ executor: "claude_code", model: null }] }).job!;
  assert.equal(second.attempt, 2);
  assert.deepEqual(second.resume, { claudeSessionId: "abc-123" });
});

it("refuses a subscription executor for an unattended job even if the queue offers it", () => {
  const s = setup([fakeJob({ executor: "codex", model: null, ownerInitiated: false })]);
  const r = s.store.claim(s.worker, { capabilities: ["start_check"], resources: resources(s.now()), admissible: [{ executor: "codex", model: null }] });
  assert.equal(r.job, null);
  assert.equal(s.fq.task("t-demo1")?.state, "failed");
  assert.match(s.fq.calls.at(-1) ?? "", /final: subscription executors only run jobs the owner started/);
});

it("caps job logs, keeps retried batches idempotent and enforces the job deadline", () => {
  const s = setup([fakeJob({ limits: { timeoutMs: 5_000, maxOutputChars: 1000, maxLogBytes: 1024 } })]);
  const job = claimOne(s);
  const auth = { leaseId: job.leaseId, leaseToken: job.leaseToken };
  s.store.appendLog(s.worker, { ...auth, seq: 0, lines: ["a".repeat(500)] });
  s.store.appendLog(s.worker, { ...auth, seq: 0, lines: ["a".repeat(500)] });
  s.store.appendLog(s.worker, { ...auth, seq: 1, lines: ["b".repeat(500), "c".repeat(500), "d"] });
  const lines = s.store.logs(job.taskId, 1).map((l) => l.line[0]);
  assert.deepEqual(lines, ["a", "b", "["]);
  // Renewal never extends a lease past the job's time limit plus a minute of grace.
  s.tick(30_000);
  s.store.heartbeat(s.worker, { resources: resources(s.now()), executors: [], running: [auth] });
  s.tick(40_000);
  lost(() => s.store.appendLog(s.worker, { ...auth, seq: 2, lines: ["over time"] }));
  assert.equal(s.fq.task(job.taskId)?.state, "failed");
  assert.match(s.fq.calls.at(-1) ?? "", /final: the job ran past its time limit/);
});

it("pauses claims under the global stop and limits each worker to two jobs", () => {
  const s = setup([fakeJob(), fakeJob({ taskId: "t-demo2" }), fakeJob({ taskId: "t-demo3" })]);
  s.fq.setPaused(true);
  assert.equal(s.store.claim(s.worker, { capabilities: ["start_check"], resources: resources(s.now()), admissible: [pair] }).job, null);
  assert.equal(s.store.heartbeat(s.worker, { resources: resources(s.now()), executors: [], running: [] }).pauseClaims, true);
  s.fq.setPaused(false);
  claimOne(s);
  claimOne(s);
  assert.equal(s.store.claim(s.worker, { capabilities: ["start_check"], resources: resources(s.now()), admissible: [pair] }).job, null);
  assert.equal(s.fq.task("t-demo3")?.state, "queued");
});

it("rate-limits each worker", () => {
  const s = setup();
  let allowed = 0;
  for (let i = 0; i < 300; i++) if (s.store.allow(s.workerId)) allowed++;
  assert.equal(allowed, 240);
  s.tick(60_001);
  assert.equal(s.store.allow(s.workerId), true);
});

it("the start check refuses a job cancelled, paused or expired while its claim was in transit, and renews the lease from its own answer", () => {
  const ok = setup();
  const job = claimOne(ok, false);
  ok.tick(30_000);
  const started = ok.store.start(ok.worker, { leaseId: job.leaseId, leaseToken: job.leaseToken });
  assert.equal(started.expiresAt, ok.now() + 90_000, "the lease counts from the start answer, not from the claim");
  lost(() => ok.store.start(ok.worker, { leaseId: job.leaseId, leaseToken: "x".repeat(43) }));

  const cancelled = setup();
  const c = claimOne(cancelled, false);
  cancelled.fq.cancel(c.taskId);
  assert.throws(() => cancelled.store.start(cancelled.worker, { leaseId: c.leaseId, leaseToken: c.leaseToken }), (e: unknown) => e instanceof WorkerError && e.code === "cancelled");
  assert.equal((cancelled.db.prepare("select state from worker_leases where lease_id = ?").get(c.leaseId) as { state: string }).state, "revoked");

  const paused = setup();
  const p = claimOne(paused, false);
  paused.fq.setPaused(true); // the global stop or a closed gate
  assert.throws(() => paused.store.start(paused.worker, { leaseId: p.leaseId, leaseToken: p.leaseToken }), (e: unknown) => e instanceof WorkerError && e.code === "paused");
  assert.equal(paused.fq.task(p.taskId)?.state, "queued", "returned to the queue, never launched");
  assert.match(paused.fq.task(p.taskId)?.failures[0]?.reason ?? "", /paused new work before the tool was launched/);

  const late = setup();
  const l = claimOne(late, false);
  late.tick(90_000);
  assert.throws(() => late.store.start(late.worker, { leaseId: l.leaseId, leaseToken: l.leaseToken }), (e: unknown) => e instanceof WorkerError && e.code === "lease_lost");
  assert.equal(late.fq.task(l.taskId)?.attempt, 2, "the expired attempt goes back to the queue");
});

it("only workers that perform the start check get jobs, and nothing is accepted for a job that was never allowed to start", () => {
  const s = setup([fakeJob(), fakeJob({ taskId: "t-demo2" })]);
  // An older worker asks without declaring the start check: no job, an audit line, and the owner is told to upgrade it.
  assert.deepEqual(s.store.claim(s.worker, { resources: resources(s.now()), admissible: [pair] }), { job: null, retryAfterMs: 60_000 });
  assert.equal(s.fq.task("t-demo1")?.state, "queued");
  assert.ok(s.audits.some((a) => a.endsWith("Worker needs upgrading")));
  assert.equal((s.store.list()[0] as { upgradeNeeded: boolean }).upgradeNeeded, true);
  // A current worker that skips the check anyway: its checkpoint and its result are refused, and the task goes back.
  const job = claimOne(s, false);
  assert.equal((s.store.list()[0] as { upgradeNeeded: boolean }).upgradeNeeded, false);
  const auth = { leaseId: job.leaseId, leaseToken: job.leaseToken };
  assert.throws(() => s.store.complete(s.worker, { ...auth, output: "unannounced", usage: { inputTokens: 1, outputTokens: 1, source: "local" }, artefacts: [] }), (e: unknown) => e instanceof WorkerError && e.code === "not_started");
  assert.ok(!s.fq.calls.some((c) => c.startsWith("complete")), "no result accepted");
  assert.equal(s.fq.task(job.taskId)?.state, "queued", "back in the queue for a proper attempt");
  assert.equal((s.db.prepare("select state from worker_leases where lease_id = ?").get(job.leaseId) as { state: string }).state, "revoked", "the refusal's clean-up was committed");
  const next = claimOne(s, false);
  assert.throws(() => s.store.checkpoint(s.worker, { leaseId: next.leaseId, leaseToken: next.leaseToken, payload: { step: 1 } }), (e: unknown) => e instanceof WorkerError && e.code === "not_started");
  assert.equal(s.db.prepare("select count(*) as n from worker_checkpoints").get()?.n, 0);
  // The check made as the tool starts is the same call again: it renews and records the first start only.
  const third = claimOne(s, false);
  const a = s.store.start(s.worker, { leaseId: third.leaseId, leaseToken: third.leaseToken });
  s.tick(10_000);
  const b = s.store.start(s.worker, { leaseId: third.leaseId, leaseToken: third.leaseToken });
  assert.equal(b.expiresAt, a.expiresAt + 10_000);
  assert.equal(b.validForMs, 90_000);
  assert.equal((s.db.prepare("select started_at from worker_leases where lease_id = ?").get(third.leaseId) as { started_at: number }).started_at, s.now() - 10_000);
  // A revoked credential is refused inside the start check's own transaction.
  s.db.prepare("update workers set revoked_at = ? where id = ?").run(s.now(), s.workerId);
  assert.throws(() => s.store.start(s.worker, { leaseId: third.leaseId, leaseToken: third.leaseToken }), (e: unknown) => e instanceof WorkerError && e.status === 401);
});
