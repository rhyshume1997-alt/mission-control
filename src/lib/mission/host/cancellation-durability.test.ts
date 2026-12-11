import { liftedForTests } from "./test-clearance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost, type MissionHost } from "./router.ts";

/**
 * Cancellation under the three conditions the RC3 review names: a worker that disconnects, a host that restarts, and a
 * result that arrives after a cancel or stop. Everything runs through the real host and its database; the desktop worker
 * is played by plain HTTP calls with a test credential. No CLI or model runs, and every output and token count is a FIXTURE.
 */
const T0 = Date.UTC(2026, 11, 7, 15);
const GIB = 1024 ** 3;
const tools = ["claude_code", "codex", "gemini", "grok"];
const password = "isolated-cancel-test-pw";

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "cancel-"));
  const clock = { t: T0 };
  let host: MissionHost;
  let cookie = "";
  const open = async () => {
    host = createMissionHost({
      dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000,
      now: () => clock.t, agentsLive: true, companionClearance: liftedForTests, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }],
    });
    const res = await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password });
    cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  };
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie, "content-type": "application/json" }, body);
  const json = async (res: Response) => (await res.json()) as any;
  await open();
  assert.equal((await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false })).status, 200);
  await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
  assert.equal((await call("agents/agents", "POST", { id: "reviewer", templateId: "pull-request-reviewer", name: "Reviewer" })).status, 201);
  await call("agents/budgets", "PUT", { id: "agent-reviewer", dimension: "tokens", limit: 2_000_000 });
  const { token } = await json(await call("workers/enrolment", "POST", {}));
  const enrolled = await json(await raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
  const worker = (path: string, body: object) => raw(`workers/${path}`, "POST", { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" }, body);
  const resources = () => ({ ramFreeBytes: 20 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 3, mode: "Dev", at: clock.t });
  const beat = (running: object[] = []) => worker("heartbeat", { resources: resources(), executors: tools.map((id) => ({ id, version: "FIXTURE 1.0", verified: true, models: [] })), running });
  const claim = async () => (await json(await worker("claim", { capabilities: ["start_check"], resources: resources(), admissible: tools.map((executor) => ({ executor, model: null })) }))).job;
  const lease = (job: any) => ({ leaseId: job.leaseId, leaseToken: job.leaseToken });
  const start = (job: any) => worker("jobs/start", lease(job));
  const complete = (job: any) => worker("jobs/complete", { ...lease(job), output: "FIXTURE late result", usage: { inputTokens: 1000, outputTokens: 500, source: "subscription" }, artefacts: [] });
  const state = async () => await json(await call("agents/state"));
  const task = async (id: string) => (await state()).tasks.find((t: any) => t.id === id);
  const tokens = async () => (await state()).budgets.find((b: any) => b.id === "agent-reviewer" && b.dimension === "tokens");
  /** A delegated execution from a chat, as the owner starts one in the message box. */
  const delegate = async () => {
    const c = (await json(await call("workspace/chats", "POST", {}))).chat;
    const res = await call("workspace/executions", "POST", { chatId: c.id, objective: "FIXTURE: explain what lowStock does in src/stock.js.", repo: "exec-test", profile: "read_only", author: "claude_code", reviewer: "codex", maxRevisions: 1 });
    assert.equal(res.status, 201, await res.clone().text());
    return (await json(res)).execution;
  };
  return {
    clock, call, json, beat, claim, start, complete, worker, lease, state, task, tokens, delegate,
    /** Closes the host and opens a new one on the same data folder, as a service restart does. */
    restart: async () => { host.close(); await open(); },
    db: () => host.db,
    close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); },
  };
}

