import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";

/**
 * Agent plans, parallel delegated steps, stopping a blocked step, and what a stalled step says, through the real host.
 * The desktop worker is played by plain HTTP calls with a test credential; no CLI or model runs, and every output and
 * token count below is a FIXTURE.
 */
const T0 = Date.UTC(2026, 11, 7, 12);
const GIB = 1024 ** 3;
const resources = (t: number) => ({ ramFreeBytes: 20 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 3, mode: "Dev", at: t });
const tools = ["claude_code", "codex", "gemini", "grok"];
const pairs = tools.map((executor) => ({ executor, model: null }));
const verdict = (v: "approve" | "reject") => `FIXTURE review.\n\`\`\`json\n{"verdict":"${v}","findings":[]}\n\`\`\``;

async function setup(limit: number) {
  const dataDir = mkdtempSync(join(tmpdir(), "plans-"));
  const clock = { t: T0 };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-plans-test-pw", previewSession: false, sessionMs: 3_600_000,
    now: () => clock.t, agentsLive: true, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }],
  });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-plans-test-pw" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie, "content-type": "application/json" }, body);
  const json = async (res: Response) => (await res.json()) as any;
  assert.equal((await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false })).status, 200);
  await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
  assert.equal((await call("agents/agents", "POST", { id: "reviewer", templateId: "pull-request-reviewer", name: "Reviewer" })).status, 201);
  await call("agents/budgets", "PUT", { id: "agent-reviewer", dimension: "tokens", limit });
  const { token } = await json(await call("workers/enrolment", "POST", {}));
  const enrolled = await json(await raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
  const worker = (path: string, body: object) => raw(`workers/${path}`, "POST", { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" }, body);
  const beat = (installed: string[] = tools, running: object[] = []) => worker("heartbeat", { resources: resources(clock.t), executors: installed.map((id) => ({ id, version: "FIXTURE 1.0", verified: true, models: [] })), running });
  const claim = async () => (await json(await worker("claim", { resources: resources(clock.t), admissible: pairs }))).job;
  const complete = (job: any, output: string) => worker("jobs/complete", { leaseId: job.leaseId, leaseToken: job.leaseToken, output, usage: { inputTokens: 1000, outputTokens: 500, source: "subscription" }, artefacts: [] });
  const chat = async () => (await json(await call("workspace/chats", "POST", {}))).chat;
  const tasks = async () => (await json(await call("agents/state"))).tasks as any[];
  const plans = async (chatId: string) => (await json(await call(`workspace/plans?chatId=${chatId}`))).plans as any[];
  const messages = async (chatId: string) => (await json(await call(`workspace/chats/${chatId}`))).messages as any[];
  return { host, clock, cookie, call, json, beat, claim, complete, chat, tasks, plans, messages, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

it("Ozo proposes a plan and nothing runs until the owner approves that exact plan; independent parts then run two at a time when the agent allows it", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const c = await f.chat();
    const objective = "Launch prep for FIXTURE client:\n1. Research three UK competitors and their prices\n2. Draft a welcome email for new clients";
    let res = await f.call("workspace/plans", "POST", { chatId: c.id, objective });
    assert.equal(res.status, 201, await res.clone().text());
    let plan = (await f.json(res)).plan;
    assert.equal(plan.state, "proposed");
    assert.equal(plan.maxParallel, 1, "the agent runs one delegated step at a time until the owner raises it");
    assert.match(plan.notes.join(" "), /one after another/);
    assert.equal((await f.tasks()).length, 0, "a proposal creates no task");
    assert.equal((await f.call(`workspace/plans/${plan.id}/approve`, "POST", { digest: "0".repeat(16) })).status, 409, "an approval must name the plan the owner saw");
    assert.equal((await f.call(`workspace/plans/${plan.id}/discard`, "POST", {})).status, 200);

    assert.equal((await f.call("agents/agents/reviewer/parallel", "PUT", { workerSteps: 2 })).status, 200);
    assert.equal((await f.call("agents/agents/reviewer/parallel", "PUT", { workerSteps: 3 })).status, 400, "never above two");
    plan = (await f.json(await f.call("workspace/plans", "POST", { chatId: c.id, objective }))).plan;
    assert.equal(plan.maxParallel, 2);
    assert.deepEqual(plan.steps.map((s: any) => s.profile), ["research", "read_only"]);
    assert.notEqual(plan.steps[0].author, plan.steps[1].author, "parts that run together go to different tools");
    assert.ok(plan.steps.every((s: any) => s.author !== s.reviewer));
    // The owner swaps the second part's reviewer. That makes a different plan: it is saved as a new proposal and nothing
    // starts until the owner approves the changed version, under its own digest.
    const swap = plan.steps[1].reviewer === "gemini" ? "grok" : "gemini";
    res = await f.call(`workspace/plans/${plan.id}/approve`, "POST", { digest: plan.digest, changes: [{ idx: 1, reviewer: swap }] });
    assert.equal(res.status, 200, await res.clone().text());
    const changed = (await f.json(res)).plan;
    assert.notEqual(changed.id, plan.id);
    assert.equal(changed.state, "proposed", "a changed plan needs a fresh approval");
    assert.notEqual(changed.digest, plan.digest);
    assert.equal(changed.steps[1].reviewer, swap);
    assert.deepEqual(changed.steps.map((s: any) => s.objective), plan.steps.map((s: any) => s.objective), "every brief is kept in full");
    assert.equal((await f.tasks()).length, 0, "changing tools starts nothing");
    assert.equal((await f.plans(c.id)).find((p) => p.id === plan.id).state, "discarded");
    assert.equal((await f.call(`workspace/plans/${changed.id}/approve`, "POST", { digest: plan.digest })).status, 409, "the old digest does not approve the changed plan");
    res = await f.call(`workspace/plans/${changed.id}/approve`, "POST", { digest: changed.digest });
    assert.equal(res.status, 200, await res.clone().text());
    plan = (await f.json(res)).plan;
    assert.equal(plan.state, "running");
    assert.equal(plan.steps[1].reviewer, swap);
    assert.ok(plan.steps.every((s: any) => s.state === "running" && s.executionId));
    assert.equal((await f.call(`workspace/plans/${plan.id}/approve`, "POST", { digest: plan.digest })).status, 409, "approved once only");

    // Both authors are handed out at once: two jobs on one worker, each with its own reservation.
    const a = await f.claim();
    const b = await f.claim();
    assert.ok(a && b && a.taskId !== b.taskId, "two independent parts run at the same time");
    assert.equal(await f.claim(), null, "never more than two");
    assert.deepEqual(new Set([a.executor, b.executor]), new Set(plan.steps.map((s: any) => s.author)));
    await f.complete(a, "FIXTURE work A");
    await f.complete(b, "FIXTURE work B");
    const r1 = await f.claim();
    const r2 = await f.claim();
    assert.ok(r1 && r2, "both reviews run");
    await f.complete(r1, verdict("approve"));
    await f.complete(r2, verdict("approve"));
    const done = (await f.plans(c.id)).find((p) => p.id === plan.id);
    assert.equal(done.state, "finished");
    assert.deepEqual(done.steps.map((s: any) => [s.state, s.outcome]), [["done", "accepted"], ["done", "accepted"]]);
    const replies = (await f.messages(c.id)).filter((m) => m.role === "assistant" && m.adapter === "execution");
    assert.equal(replies.length, 2, "each part reports back into the chat");
    assert.ok(replies.every((m) => m.status === "complete" && /The reviewer accepted the work/.test(m.content)));
    const audit = (action: string) => f.host.db.prepare("select detail from audit_log where action = ?").all(action).map((r) => String(r.detail));
    assert.equal(audit("Agent plan changed").length, 1);
    assert.equal(audit("Agent plan approved").length, 1);
    assert.match(audit("Agent plan approved")[0]!, new RegExp(changed.digest));
  } finally {
    f.close();
  }
});

it("a part that follows another waits for it, and is skipped when the earlier part was not accepted", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const c = await f.chat();
    const objective = "1. Review src/stock.js and list every bug you find\n2. Then write a short fix plan from that review";
    const plan = (await f.json(await f.call("workspace/plans", "POST", { chatId: c.id, objective, repo: "exec-test" }))).plan;
    assert.deepEqual(plan.steps.map((s: any) => s.after), [[], [0]]);
    assert.ok(plan.steps.every((s: any) => s.repo === "exec-test" && s.profile === "read_only"));
    const running = (await f.json(await f.call(`workspace/plans/${plan.id}/approve`, "POST", { digest: plan.digest }))).plan;
    assert.deepEqual(running.steps.map((s: any) => s.state), ["running", "waiting"]);
    const author = await f.claim();
    assert.equal(await f.claim(), null, "the second part has not started");
    await f.complete(author, "FIXTURE work");
    await f.complete(await f.claim(), verdict("reject"));
    const after = (await f.plans(c.id))[0];
    assert.equal(after.state, "finished");
    assert.deepEqual(after.steps.map((s: any) => s.state), ["done", "skipped"]);
    assert.equal(after.steps[0].outcome, "awaiting_owner");
    assert.match(after.steps[1].outcome, /Part 1 did not end accepted/);
    assert.equal((await f.tasks()).length, 2, "only the first part's work and review ever existed");
  } finally {
    f.close();
  }
});

