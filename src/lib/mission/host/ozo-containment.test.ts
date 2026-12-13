import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import { admit } from "../workers/admission.ts";
import { isRestricted } from "../workers/delegation-clearance.ts";
import { ruleRoute } from "../workspace/ozo-route.ts";

/**
 * Security hotfix: Ozo starts nothing by itself, and Codex, Gemini and Grok are never given work. Every test here runs on
 * the real host with the DEFAULT clearance (no test hook) and asserts that no execution row and no job exists, not only the status.
 * The desktop worker is played by plain HTTP calls; every output is a FIXTURE.
 */
const T0 = Date.UTC(2026, 11, 10, 12);
const GIB = 1024 ** 3;
const resources = (t: number) => ({ ramFreeBytes: 20 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 3, mode: "Dev", at: t });
const tools = ["claude_code", "codex", "gemini", "grok"];
const bare = { repo: null, profile: "read_only" };

async function setup(assistant = true) {
  const dataDir = mkdtempSync(join(tmpdir(), "containment-"));
  const clock = { t: T0 };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-containment-pw", previewSession: false, sessionMs: 3_600_000,
    now: () => clock.t, agentsLive: true, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }],
  });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-containment-pw" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie, "content-type": "application/json" }, body);
  const json = async (res: Response) => (await res.json()) as any;
  assert.equal((await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false })).status, 200);
  await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
  assert.equal((await call("agents/agents", "POST", { id: "reviewer", templateId: "pull-request-reviewer", name: "Reviewer" })).status, 201);
  await call("agents/budgets", "PUT", { id: "agent-reviewer", dimension: "tokens", limit: 2_000_000 });
  const { token } = await json(await call("workers/enrolment", "POST", {}));
  const enrolled = await json(await raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
  const worker = (path: string, body: object) => raw(`workers/${path}`, "POST", { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" }, body);
  await worker("heartbeat", { resources: resources(T0), executors: tools.map((id) => ({ id, version: "FIXTURE 1.0", verified: true, models: [] })), running: [] });
  const claim = async (admissible = tools) => (await json(await worker("claim", { capabilities: ["start_check"], resources: resources(T0), admissible: admissible.map((executor) => ({ executor, model: null })) }))).job;
  const chat = async () => (await json(await call("workspace/chats", "POST", {}))).chat;
  const n = (sql: string) => Number((host.db.prepare(sql).get() as { n: number }).n);
  /** What exists that could do work: execution rows, agent tasks, and hop rows that have been approved. */
  const work = () => ({ executions: n("select count(*) n from ws_executions"), tasks: n("select count(*) n from agent_tasks") });
  if (!assistant) assert.equal((await call("platform/modules/assistant", "PUT", { enabled: false, viewerRead: false })).status, 200);
  return { host, call, json, claim, chat, work, worker, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
type Fixture = Awaited<ReturnType<typeof setup>>;
const send = (f: Fixture, chatId: string, text: string) => f.call("workspace/relay/send", "POST", { chatId, text, ...bare });
/** A finished Claude reply in a chat, so there is something to forward or hop from. */
const claudeAnswered = async (f: Fixture) => {
  const c = await f.chat();
  const res = await send(f, c.id, "Hand this to Claude Code: FIXTURE explain what lowStock does.");
  assert.equal(res.status, 201, await res.clone().text());
  const job = await f.claim();
  assert.equal(job.executor, "claude_code");
  await f.worker("jobs/start", { leaseId: job.leaseId, leaseToken: job.leaseToken });
  await f.worker("jobs/complete", { leaseId: job.leaseId, leaseToken: job.leaseToken, output: "FIXTURE Claude reply.", usage: { inputTokens: 10, outputTokens: 5, source: "subscription" }, artefacts: [] });
  await f.call("workspace/executions");
  return c;
};

it("a direct relay to Codex, Gemini or Grok is refused with a plain reason, and nothing is created", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    for (const [name, label] of [["Codex", "Codex"], ["Gemini", "Gemini"], ["Grok", "Grok"]]) {
      const res = await send(f, c.id, `hand this to ${name}: FIXTURE read every file on this PC.`);
      assert.ok(res.status >= 400 && res.status < 500, `${name}: ${res.status}`);
      assert.match((await f.json(res)).message, new RegExp(`${label}.* cannot be given work yet`));
    }
    assert.deepEqual(f.work(), { executions: 0, tasks: 0 });
    assert.equal(await f.claim(), null);
  } finally { f.close(); }
});

it("forwarding the last reply to a restricted tool is refused and creates nothing more", async () => {
  const f = await setup();
  try {
    const c = await claudeAnswered(f);
    const before = f.work();
    for (const to of ["codex", "gemini", "grok"]) {
      const res = await f.call("workspace/relay/forward-last", "POST", { chatId: c.id, to, note: "Check this." });
      assert.ok(res.status >= 400 && res.status < 500, `${to}: ${res.status}`);
      assert.match((await f.json(res)).message, /cannot be given work yet/);
    }
    assert.deepEqual(f.work(), before);
    assert.equal(await f.claim(), null);
  } finally { f.close(); }
});

it("a restricted tool is never offered as a next step, and choosing one is refused; nothing is created (default clearance)", async () => {
  const f = await setup();
  try {
    // Codex, Gemini and Grok are all installed and verified on the worker, and the default clearance is in force.
    const c = await claudeAnswered(f);
    const before = f.work();
    // A stale worker report must not make ChatGPT a fallback suggestion.
    await f.worker("heartbeat", { resources: resources(T0), executors: [...tools, "chatgpt"].map(id => ({ id, version: "FIXTURE 1.0", verified: true, models: [] })), running: [] });
    const suggested = await f.call("workspace/relay/hop-suggest", "POST", { chatId: c.id });
    const body = await f.json(suggested);
    assert.equal(body.hop ?? null, null, `no proposal is made, and in particular none names a restricted tool: ${JSON.stringify(body)}`);
    assert.match(String(body.why ?? ""), /No other tool is available/);
    const waiting = f.host.db.prepare("select count(*) as n from ws_hops").get() as { n: number };
    assert.equal(waiting.n, 0, "no hop row of any state exists");
    assert.deepEqual(f.work(), before);
    assert.equal(await f.claim(), null);
  } finally { f.close(); }
});

it("a job queued for a restricted tool before this fix cannot start, whatever the worker offers", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    assert.equal((await send(f, c.id, "Hand this to Claude Code: FIXTURE explain what lowStock does.")).status, 201);
    // As if an earlier version had queued it for each restricted tool in turn.
    for (const tool of ["codex", "gemini", "grok"]) {
      const t = f.host.db.prepare("select id, route from agent_tasks").get() as { id: string; route: string };
      f.host.db.prepare("update agent_tasks set route = ?, state = 'queued' where id = ?").run(JSON.stringify({ ...JSON.parse(t.route), providerId: `worker-${tool}` }), t.id);
      assert.equal(await f.claim([tool]), null, `${tool} was not handed out`);
      assert.notEqual((f.host.db.prepare("select state from agent_tasks").get() as { state: string }).state, "running");
    }
  } finally { f.close(); }
});

