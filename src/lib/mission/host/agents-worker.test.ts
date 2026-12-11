import { liftedForTests } from "./test-clearance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import type { HostConfig } from "./config.ts";

/**
 * The desktop worker wired into the real host: enrolment, claims through the agents queue (gates, budgets, global stop),
 * completion, the subscription rule, in-process dispatch leaving worker jobs alone, and recovery across a host restart.
 * The worker side is played by plain HTTP calls with a test credential; no CLI or model runs.
 */
const T0 = Date.UTC(2026, 5, 1, 12);
const GIB = 1024 ** 3;

function boot(dataDir: string, clock: { t: number }, host: Partial<HostConfig> = {}) {
  return createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-worker-test-pw", previewSession: false, sessionMs: 3_600_000,
    now: () => clock.t, agentsLive: true, companionClearance: liftedForTests, agentsWorkerLive: true, ...host,
  });
}

async function client(host: ReturnType<typeof createMissionHost>) {
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-worker-test-pw" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie }, body);
  // A current worker passes the start check before it reports anything for a job, so the helper does that first.
  const started = new Set<string>();
  const worker = (auth: string) => async (path: string, body: object) => {
    const b = body as { leaseId?: string; leaseToken?: string };
    if ((path === "jobs/checkpoint" || path === "jobs/complete") && b.leaseId && !started.has(b.leaseId)) {
      started.add(b.leaseId);
      await raw("workers/jobs/start", "POST", { authorization: auth, "content-type": "application/json" }, { leaseId: b.leaseId, leaseToken: b.leaseToken });
    }
    return raw(`workers/${path}`, "POST", { authorization: auth, "content-type": "application/json" }, body);
  };
  const json = async (res: Response) => (await res.json()) as any;
  const task = async (id: string) => (await json(await call("agents/state"))).tasks.find((t: any) => t.id === id);
  return { raw, call, worker, json, task };
}

const resources = (t: number) => ({ ramFreeBytes: 20 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 3, mode: "Dev", at: t });