it("a host restart between the claim and the start check: a cancel made before or after the restart still stops the launch", async () => {
  const f = await setup();
  try {
    await f.beat();
    // Cancelled before the restart.
    const before = await f.delegate();
    const a = await f.claim();
    assert.ok(a);
    assert.equal((await f.call(`workspace/executions/${before.id}/cancel`, "POST", {})).status, 200);
    await f.restart();
    let res = await f.start(a);
    assert.equal(res.status, 409);
    assert.equal((await f.json(res)).error, "cancelled");
    assert.equal((await f.task(a.taskId)).state, "cancelled");

    // Cancelled after the restart: the lease survived the restart, the cancel did not depend on anything in memory.
    const after = await f.delegate();
    const b = await f.claim();
    assert.ok(b);
    await f.restart();
    assert.equal((await f.call(`workspace/executions/${after.id}/cancel`, "POST", {})).status, 200);
    res = await f.start(b);
    assert.equal(res.status, 409);
    assert.equal((await f.json(res)).error, "cancelled");

    // Not cancelled: after a restart the same claim may still start, and its lease is renewed from the new host's answer.
    const third = await f.delegate();
    const c = await f.claim();
    await f.restart();
    f.clock.t += 30_000;
    res = await f.start(c);
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await f.json(res)).expiresAt, f.clock.t + 90_000);

    // The global stop engaged before a restart and released after it: the claim is refused and nothing restarts.
    assert.equal((await f.call(`workspace/executions/${third.id}/cancel`, "POST", {})).status, 200);
    await f.delegate();
    const d = await f.claim();
    assert.ok(d);
    assert.equal((await f.call("agents/stop", "PUT", { engaged: true, reason: "FIXTURE drill" })).status, 200);
    await f.restart();
    assert.equal((await f.call("agents/stop", "PUT", { engaged: false, reason: "FIXTURE release" })).status, 200);
    res = await f.start(d);
    assert.equal(res.status, 409);
    assert.equal((await f.task(d.taskId)).state, "cancelled");
    assert.equal(await f.claim(), null, "a release starts nothing");
  } finally {
    f.close();
  }
});

it("a worker that reconnects after its job was cancelled is told to stop, cannot publish, and the job never runs again", async () => {
  const f = await setup();
  try {
    await f.beat();
    const e = await f.delegate();
    const job = await f.claim();
    assert.equal((await f.start(job)).status, 200);
    await f.beat([f.lease(job)]);
    // The worker drops off (no heartbeats) past the 45 s online window; the owner cancels meanwhile.
    f.clock.t += 50_000;
    assert.equal((await f.call(`workspace/executions/${e.id}/cancel`, "POST", {})).status, 200);
    const spent = (await f.tokens()).spent;
    // It comes back still reporting the job: it is told to cancel it, not renewed.
    const back = await f.json(await f.beat([f.lease(job)]));
    assert.deepEqual(back.cancel, [job.leaseId]);
    assert.deepEqual(back.renewed, []);
    const log = await f.json(await f.worker("jobs/log", { ...f.lease(job), seq: 0, lines: ["FIXTURE line after reconnecting"] }));
    assert.equal(log.cancel, true);
    assert.equal((await f.complete(job)).status, 409, "its result is refused");
    assert.equal((await f.task(job.taskId)).state, "cancelled");
    assert.equal((await f.tokens()).spent, spent, "nothing is charged twice");
    assert.equal(await f.claim(), null, "the cancelled job is not handed out again");

    // A second job: the worker is away until its lease runs out, and comes back after the owner cancelled.
    await f.call(`workspace/executions/${(await f.delegate()).id}/cancel`, "POST", {}).then((r) => assert.equal(r.status, 200));
    const e2 = await f.delegate();
    const job2 = await f.claim();
    assert.equal((await f.start(job2)).status, 200);
    f.clock.t += 95_000; // past the 90 s lease
    assert.equal((await f.call(`workspace/executions/${e2.id}/cancel`, "POST", {})).status, 200);
    const later = await f.json(await f.beat([f.lease(job2)]));
    assert.deepEqual(later.lost, [job2.leaseId], "an expired lease is lost: the worker must stop and publish nothing");
    assert.equal((await f.complete(job2)).status, 409);
    const t2 = await f.task(job2.taskId);
    assert.equal(t2.state, "cancelled", "expiry after a cancel does not put the task back in the queue");
    assert.equal(await f.claim(), null);
  } finally {
    f.close();
  }
});