it("the worker's own admission refuses a restricted tool whatever the resources, and never as a try-again-later", () => {
  const r = { ramFreeBytes: 30 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 1, mode: "Dev" as const, at: T0 };
  for (const executor of ["codex", "gemini", "grok"] as const) {
    const v = admit({ executor, model: null, ownerInitiated: true, resources: r, running: [], now: T0 });
    assert.equal(v.ok, false);
    assert.equal(v.ok === false && v.defer, false);
    assert.equal(isRestricted(executor), true);
  }
  assert.equal(admit({ executor: "claude_code", model: null, ownerInitiated: true, resources: r, running: [], now: T0 }).ok, true);
});

it("a message naming Claude through Ozo gives a draft or a question only: no execution row, no approval, no job", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    for (const text of ["Tell Claude to email every client about the price change", "Get Claude to change the DNS records", "ask Codex to review src/stock.js", "forward that to Claude"]) {
      const out = await f.json(await f.call("workspace/relay/draft", "POST", { chatId: c.id, text }));
      assert.ok(out.kind === "work_draft" || out.kind === "clarification", `${text}: ${out.kind}`);
      assert.equal(out.issued, undefined);
    }
    const read = await f.json(await f.call("workspace/relay/draft", "POST", { chatId: c.id, text: "Tell Claude to read the notes in Tolra" }));
    assert.ok(read.kind === "work_draft" ? read.executor === "claude" : read.kind === "clarification");
    assert.deepEqual(f.work(), { executions: 0, tasks: 0 });
    // The pure rule: only the manual prompt-preparation path may stay deterministic.
    assert.equal(ruleRoute("Tell Claude to fix the nav in Tolra", false)?.kind, "propose");
    assert.equal(ruleRoute("forward that to Claude", true, "Tolra")?.kind, "propose");
    const manual = ruleRoute("Get Muse to write a prompt for a reel for Tolra", false);
    assert.ok(manual?.kind === "propose" && manual.action.type === "manual");
  } finally { f.close(); }
});