it("the global stop ends a plan: nothing waiting starts, then or after the stop is released", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const c = await f.chat();
    const plan = (await f.json(await f.call("workspace/plans", "POST", { chatId: c.id, objective: "1. Review src/stock.js and list every bug you find\n2. Then write a short fix plan from that review", repo: "exec-test" }))).plan;
    await f.call(`workspace/plans/${plan.id}/approve`, "POST", { digest: plan.digest });
    assert.ok(await f.claim());
    assert.equal((await f.call("agents/stop", "PUT", { engaged: true, reason: "FIXTURE drill" })).status, 200);
    let p = (await f.plans(c.id))[0];
    assert.equal(p.state, "cancelled");
    assert.deepEqual(p.steps.map((s: any) => s.state), ["stopped", "skipped"]);
    await f.call("agents/stop", "PUT", { engaged: false, reason: "FIXTURE release" });
    p = (await f.plans(c.id))[0];
    assert.equal(p.state, "cancelled", "a release restarts nothing");
    assert.equal((await f.tasks()).filter((t) => t.state === "queued" || t.state === "running").length, 0);
    const proposal = (await f.json(await f.call("workspace/plans", "POST", { chatId: c.id, objective: "Review src/stock.js and list every bug you find", repo: "exec-test" }))).plan;
    await f.call("agents/stop", "PUT", { engaged: true, reason: "FIXTURE drill" });
    const refused = await f.call(`workspace/plans/${proposal.id}/approve`, "POST", { digest: proposal.digest });
    assert.equal(refused.status, 409);
    assert.match((await f.json(refused)).message, /no longer waiting for approval/, "the stop discarded the proposal made before it");
    const during = (await f.json(await f.call("workspace/plans", "POST", { chatId: c.id, objective: "Review src/stock.js and list every bug you find", repo: "exec-test" }))).plan;
    const stillStopped = await f.call(`workspace/plans/${during.id}/approve`, "POST", { digest: during.digest });
    assert.equal(stillStopped.status, 409);
    assert.match((await f.json(stillStopped)).message, /global stop/);
  } finally {
    f.close();
  }
});