it("a result that arrives after a cancel or a stop never turns the task into done or moves the review on", async () => {
  const f = await setup();
  try {
    await f.beat();
    // After an owner cancel.
    const e = await f.delegate();
    const job = await f.claim();
    assert.equal((await f.start(job)).status, 200);
    assert.equal((await f.call(`workspace/executions/${e.id}/cancel`, "POST", {})).status, 200);
    const spent = (await f.tokens()).spent;
    const res = await f.complete(job);
    assert.equal(res.status, 409);
    assert.equal((await f.json(res)).error, "cancelled");
    let s = await f.state();
    assert.equal(s.tasks.find((t: any) => t.id === job.taskId).state, "cancelled");
    assert.equal(s.tasks.length, 1, "no review step was created from the late result");
    assert.equal(s.runs.filter((r: any) => r.taskId === job.taskId).length, 0, "no run was recorded");
    assert.equal((await f.tokens()).spent, spent);
    // A retried completion and a late failure report change nothing either.
    assert.equal((await f.complete(job)).status, 409);
    assert.equal((await f.worker("jobs/fail", { ...f.lease(job), reason: "FIXTURE late failure", retryable: true })).status, 409);
    assert.equal((await f.task(job.taskId)).state, "cancelled");

    // After the global stop, and still after its release.
    const job2 = await (async () => { await f.delegate(); return f.claim(); })();
    assert.equal((await f.start(job2)).status, 200);
    assert.equal((await f.call("agents/stop", "PUT", { engaged: true, reason: "FIXTURE drill" })).status, 200);
    assert.equal((await f.complete(job2)).status, 409);
    assert.equal((await f.call("agents/stop", "PUT", { engaged: false, reason: "FIXTURE release" })).status, 200);
    assert.equal((await f.complete(job2)).status, 409, "a release does not reopen the lease");
    s = await f.state();
    assert.equal(s.tasks.find((t: any) => t.id === job2.taskId).state, "cancelled");
    assert.equal(s.runs.filter((r: any) => r.taskId === job2.taskId).length, 0);
    assert.equal(await f.claim(), null);
  } finally {
    f.close();
  }
});

it("a worker process that restarts: a job cancelled meanwhile is never picked up again, and one left mid-run goes back to the queue once, with the old lease refused", async () => {
  const f = await setup();
  try {
    await f.beat();
    const e = await f.delegate();
    const job = await f.claim();
    assert.equal((await f.start(job)).status, 200);
    await f.beat([f.lease(job)]);
    assert.equal((await f.call(`workspace/executions/${e.id}/cancel`, "POST", {})).status, 200);
    // The restarted process knows nothing of the job: it reports nothing running. Past the 30 s grace the lease is released.
    f.clock.t += 31_000;
    await f.beat([]);
    assert.equal((await f.start(job)).status, 409, "the old lease cannot be used to start again");
    assert.equal((await f.complete(job)).status, 409, "nor to publish");
    assert.equal((await f.task(job.taskId)).state, "cancelled");
    assert.equal(await f.claim(), null, "a cancelled job is not handed to the restarted worker");

    // Not cancelled: the job goes back to the queue once, and only the new attempt may start or publish.
    await f.delegate();
    const old = await f.claim();
    assert.equal((await f.start(old)).status, 200);
    f.clock.t += 31_000;
    await f.beat([]);
    f.clock.t += 10_000; // the retry's own back-off
    await f.beat([]);
    const again = await f.claim();
    assert.ok(again);
    assert.equal(again.taskId, old.taskId);
    assert.equal(again.attempt, old.attempt + 1);
    assert.equal((await f.complete(old)).status, 409, "the old attempt's result is refused");
    assert.equal((await f.start(again)).status, 200);
    assert.equal((await f.complete(again)).status, 200);
    assert.equal((await f.task(again.taskId)).state, "succeeded");
  } finally {
    f.close();
  }
});