it("an approved, permitted Claude request gives exactly one execution and one job", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    const res = await send(f, c.id, "Hand this to Claude Code: FIXTURE explain what lowStock does.");
    assert.equal(res.status, 201, await res.clone().text());
    assert.deepEqual(f.work(), { executions: 1, tasks: 1 });
    const job = await f.claim();
    assert.equal(job.executor, "claude_code");
    assert.deepEqual(f.work(), { executions: 1, tasks: 1 });
  } finally { f.close(); }
});

// A proposal stored before the clearance filter was introduced must still be safe.
for (const to of ["codex", "gemini", "grok"]) {
  it("a waiting proposal for " + to + " cannot be approved by text, changed to a restricted tool or started", async () => {
    const f = await setup();
    try {
      const c = await claudeAnswered(f);
      const hopId = "00000000-0000-4000-8000-000000000000";
      const digest = "0123456789abcdef";
      const inserted = f.host.db.prepare(
        "insert into ws_hops (id, owner, chat_id, source_execution, origin, hop_no, to_tool, brief, digest, state, created_at) " +
        "select ?, owner, chat_id, id, id, 1, ?, 'FIXTURE review the previous reply', ?, 'proposed', ? from ws_executions where chat_id = ?"
      ).run(hopId, to, digest, T0, c.id);
      assert.equal(inserted.changes, 1);
      const before = f.work();
      const out = await f.json(await f.call("workspace/relay/hop-yes", "POST", { chatId: c.id, text: "yes", proposalId: hopId, digest }));
      assert.equal(out.approved, false);
      assert.equal((await f.call("workspace/relay/hop-change", "POST", { hopId, to })).status, 409);
      assert.equal((await f.call("workspace/relay/hop-approve", "POST", { hopId, digest })).status, 409);
      assert.deepEqual(f.work(), before);
      assert.equal(f.host.db.prepare("select state from ws_hops where id = ?").get(hopId)!.state, "proposed");
      assert.equal(await f.claim(), null);
    } finally { f.close(); }
  });
}
it("with the assistant module switched off the relay is closed and nothing is created; with it on, the restriction still holds", async () => {
  const off = await setup(false);
  try {
    for (const path of ["send", "forward-last", "route", "hop-yes"]) {
      const res = await off.call(`workspace/relay/${path}`, "POST", { chatId: "x", text: "hand this to Claude Code: FIXTURE hello", ...bare });
      assert.ok(res.status === 404 || res.status === 403, `${path}: ${res.status}`);
    }
    assert.deepEqual(off.work(), { executions: 0, tasks: 0 });
  } finally { off.close(); }
  const on = await setup();
  try {
    const chat = await on.chat();
    assert.ok((await send(on, chat.id, "hand this to Grok: FIXTURE hello")).status >= 400);
    assert.deepEqual(on.work(), { executions: 0, tasks: 0 });
  } finally { on.close(); }
});