it("stopping a delegated run whose step is blocked on its budget cancels that step, so it can never run later", async () => {
  const f = await setup(5_000);
  try {
    await f.beat();
    const c = await f.chat();
    const res = await f.call("workspace/executions", "POST", { chatId: c.id, objective: "FIXTURE: explain what lowStock does in src/stock.js.", repo: "exec-test", profile: "read_only", author: "claude_code", reviewer: "codex", maxRevisions: 1 });
    assert.equal(res.status, 201, await res.clone().text());
    const execution = (await f.json(res)).execution;
    assert.equal(await f.claim(), null, "the reservation does not fit the budget");
    const [task] = await f.tasks();
    assert.equal(task.state, "blocked");
    assert.equal((await f.call(`workspace/executions/${execution.id}/cancel`, "POST", {})).status, 200);
    const after = (await f.tasks()).find((t) => t.id === task.id);
    assert.equal(after.state, "cancelled", "the blocked step is cancelled with the run");
    assert.equal((await f.call(`agents/tasks/${task.id}/requeue`, "POST", {})).status, 409, "it cannot be returned to the queue");
    const review = (await f.json(await f.call("agents/reviews"))).reviews.find((r: any) => r.rootTaskId === task.id);
    assert.equal(review.state, "awaiting_owner", "the chain is no longer in progress");
  } finally {
    f.close();
  }
});