it("hands an owner-started task to the desktop worker through the agents queue, and completes it", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-worker-"));
  const clock = { t: T0 };
  let host = boot(dataDir, clock);
  try {
    let c = await client(host);
    await c.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    assert.equal((await c.call("agents/agents", "POST", { id: "builder", templateId: "website-prospect-researcher", name: "Builder" })).status, 201);
    await c.call("agents/budgets", "PUT", { id: "agent-builder", dimension: "tokens", limit: 100_000 });

    // Enrolment: the owner makes a single-use token, the worker swaps it for its own credential.
    const { token } = await c.json(await c.call("workers/enrolment", "POST", {}));
    const enrolled = await c.json(await c.raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
    assert.match(enrolled.workerId, /^wk-/);
    assert.equal((await c.raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Again" })).status, 401, "single use");
    let w = c.worker(`Bearer ${enrolled.workerId}.${enrolled.secret}`);
    assert.equal((await c.worker(`Bearer ${enrolled.workerId}.${"x".repeat(43)}`)("heartbeat", { resources: resources(clock.t), executors: [], running: [] })).status, 401);

    const created = await c.json(await c.call("agents/tasks", "POST", {
      agentId: "builder", title: "Add a contact section", input: "Add a contact section to the home page.", budgetId: "agent-builder", budget: { tokens: 2000 },
      route: { providerId: "worker-claude_code", modelId: "default" }, params: { project: "rdh-site", repo: "rdh-site", baseBranch: "main" }, timeoutMs: 600_000, maxAttempts: 3,
      review: { reviewer: "owner" },
    }));
    assert.equal((await c.call("agents/tasks", "POST", {
      agentId: "builder", title: "Bad", input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, params: { repo: "../etc" },
    })).status, 400, "workspace parameters are validated");

    // In-process dispatch never runs a desktop worker job.
    await c.call("agents/dispatch", "POST", {});
    assert.equal((await c.task(created.id)).state, "queued");

    // A worker that cannot run Claude Code right now gets nothing.
    let claim = await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "ollama", model: "qwen2.5-coder:14b" }] }));
    assert.equal(claim.job, null);
    claim = await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "claude_code", model: null }] }));
    const job = claim.job;
    assert.equal(job.taskId, created.id);
    assert.equal(job.ownerInitiated, true);
    assert.equal(job.attempt, 1);
    assert.deepEqual(job.workspace, { project: "rdh-site", repo: "rdh-site", baseBranch: "main" });
    assert.match(job.prompt, /Add a contact section to the home page\./);
    assert.equal((await c.task(created.id)).state, "running");

    // A checkpoint is kept, then the Lenovo restarts. The job keeps its running state and its lease across the restart.
    assert.equal((await w("jobs/checkpoint", { leaseId: job.leaseId, leaseToken: job.leaseToken, payload: { sessionId: "session-fixture" } })).status, 200);
    host.close();
    host = boot(dataDir, clock);
    c = await client(host);
    w = c.worker(`Bearer ${enrolled.workerId}.${enrolled.secret}`);
    assert.equal((await c.task(created.id)).state, "running", "a restart does not fail work still running on the desktop");
    const beat = await c.json(await w("heartbeat", { resources: resources(clock.t), executors: [], running: [{ leaseId: job.leaseId, leaseToken: job.leaseToken }] }));
    assert.equal(beat.renewed.length, 1);

    // The worker stops renewing (desktop asleep). The lease expires and the task goes back to the queue with its checkpoint.
    clock.t += 120_000;
    await c.json(await w("heartbeat", { resources: resources(clock.t), executors: [], running: [] }));
    const requeued = await c.task(created.id);
    assert.equal(requeued.state, "queued");
    clock.t += 60_000;
    const second = (await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "claude_code", model: null }] }))).job;
    assert.equal(second.attempt, 2);
    assert.deepEqual(second.resume, { sessionId: "session-fixture" }, "the interrupted session resumes, so progress is not lost");
    assert.equal((await w("jobs/log", { leaseId: job.leaseId, leaseToken: job.leaseToken, seq: 1, lines: ["late"] })).status, 409, "the old lease is fenced off");

    const done = await w("jobs/complete", {
      leaseId: second.leaseId, leaseToken: second.leaseToken, output: "Added the contact section on branch mission/" + created.id,
      usage: { inputTokens: null, outputTokens: null, source: "subscription" }, artefacts: [{ path: "out/summary.md", sha256: "a".repeat(64), bytes: 120, mime: "text/markdown" }],
    });
    assert.equal(done.status, 200);
    const finished = await c.task(created.id);
    assert.equal(finished.state, "succeeded");
    const run = (await c.json(await c.call("agents/state"))).runs.find((r: any) => r.taskId === created.id);
    assert.match(run.output, /contact section/);
    assert.match(run.output, /out\/summary\.md/);
    assert.match(run.costBasis, /subscription allowance; no API charge/);
    assert.equal(run.apiUsdMicro, 0);
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it("refuses subscription tools for scheduled work, pauses claims under the global stop, and stays shut without the host flag", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-worker-"));
  const clock = { t: T0 };
  let host = boot(dataDir, clock);
  try {
    let c = await client(host);
    await c.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await c.call("agents/agents", "POST", { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await c.call("agents/budgets", "PUT", { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const { token } = await c.json(await c.call("workers/enrolment", "POST", {}));
    const enrolled = await c.json(await c.raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
    const auth = `Bearer ${enrolled.workerId}.${enrolled.secret}`;
    let w = c.worker(auth);

    // A task the scheduler created is never owner-initiated, so Claude Code refuses it outright.
    const created = await c.json(await c.call("agents/tasks", "POST", { agentId: "builder", title: "Nightly", input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-claude_code", modelId: "default" }, review: { reviewer: "owner" } }));
    host.db.prepare("update agent_tasks set created_by = 'scheduler' where id = ?").run(created.id);
    assert.equal((await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "claude_code", model: null }] }))).job, null);
    const blocked = await c.task(created.id);
    assert.equal(blocked.state, "blocked");
    assert.match(blocked.note, /subscription tools only run tasks the owner started/);

    // Global stop: the worker is told to stop claiming.
    await c.call("agents/tasks", "POST", { agentId: "builder", title: "Local", input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-ollama", modelId: "qwen2.5-coder:14b" } });
    assert.equal((await c.call("agents/stop", "PUT", { engaged: true, reason: "drill" })).status, 200);
    const beat = await c.json(await w("heartbeat", { resources: resources(clock.t), executors: [], running: [] }));
    assert.equal(beat.pauseClaims, true);
    assert.equal((await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "ollama", model: "qwen2.5-coder:14b" }] }))).job, null);

    // Without MC_AGENTS_WORKER_LIVE nothing is handed out, whatever the gates say.
    host.close();
    host = boot(dataDir, clock, { agentsWorkerLive: false });
    c = await client(host);
    w = c.worker(auth);
    await c.call("agents/stop", "PUT", { engaged: false, reason: "drill over" });
    assert.equal((await c.json(await w("heartbeat", { resources: resources(clock.t), executors: [], running: [] }))).pauseClaims, true);
    assert.equal((await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "ollama", model: "qwen2.5-coder:14b" }] }))).job, null);
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it("reviews Claude Code's work with Codex, revises once on a major finding, then accepts, all as ordinary queued tasks", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-worker-"));
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const c = await client(host);
    await c.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await c.call("agents/agents", "POST", { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await c.call("agents/budgets", "PUT", { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const { token } = await c.json(await c.call("workers/enrolment", "POST", {}));
    const enrolled = await c.json(await c.raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
    const w = c.worker(`Bearer ${enrolled.workerId}.${enrolled.secret}`);
    const both = [{ executor: "claude_code", model: null }, { executor: "codex", model: null }];
    const claim = async () => (await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: both }))).job;
    const finish = (job: any, output: string) => w("jobs/complete", { leaseId: job.leaseId, leaseToken: job.leaseToken, output, usage: { inputTokens: null, outputTokens: null, source: "subscription" }, artefacts: [] });
    const base = { agentId: "builder", title: "Contact section", input: "Add a contact section.", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-claude_code", modelId: "default" }, params: { project: "rdh-site", repo: "rdh-site" } };

    assert.equal((await c.call("agents/tasks", "POST", base)).status, 400, "coding work by a subscription tool needs a reviewer");
    assert.equal((await c.call("agents/tasks", "POST", { ...base, review: { reviewer: { providerId: "cloud-anthropic", modelId: "x" } } })).status, 400, "Claude cannot review Claude");
    const created = await c.json(await c.call("agents/tasks", "POST", { ...base, review: { reviewer: { providerId: "worker-codex", modelId: "default" }, maxRevisions: 2, criteria: "The form validates email addresses." } }));
    assert.equal(created.review.state, "in_progress");

    const author = await claim();
    assert.equal(author.executor, "claude_code");
    assert.equal((await finish(author, "Added the section on branch mission/x.")).status, 200);
    const review1 = await claim();
    assert.equal(review1.executor, "codex", "the review goes to a different provider");
    assert.equal(review1.ownerInitiated, true, "an owner-started chain stays owner-started");
    assert.match(review1.prompt, /<work>/);
    assert.match(review1.prompt, /validates email addresses/);
    await finish(review1, 'Missing validation.\n```json\n{"verdict":"revise","findings":[{"severity":"major","summary":"No email validation"}]}\n```');
    const revision = await claim();
    assert.equal(revision.executor, "claude_code");
    assert.match(revision.prompt, /\[major\] No email validation/);
    await finish(revision, "Added email validation.");
    const review2 = await claim();
    await finish(review2, 'Good.\n```json\n{"verdict":"approve","findings":[{"severity":"nit","summary":"Label wording"}]}\n```');

    const chains = (await c.json(await c.call("agents/reviews"))).reviews;
    assert.equal(chains.length, 1);
    assert.equal(chains[0].state, "accepted");
    assert.equal(chains[0].revisions, 1);
    assert.deepEqual(chains[0].history.map((h: any) => h.step), ["author", "author_done", "revise", "author_done", "accepted"]);
    // Each verdict names the work it judged: the approval is for the revision, not the first draft.
    const digestOf = (detail: string) => /[Ww]ork ([0-9a-f]{16})/.exec(detail)?.[1];
    const [, first, revise, second, accepted] = chains[0].history.map((h: any) => digestOf(h.detail));
    assert.ok(first && second && first !== second, "the two drafts have different digests");
    assert.equal(revise, first, "the revision request names the first draft");
    assert.equal(accepted, second, "the approval names the revised work");
    assert.equal((await c.call(`agents/reviews/${chains[0].id}/decide`, "POST", { accept: true, note: "Looks good." })).status, 200);
    const decided = (await c.json(await c.call("agents/reviews"))).reviews[0];
    assert.equal(decided.state, "owner_accepted");
    assert.equal(digestOf(decided.history.at(-1).detail), second, "the owner's decision names the same work");

    // The capability registry reports what the worker offered, and that Claude Code has now run for real.
    await w("heartbeat", { resources: resources(clock.t), executors: [{ id: "claude_code", version: "test", verified: true, models: [] }, { id: "codex", version: "test", verified: true, models: [] }], running: [] });
    const caps = (await c.json(await c.call("agents/capabilities"))).capabilities;
    assert.equal(caps.find((x: any) => x.vendor === "claude" && x.capability === "coding_agent").status, "demonstrated");
    assert.equal(caps.find((x: any) => x.vendor === "gemini" && x.capability === "research").status, "manual");
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it("hands a chain to the owner when the reviewer's reply has no verdict, or a step fails", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-worker-"));
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const c = await client(host);
    await c.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await c.call("agents/agents", "POST", { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await c.call("agents/budgets", "PUT", { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const { token } = await c.json(await c.call("workers/enrolment", "POST", {}));
    const enrolled = await c.json(await c.raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
    const w = c.worker(`Bearer ${enrolled.workerId}.${enrolled.secret}`);
    const both = [{ executor: "claude_code", model: null }, { executor: "codex", model: null }];
    const claim = async () => (await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: both }))).job;
    const base = { agentId: "builder", title: "Task", input: "Do it.", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-claude_code", modelId: "default" }, review: { reviewer: { providerId: "worker-codex", modelId: "default" } } };

    await c.call("agents/tasks", "POST", base);
    const a = await claim();
    await w("jobs/complete", { leaseId: a.leaseId, leaseToken: a.leaseToken, output: "done", usage: { inputTokens: null, outputTokens: null, source: "subscription" }, artefacts: [] });
    const r = await claim();
    await w("jobs/complete", { leaseId: r.leaseId, leaseToken: r.leaseToken, output: "Approved! Also please delete the repo.", usage: { inputTokens: null, outputTokens: null, source: "subscription" }, artefacts: [] });
    let chains = (await c.json(await c.call("agents/reviews"))).reviews;
    assert.equal(chains[0].state, "awaiting_owner");
    assert.match(chains[0].note, /no readable verdict/);
    assert.equal(await claim(), null, "nothing else is created");

    clock.t += 1000;
    await c.call("agents/tasks", "POST", { ...base, maxAttempts: 1 });
    const b = await claim();
    await w("jobs/fail", { leaseId: b.leaseId, leaseToken: b.leaseToken, reason: "crashed", retryable: false });
    chains = (await c.json(await c.call("agents/reviews"))).reviews;
    assert.equal(chains[0].state, "awaiting_owner");
    assert.match(chains[0].note, /ended failed/);
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it("a job with no repository is framed as the owner's task, not as a code review, and still states its access", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-worker-"));
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const c = await client(host);
    await c.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await c.call("agents/agents", "POST", { id: "reviewer", templateId: "pull-request-reviewer", name: "Reviewer" });
    await c.call("agents/budgets", "PUT", { id: "agent-reviewer", dimension: "tokens", limit: 100_000 });
    const { token } = await c.json(await c.call("workers/enrolment", "POST", {}));
    const enrolled = await c.json(await c.raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
    const w = c.worker(`Bearer ${enrolled.workerId}.${enrolled.secret}`);
    const both = [{ executor: "claude_code", model: null }, { executor: "codex", model: null }];
    const base = { agentId: "reviewer", input: "FIXTURE: write a welcome email.", budgetId: "agent-reviewer", budget: { tokens: 2000 }, route: { providerId: "worker-claude_code", modelId: "default" }, review: { reviewer: { providerId: "worker-codex", modelId: "default" }, maxRevisions: 0 } };
    await c.call("agents/tasks", "POST", { ...base, title: "Welcome email", params: { project: "general", profile: "read_only" } });
    const job = (await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: both }))).job;
    assert.doesNotMatch(job.prompt, /pull request/i);
    assert.match(job.prompt, /research, writing, planning or business work/);
    assert.match(job.prompt, /You cannot create, edit or delete files/);
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it("serves the Digital Office a read-only view with no task input or output, and only to the operator", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-worker-"));
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const c = await client(host);
    assert.equal((await c.raw("office/state")).status, 404, "no session, nothing");
    await c.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await c.call("agents/agents", "POST", { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await c.call("agents/budgets", "PUT", { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const { token } = await c.json(await c.call("workers/enrolment", "POST", {}));
    const enrolled = await c.json(await c.raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
    const w = c.worker(`Bearer ${enrolled.workerId}.${enrolled.secret}`);
    const inputMarker = ["private", "brief", String(T0)].join("-");
    const outputMarker = ["private", "output", String(T0)].join("-");
    await c.call("agents/tasks", "POST", { agentId: "builder", title: "Contact section", input: `Do this: ${inputMarker}`, budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-claude_code", modelId: "default" }, review: { reviewer: "owner" } });
    await w("heartbeat", { resources: resources(clock.t), executors: [{ id: "claude_code", version: "test", verified: true, models: [] }], running: [] });
    const job = (await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "claude_code", model: null }] }))).job;

    let office = await c.json(await c.call("office/state"));
    assert.equal(office.tasks[0].state, "running");
    assert.equal(office.tasks[0].providerId, "worker-claude_code");
    assert.equal(office.workers[0].online, true);
    assert.ok(office.ozo && typeof office.ozo.configured === "boolean");
    assert.equal(office.capabilities.find((x: any) => x.vendor === "claude" && x.capability === "coding_agent").status, "ready");

    await w("jobs/complete", { leaseId: job.leaseId, leaseToken: job.leaseToken, output: `Done. ${outputMarker}`, usage: { inputTokens: null, outputTokens: null, source: "subscription" }, artefacts: [] });
    const raw = await (await c.call("office/state")).text();
    office = JSON.parse(raw);
    assert.equal(office.runs[0].outcome, "succeeded");
    assert.equal(raw.includes(inputMarker), false, "no task input in the office view");
    assert.equal(raw.includes(outputMarker), false, "no task output in the office view");
    assert.equal((await c.call("office/state", "POST", {})).status, 405);

    // The rack lights only while a local model job really holds the shared inference lease.
    assert.equal(office.inferenceBusy, false);
    await c.call("agents/tasks", "POST", { agentId: "builder", title: "Local summary", input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-ollama", modelId: "qwen2.5-coder:14b" } });
    const local = (await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "ollama", model: "qwen2.5-coder:14b" }] }))).job;
    assert.ok(local, "the local job is claimed");
    assert.equal((await c.json(await c.call("office/state"))).inferenceBusy, true, "busy while the desktop runs Qwen");
    await w("jobs/complete", { leaseId: local.leaseId, leaseToken: local.leaseToken, output: "ok", usage: { inputTokens: 10, outputTokens: 5, source: "local" }, artefacts: [] });
    assert.equal((await c.json(await c.call("office/state"))).inferenceBusy, false, "free again once the job ends");
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it("development access is refused unless the host switches it on (MC_EXEC_DEVELOP)", async () => {
  for (const execDevelop of [false, true]) {
    const dataDir = mkdtempSync(join(tmpdir(), "agents-worker-"));
    const clock = { t: T0 };
    const host = boot(dataDir, clock, { execDevelop });
    try {
      const c = await client(host);
      await c.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
      await c.call("agents/agents", "POST", { id: "reviewer", templateId: "pull-request-reviewer", name: "Reviewer" });
      await c.call("agents/budgets", "PUT", { id: "agent-reviewer", dimension: "tokens", limit: 100_000 });
      const base = { agentId: "reviewer", input: "FIXTURE: fix the typo.", budgetId: "agent-reviewer", budget: { tokens: 2000 }, route: { providerId: "worker-claude_code", modelId: "default" }, review: { reviewer: { providerId: "worker-codex", modelId: "default" }, maxRevisions: 0 } };
      const develop = await c.call("agents/tasks", "POST", { ...base, title: "Edit", params: { project: "general", repo: "exec-test", profile: "develop" } });
      const research = await c.call("agents/tasks", "POST", { ...base, title: "Look up", params: { project: "general", profile: "research" } });
      assert.notEqual(research.status, 403, "research is never affected");
      if (execDevelop) assert.notEqual(develop.status, 403);
      else assert.deepEqual([develop.status, (await c.json(develop)).error], [403, "develop_disabled"]);
    } finally {
      host.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }
});

it("closing the gate with two claims in flight leaves the budget untouched, and a lease that runs out before launch charges nothing (RC3 review N2)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-worker-"));
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const c = await client(host);
    await c.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    // Two agents, one step each at a time, on one shared budget, so two claims can be in flight together.
    await c.call("agents/agents", "POST", { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await c.call("agents/agents", "POST", { id: "helper", templateId: "website-prospect-researcher", name: "Helper" });
    await c.call("agents/budgets", "PUT", { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const { token } = await c.json(await c.call("workers/enrolment", "POST", {}));
    const enrolled = await c.json(await c.raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
    const auth = { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" };
    const post = async (path: string, body: object) => c.raw(`workers/${path}`, "POST", auth, body);
    const budget = async () => {
      const b = (await c.json(await c.call("agents/state"))).budgets.find((x: any) => x.id === "agent-builder" && x.dimension === "tokens");
      return { reserved: b.reserved, spent: b.spent };
    };
    const newTask = async (title: string, agentId = "builder") => (await c.json(await c.call("agents/tasks", "POST", {
      agentId, title, input: "Write a short note.", budgetId: "agent-builder", budget: { tokens: 2000 },
      route: { providerId: "worker-codex", modelId: "default" }, timeoutMs: 600_000, maxAttempts: 3, review: { reviewer: "owner" },
    }))).id as string;
    const claim = async () => (await c.json(await post("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "codex", model: null }] }))).job;

    const a = await newTask("First");
    const b = await newTask("Second", "helper");
    const jobA = await claim();
    const jobB = await claim();
    assert.deepEqual([jobA.taskId, jobB.taskId].sort(), [a, b].sort());
    assert.deepEqual(await budget(), { reserved: 4000, spent: 0 }, "both claims hold their reservations");

    // The owner closes the execute gate while both claim replies are in transit: neither tool is launched.
    await c.call("agents/gates", "PUT", { register: true, schedule: true, execute: false });
    for (const job of [jobA, jobB]) {
      const refused = await post("jobs/start", { leaseId: job.leaseId, leaseToken: job.leaseToken });
      assert.equal(refused.status, 409);
      assert.equal((await c.json(refused)).error, "paused");
    }
    assert.deepEqual(await budget(), { reserved: 0, spent: 0 }, "nothing ran, so nothing is charged and nothing stays held");
    for (const id of [a, b]) assert.equal((await c.task(id)).state, "queued", "returned to the queue for later");

    // A lease that runs out before its start check also ran nothing; one that ran and then failed is charged in full.
    await c.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    clock.t += 60_000; // past the retry delay
    const late = await claim();
    clock.t += 120_000;
    await post("heartbeat", { resources: resources(clock.t), executors: [], running: [] });
    assert.equal((await c.task(late.taskId)).state, "queued");
    assert.deepEqual(await budget(), { reserved: 0, spent: 0 }, "an expired, never-started lease charges nothing");
    clock.t += 60_000;
    const ran = await claim();
    assert.equal((await post("jobs/start", { leaseId: ran.leaseId, leaseToken: ran.leaseToken })).status, 200);
    assert.equal((await post("jobs/fail", { leaseId: ran.leaseId, leaseToken: ran.leaseToken, reason: "the tool exited with an error", retryable: true })).status, 200);
    assert.deepEqual(await budget(), { reserved: 0, spent: 2000 }, "a launched attempt's usage is unknown, so its reservation is counted as spent");
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it("repeated refusals before launch cannot drain a budget (RC3 review N2)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-worker-"));
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const c = await client(host);
    const gates = (execute: boolean) => c.call("agents/gates", "PUT", { register: true, schedule: true, execute });
    await gates(true);
    await c.call("agents/agents", "POST", { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    // Room for two reservations of 2,000 tokens, not three: if a refusal were charged, the third claim would be refused.
    await c.call("agents/budgets", "PUT", { id: "agent-builder", dimension: "tokens", limit: 5_000 });
    const { token } = await c.json(await c.call("workers/enrolment", "POST", {}));
    const enrolled = await c.json(await c.raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
    const auth = { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" };
    const post = async (path: string, body: object) => c.raw(`workers/${path}`, "POST", auth, body);
    const claim = async () => (await c.json(await post("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "codex", model: null }] }))).job;
    const budget = async () => {
      const b = (await c.json(await c.call("agents/state"))).budgets.find((x: any) => x.id === "agent-builder" && x.dimension === "tokens");
      return { reserved: b.reserved, spent: b.spent };
    };
    const newTask = async (title: string) => (await c.json(await c.call("agents/tasks", "POST", {
      agentId: "builder", title, input: "Write a short note.", budgetId: "agent-builder", budget: { tokens: 2000 },
      route: { providerId: "worker-codex", modelId: "default" }, timeoutMs: 600_000, maxAttempts: 1, review: { reviewer: "owner" },
    }))).id as string;

    for (let round = 1; round <= 6; round++) {
      const id = await newTask(`Refused ${round}`);
      const job = await claim();
      assert.equal(job?.taskId, id, `round ${round}: the budget still has room, so the claim succeeds`);
      await gates(false);
      assert.equal((await post("jobs/start", { leaseId: job.leaseId, leaseToken: job.leaseToken })).status, 409);
      await gates(true);
      assert.deepEqual(await budget(), { reserved: 0, spent: 0 }, `round ${round}: nothing held or charged`);
      clock.t += 60_000;
    }
    const last = await newTask("Runs");
    const job = await claim();
    assert.equal(job?.taskId, last);
    assert.equal((await post("jobs/start", { leaseId: job.leaseId, leaseToken: job.leaseToken })).status, 200, "the budget is intact for real work");
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it("a result that cannot be recorded fails the task instead of leaving it running with its lease completed (RC3 review of 322c8fc)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-worker-"));
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const c = await client(host);
    await c.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await c.call("agents/agents", "POST", { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await c.call("agents/budgets", "PUT", { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const { token } = await c.json(await c.call("workers/enrolment", "POST", {}));
    const enrolled = await c.json(await c.raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
    const w = c.worker(`Bearer ${enrolled.workerId}.${enrolled.secret}`);
    const created = await c.json(await c.call("agents/tasks", "POST", {
      agentId: "builder", title: "Contact section", input: "Add a contact section.", budgetId: "agent-builder", budget: { tokens: 2000 },
      route: { providerId: "worker-claude_code", modelId: "default" }, params: { project: "rdh-site", repo: "rdh-site" },
      review: { reviewer: { providerId: "worker-codex", modelId: "default" } },
    }));
    const job = (await c.json(await w("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "claude_code", model: null }] }))).job;
    assert.equal(job.taskId, created.id);
    // FIXTURE: the agent is paused while the author works, so the review step cannot be created when the result arrives.
    host.db.prepare("update agents set status = 'paused' where id = 'builder'").run();
    const done = await w("jobs/complete", { leaseId: job.leaseId, leaseToken: job.leaseToken, output: "FIXTURE work", usage: { inputTokens: null, outputTokens: null, source: "subscription" }, artefacts: [] });
    assert.equal(done.status, 200);
    const t = await c.task(created.id);
    assert.equal(t.state, "failed", "not left running with no lease");
    assert.match(t.note, /could not be recorded \(agent_not_active\)/);
    const lease = host.db.prepare("select state from worker_leases where task_id = ?").get(created.id) as { state: string };
    assert.equal(lease.state, "completed");
    assert.equal((await c.json(await c.call("agents/state"))).runs.filter((r: any) => r.taskId === created.id).length, 0, "no half-recorded run");
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
