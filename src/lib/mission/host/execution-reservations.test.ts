import { liftedForTests } from "./test-clearance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";

/**
 * Delegated work reserves tokens sized by the task, through the real host: a chat hands work to the desktop worker, and
 * each step's reservation comes from the estimator. The worker side is played by plain HTTP calls with a test credential;
 * no CLI or model runs, and every token count below is a FIXTURE figure.
 */
const T0 = Date.UTC(2026, 11, 6, 12);
const GIB = 1024 ** 3;
const resources = (t: number) => ({ ramFreeBytes: 20 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 3, mode: "Dev", at: t });
const both = [{ executor: "claude_code", model: null }, { executor: "codex", model: null }];
const approve = 'FIXTURE review.\n```json\n{"verdict":"approve","findings":[]}\n```';
const objective = "FIXTURE: explain what lowStock does in src/stock.js and name any bug.";

async function setup(limit: number) {
  const dataDir = mkdtempSync(join(tmpdir(), "exec-reserve-"));
  const clock = { t: T0 };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-reserve-test-pw", previewSession: false, sessionMs: 3_600_000,
    now: () => clock.t, agentsLive: true, companionClearance: liftedForTests, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }],
  });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-reserve-test-pw" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie, "content-type": "application/json" }, body);
  const json = async (res: Response) => (await res.json()) as any;
  assert.equal((await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false })).status, 200);
  await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
  assert.equal((await call("agents/agents", "POST", { id: "reviewer", templateId: "pull-request-reviewer", name: "Reviewer" })).status, 201);
  await call("agents/budgets", "PUT", { id: "agent-reviewer", dimension: "tokens", limit });
  const { token } = await json(await call("workers/enrolment", "POST", {}));
  const enrolled = await json(await raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
  const worker = (path: string, body: object) => raw(`workers/${path}`, "POST", { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" }, body);
  const claim = async () => (await json(await worker("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: both }))).job;
  const complete = async (job: any, output: string, inputTokens: number | null, outputTokens: number | null) =>
    (await worker("jobs/start", { leaseId: job.leaseId, leaseToken: job.leaseToken }), worker("jobs/complete", { leaseId: job.leaseId, leaseToken: job.leaseToken, output, usage: { inputTokens, outputTokens, source: "subscription" }, artefacts: [] }));
  const start = async () => {
    const made = await call("workspace/chats", "POST", {});
    assert.equal(made.status, 201, await made.clone().text());
    const chat = (await json(made)).chat;
    const res = await call("workspace/executions", "POST", { chatId: chat.id, objective, repo: "exec-test", profile: "read_only", author: "claude_code", reviewer: "codex", maxRevisions: 1 });
    assert.equal(res.status, 201, await res.clone().text());
    return (await json(res)).execution;
  };
  const state = async () => json(await call("agents/state"));
  const budget = async () => (await state()).budgets.find((b: any) => b.id === "agent-reviewer" && b.dimension === "tokens");
  const reservationEvent = (taskId: string) => host.db.prepare("select detail from agent_events where task_id=? and kind='reservation'").all(taskId).map((r) => String(r.detail));
  return { host, clock, call, json, claim, complete, start, state, budget, reservationEvent, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

it("a delegated chain reserves per step by tool and role, records the basis, and settles what was measured", async () => {
  const f = await setup(1_000_000);
  try {
    const execution = await f.start();
    let tasks = (await f.state()).tasks;
    const root = tasks.find((t: any) => t.id === execution.rootTaskId);
    // Claude Code author, read-only, repository attached, 69-character brief: 50,000 + 23 × 4, rounded up.
    assert.equal(root.budgetRequest.tokens, 51_000, "no longer the old fixed 200,000");
    assert.deepEqual(f.reservationEvent(root.id), ["51000 tokens reserved; default for Claude Code author, read-only, with a repository, 69-character prompt"]);

    const author = await f.claim();
    assert.equal(author.taskId, root.id);
    assert.equal((await f.budget()).reserved, 51_000);
    await f.complete(author, "FIXTURE: lowStock uses < where <= was meant.", 9_000, 3_000);
    assert.deepEqual(await f.budget(), { id: "agent-reviewer", dimension: "tokens", limit: 1_000_000, reserved: 0, spent: 12_000, remaining: 988_000 }, "the measured 12,000 is charged, the rest released");

    // The reviewer step is sized for Codex reviewing, from its own prompt (the brief plus the work), not copied from the author.
    tasks = (await f.state()).tasks;
    const review = tasks.find((t: any) => t.title.startsWith("Review work:"));
    assert.ok(review.budgetRequest.tokens >= 110_000 && review.budgetRequest.tokens <= 200_000, String(review.budgetRequest.tokens));
    assert.match(f.reservationEvent(review.id)[0]!, /^\d+ tokens reserved; default for Codex reviewer, read-only, with a repository, [\d,]+-character prompt$/);

    // What the execution page shows: measured tokens and the reservation with its basis, side by side.
    const reviewJob = await f.claim();
    await f.complete(reviewJob, approve, null, null);
    const detail = await f.json(await f.call(`workspace/executions/${execution.id}`));
    const [work, rev] = detail.steps;
    assert.equal(work.tokens, 12_000);
    assert.equal(work.reservedTokens, 51_000);
    assert.match(work.reservationBasis, /default for Claude Code author/);
    assert.equal(rev.tokens, null, "unknown usage is not reported as a measurement");
    assert.equal(rev.reservedTokens, review.budgetRequest.tokens);
    // Unknown usage is still charged as its whole reservation.
    assert.equal((await f.budget()).spent, 12_000 + review.budgetRequest.tokens);
  } finally { f.close(); }
});

it("once enough runs are measured, the next step's reservation comes from them", async () => {
  const f = await setup(2_000_000);
  try {
    for (const used of [10_000, 12_000, 14_000]) {
      await f.start();
      await f.complete(await f.claim(), "FIXTURE: the work.", used - 2_000, 2_000);
      await f.complete(await f.claim(), approve, 20_000, 1_000);
      f.clock.t += 1000;
    }
    const execution = await f.start();
    const root = (await f.state()).tasks.find((t: any) => t.id === execution.rootTaskId);
    // 90th percentile of 10,000, 12,000 and 14,000 is 14,000; plus 25% is 17,500, rounded up.
    assert.equal(root.budgetRequest.tokens, 18_000);
    assert.deepEqual(f.reservationEvent(root.id), ["18000 tokens reserved; measured: 90th percentile of the last 3 Claude Code author runs, read-only was 14,000 tokens, plus 25% margin"]);
    // The reviewer runs measured 21,000 each, so the review is sized from them too.
    await f.complete(await f.claim(), "FIXTURE: the work.", 5_000, 1_000);
    const review = (await f.state()).tasks.find((t: any) => t.title.startsWith("Review work:") && t.state === "queued");
    assert.equal(review.budgetRequest.tokens, 27_000); // 21,000 × 1.25 = 26,250
  } finally { f.close(); }
});

it("the hard cap still refuses a step whose estimate does not fit what is left", async () => {
  const f = await setup(120_000);
  try {
    const execution = await f.start();
    await f.complete(await f.claim(), "FIXTURE: the work.", 9_000, 3_000);
    // 108,000 is left; the Codex review needs at least 110,000, so the claim refuses it and nothing is reserved.
    assert.equal(await f.claim(), null);
    const review = (await f.state()).tasks.find((t: any) => t.title.startsWith("Review work:"));
    assert.equal(review.state, "blocked");
    assert.match(review.note, /Budget exhausted or not approved: tokens\./);
    assert.deepEqual(await f.budget(), { id: "agent-reviewer", dimension: "tokens", limit: 120_000, reserved: 0, spent: 12_000, remaining: 108_000 });
    assert.ok(execution.id);
  } finally { f.close(); }
});

it("a step that uses more than it reserved is charged truthfully, and what the limit cannot cover is stated", async () => {
  const f = await setup(60_000);
  try {
    await f.start();
    const job = await f.claim();
    assert.equal((await f.budget()).reserved, 51_000);
    await f.complete(job, "FIXTURE: a long run.", 70_000, 5_000); // 75,000 used against a 51,000 reservation and a 60,000 limit
    const s = await f.state();
    const run = s.runs.find((r: any) => r.taskId === job.taskId);
    assert.equal(run.tokens, 75_000, "the measurement is stored as reported");
    assert.match(run.costBasis, /OVERRUN tokens: used 75000, reserved 51000, charged 60000, 15000 could not be charged \(limit reached\)/);
    assert.deepEqual(await f.budget(), { id: "agent-reviewer", dimension: "tokens", limit: 60_000, reserved: 0, spent: 60_000, remaining: 0 }, "the limit still holds");
    assert.ok(f.host.db.prepare("select detail from agent_events where kind='budget_overrun'").all().some((e) => /used 75000, reserved 51000/.test(String(e.detail))));
    // Nothing else can start: the review is refused at the cap.
    assert.equal(await f.claim(), null);
  } finally { f.close(); }
});

it("the worker cannot report impossible usage: the report is refused and the reservation stays held", async () => {
  const f = await setup(1_000_000);
  try {
    await f.start();
    const job = await f.claim();
    for (const [inputTokens, outputTokens] of [[-1, 10], [1.5, 10], ["9000", 10], [10, -3]] as const) {
      const res = await f.complete(job, "FIXTURE: the work.", inputTokens as never, outputTokens as never);
      assert.equal(res.status, 400, `${String(inputTokens)} + ${String(outputTokens)} is refused`);
    }
    assert.deepEqual(await f.budget(), { id: "agent-reviewer", dimension: "tokens", limit: 1_000_000, reserved: 51_000, spent: 0, remaining: 949_000 }, "nothing charged or released by a refused report");
    // A valid report afterwards still settles normally.
    assert.equal((await f.complete(job, "FIXTURE: the work.", 9_000, 3_000)).status, 200);
    assert.equal((await f.budget()).spent, 12_000);
  } finally { f.close(); }
});