it("a stalled step says why: no worker online, the tool missing, or the worker gone quiet; it is retried once the lease runs out", async () => {
  const f = await setup(2_000_000);
  try {
    const c = await f.chat();
    await f.call("workspace/executions", "POST", { chatId: c.id, objective: "FIXTURE: explain what lowStock does in src/stock.js.", repo: "exec-test", profile: "read_only", author: "claude_code", reviewer: "codex", maxRevisions: 1 });
    const progress = async () => { await f.call("workspace/executions"); return (await f.messages(c.id)).find((m) => m.adapter === "execution").content as string; };
    assert.match(await progress(), /No desktop worker is online, so this step is waiting/);
    await f.beat(["codex", "gemini"]);
    assert.match(await progress(), /Claude Code is not available on the online desktop worker/);
    await f.beat();
    const job = await f.claim();
    assert.ok(job);
    assert.doesNotMatch(await progress(), /stopped calling in/);
    f.clock.t += 50_000; // past the 45 s online window, inside the 90 s lease
    assert.match(await progress(), /The desktop worker running this step has stopped calling in/);
    f.clock.t += 45_000; // the lease has run out
    await f.beat([], []);
    const [task] = await f.tasks();
    assert.equal(task.state, "queued", "the step goes back to the queue to be retried");
    assert.match(task.note, /Retry scheduled/);
  } finally {
    f.close();
  }
});

it("a stop and release between scheduler passes still ends the plan: neither the next part nor an independent waiting part starts", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const c = await f.chat();
    // Part 2 follows part 1. Part 1 is accepted, then the stop is engaged and released before the scheduler looks again.
    const seq = (await f.json(await f.call("workspace/plans", "POST", { chatId: c.id, objective: "1. Review src/stock.js and list every bug you find\n2. Then write a short fix plan from that review", repo: "exec-test" }))).plan;
    await f.call(`workspace/plans/${seq.id}/approve`, "POST", { digest: seq.digest });
    await f.complete(await f.claim(), "FIXTURE work");
    await f.complete(await f.claim(), verdict("approve"));
    // Independent parts with one at a time: part 2 is waiting while part 1 runs.
    const c2 = await f.chat();
    const ind = (await f.json(await f.call("workspace/plans", "POST", { chatId: c2.id, objective: "1. Research three UK competitors and their prices\n2. Draft a welcome email for new clients" }))).plan;
    assert.equal(ind.maxParallel, 1);
    const started = (await f.json(await f.call(`workspace/plans/${ind.id}/approve`, "POST", { digest: ind.digest }))).plan;
    assert.deepEqual(started.steps.map((s: any) => s.state), ["running", "waiting"]);
    const before = (await f.tasks()).length;
    // No plan list, no sync: straight from engage to release.
    assert.equal((await f.call("agents/stop", "PUT", { engaged: true, reason: "FIXTURE drill" })).status, 200);
    assert.equal((await f.call("agents/stop", "PUT", { engaged: false, reason: "FIXTURE release" })).status, 200);
    await f.call("workspace/plans"); // a scheduler pass
    const all = await f.plans(c.id);
    assert.equal(all.find((p) => p.id === seq.id).state, "cancelled");
    assert.deepEqual(all.find((p) => p.id === seq.id).steps.map((s: any) => s.state), ["stopped", "skipped"]);
    const other = (await f.plans(c2.id)).find((p) => p.id === ind.id);
    assert.equal(other.state, "cancelled");
    assert.deepEqual(other.steps.map((s: any) => [s.state, s.outcome]), [["stopped", "global_stop"], ["skipped", "global_stop"]]);
    assert.equal((await f.tasks()).length, before, "nothing new was created after the release");
    assert.equal(await f.claim(), null);
  } finally {
    f.close();
  }
});

it("a part starts exactly once: if creating its execution fails, the chain is rolled back with it, and an execution links to one part only", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const c = await f.chat();
    // FIXTURE crash: the database refuses the execution record after the chain's tasks were written in the same transaction.
    f.host.db.exec("create temp trigger fixture_crash before insert on ws_executions begin select raise(abort, 'FIXTURE crash'); end");
    const plan = (await f.json(await f.call("workspace/plans", "POST", { chatId: c.id, objective: "Review src/stock.js and list every bug you find", repo: "exec-test" }))).plan;
    const res = await f.call(`workspace/plans/${plan.id}/approve`, "POST", { digest: plan.digest });
    assert.equal(res.status, 200, await res.clone().text());
    const after = (await f.json(res)).plan;
    assert.equal(after.steps[0].state, "skipped");
    assert.match(after.steps[0].outcome, /Not started/);
    assert.equal(after.steps[0].executionId, null);
    assert.equal((await f.tasks()).length, 0, "no orphan chain: the task was rolled back with the failed start");
    f.host.db.exec("drop trigger fixture_crash");
    await f.call("workspace/plans"); // a scheduler pass
    assert.equal((await f.tasks()).length, 0, "a later pass does not start it again");

    const two = (await f.json(await f.call("workspace/plans", "POST", { chatId: c.id, objective: "1. Research three UK competitors and their prices\n2. Draft a welcome email for new clients" }))).plan;
    const running = (await f.json(await f.call(`workspace/plans/${two.id}/approve`, "POST", { digest: two.digest }))).plan;
    await f.call("workspace/plans"); // a scheduler pass
    await f.call("workspace/plans"); // a scheduler pass
    assert.equal((await f.tasks()).length, 1, "repeated passes never start a running part again");
    assert.throws(() => f.host.db.prepare("update ws_plan_steps set execution_id = ? where plan_id = ? and idx = 1").run(running.steps[0].executionId, two.id), /UNIQUE/i, "one execution cannot back two parts");
  } finally {
    f.close();
  }
});

it("a plan approval is refused when the operator's session ends while its body is being read", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const c = await f.chat();
    const plan = (await f.json(await f.call("workspace/plans", "POST", { chatId: c.id, objective: "Review src/stock.js and list every bug you find", repo: "exec-test" }))).plan;
    const bytes = new TextEncoder().encode(JSON.stringify({ digest: plan.digest }));
    // The session is signed out (deleted) at the moment the body is read, after the first session check has passed.
    const body = new ReadableStream<Uint8Array>({ pull(ctrl) { f.host.db.exec("delete from sessions"); ctrl.enqueue(bytes); ctrl.close(); } }, { highWaterMark: 0 });
    const res = await f.host.handle(new Request(`http://localhost/api/v1/workspace/plans/${plan.id}/approve`, { method: "POST", headers: { "x-mc-request": "1", cookie: f.cookie, "content-type": "application/json" }, body, duplex: "half" } as RequestInit));
    assert.equal(res.status, 401);
    assert.equal(f.host.db.prepare("select state from ws_plans where id = ?").get(plan.id)?.state, "proposed");
    assert.equal(f.host.db.prepare("select count(*) as n from agent_tasks").get()?.n, 0);
  } finally {
    f.close();
  }
});
