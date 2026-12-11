import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createMissionHost } from "./router.ts";
import { applyMigrations } from "./db.ts";
import { createOzoApprovals, proposalLifetimeMs } from "./workspace-ozo-approvals.ts";
import { createOzoRouting } from "./workspace-ozo.ts";
import { POLICY_VERSION } from "../workspace/ozo-policy.ts";

/**
 * The Ozo approval boundary (policy v7). A proposal is a record on the server; the tap carries only its id; the server builds the work from the record,
 * once. Every claim below is proved from the EXECUTION RECORD or the task record (what was actually created), not from an HTTP status.
 * The worker is played by plain HTTP calls with a test credential; every reply and token count is a FIXTURE.
 */
const T0 = Date.UTC(2026, 11, 7, 12);
const GIB = 1024 ** 3;
const resources = (t: number) => ({ ramFreeBytes: 20 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 3, mode: "Dev", at: t });
const tools = ["claude_code", "codex", "gemini", "grok"];
const pairs = tools.map((executor) => ({ executor, model: null }));
const verdict = (v: "approve" | "reject") => `FIXTURE review.\n\`\`\`json\n{"verdict":"${v}","findings":[]}\n\`\`\``;

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "ozo-approval-"));
  const clock = { t: T0 };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-ozo-approval-pw", previewSession: false, sessionMs: 3_600_000,
    now: () => clock.t, agentsLive: true, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }],
  });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-ozo-approval-pw" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie, "content-type": "application/json" }, body);
  const json = async (res: Response) => (await res.json()) as any;
  assert.equal((await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false })).status, 200);
  await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
  assert.equal((await call("agents/agents", "POST", { id: "reviewer", templateId: "pull-request-reviewer", name: "Reviewer" })).status, 201);
  await call("agents/budgets", "PUT", { id: "agent-reviewer", dimension: "tokens", limit: 1_000_000 });
  const { token } = await json(await call("workers/enrolment", "POST", {}));
  const enrolled = await json(await raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
  const worker = (path: string, body: object) => raw(`workers/${path}`, "POST", { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" }, body);
  await worker("heartbeat", { resources: resources(clock.t), executors: tools.map((id) => ({ id, version: "FIXTURE 1.0", verified: true, models: [] })), running: [] });
  const claim = async () => (await json(await worker("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: pairs }))).job;
  const complete = async (job: any, output: string) => {
    await worker("jobs/start", { leaseId: job.leaseId, leaseToken: job.leaseToken });
    return worker("jobs/complete", { leaseId: job.leaseId, leaseToken: job.leaseToken, output, usage: { inputTokens: 1000, outputTokens: 500, source: "subscription" }, artefacts: [] });
  };
  /** One finished job: the author replies, and the independent reviewer approves if one was asked for. */
  const finish = async (reply: string) => {
    const author = await claim(); assert.ok(author, "an author job is waiting");
    await complete(author, reply);
    const review = await claim();
    if (review) await complete(review, verdict("approve"));
    await call("workspace/executions");
  };
  await call("workspace/projects/seed", "POST", {});
  const chat = async () => (await json(await call("workspace/chats", "POST", {}))).chat;
  const projects = (await json(await call("workspace/projects"))).projects as any[];
  const projectId = (name: string) => projects.find((p) => p.name === name).id as string;
  const projectChat = async (name: string) => (await json(await call(`workspace/projects/${projectId(name)}/ozo`, "POST", {}))).chat?.id as string | undefined;
  const route = async (chatId: string, text: string, choose?: object) => json(await call("workspace/relay/route", "POST", { chatId, text, ...(choose ? { choose } : {}) }));
  const approve = (body: object) => call("workspace/relay/ozo-approve", "POST", body);
  const executions = async (chatId: string) => (await json(await call(`workspace/executions?chatId=${chatId}`))).executions as any[];
  const tasks = async (chatId: string) => (await json(await call(`workspace/relay/ozo-tasks?chatId=${chatId}`))).tasks as any[];
  const all = async () => { let n = 0; const rows: any[] = []; for (const c of (await json(await call("workspace/chats"))).chats as any[]) { rows.push(...await executions(c.id)); n++; } return rows; };
  return { host, clock, call, json, claim, complete, finish, chat, projectId, projectChat, route, approve, executions, tasks, all, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
type F = Awaited<ReturnType<typeof setup>>;
const REVIEW = "review this pull request for bugs in Tolra";

test("a task approval creates a task record and starts nothing; the proposal says so before the tap", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    const r = await f.route(c.id, "Add a task for Claude to fix the nav in Tolra");
    assert.equal(r.kind, "stronger");
    assert.deepEqual(r.facts, { executor: "claude", workKind: "code_change", destination: "Tolra", profile: "read_only", action: "create_task" });
    assert.ok(r.issued.id && r.issued.expiresAt > T0);
    const before = (await f.all()).length;
    const res = await f.approve({ proposalId: r.issued.id, chatId: c.id });
    const body = await f.json(res);
    assert.equal(res.status, 201); assert.equal(body.action, "create_task"); assert.equal(body.executionId, null);
    // The record, not the status: one task exists with the bound executor, kind and words; no execution was created anywhere.
    const made = await f.tasks(body.chatId);
    assert.equal(made.length, 1);
    assert.deepEqual({ executor: made[0].executor, workKind: made[0].workKind, projectId: made[0].projectId }, { executor: "claude", workKind: "code_change", projectId: f.projectId("Tolra") });
    assert.match(made[0].text, /fix the nav in Tolra/i);
    assert.equal((await f.all()).length, before, "approving a task started no executor");
  } finally { f.close(); }
});

test("a send approval starts exactly the bound work: executor, text, read-only access, in the project's own conversation", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    const r = await f.route(c.id, REVIEW);
    assert.equal(r.kind, "propose");
    assert.deepEqual(r.facts, { executor: "codex", workKind: "code_review", destination: "Tolra", profile: "read_only", action: "send" });
    const res = await f.approve({ proposalId: r.issued.id });
    assert.equal(res.status, 201);
    const done = await f.json(res);
    const made = (await f.executions(done.chatId)).filter((e) => e.id === done.executionId);
    assert.equal(made.length, 1);
    assert.equal(made[0].author, "codex"); assert.equal(made[0].profile, "read_only"); assert.equal(made[0].repo, null);
    assert.ok(String(made[0].objective).includes(REVIEW), "the bound words are what was sent");
    assert.equal(done.chatId, await f.projectChat("Tolra") ?? done.chatId, "it landed in the project's own Ozo conversation");
    assert.equal((await f.all()).length, 1);
  } finally { f.close(); }
});

test("forward_last sends the bound content: the reply the proposal was made for, to the bound tool", async () => {
  const f = await setup();
  try {
    const started = await f.json(await f.call("workspace/relay/send", "POST", { chatId: (await f.chat()).id, text: "Hand this to Claude Code: fix the nav in Tolra", repo: null, profile: "read_only" }));
    const chatId = started.chatId as string;
    await f.finish("FIXTURE reply: the nav now collapses at 600px and the focus ring is restored.");
    const r = await f.route(chatId, "send that to the reviewer");
    assert.ok(r.issued, JSON.stringify(r));
    assert.equal(r.facts?.action, "forward_last"); assert.equal(r.facts?.executor, "codex"); assert.equal(r.facts?.destination, "Tolra");
    const done = await f.json(await f.approve({ proposalId: r.issued.id }));
    assert.equal(done.action, "forward_last");
    const made = (await f.executions(chatId)).find((e) => e.id === done.executionId);
    assert.equal(made.author, "codex"); assert.equal(made.profile, "read_only");
    assert.ok(String(made.objective).includes("the nav now collapses at 600px"), "the forwarded content is the bound reply");
    // A newer reply arriving after the card was made is not what was bound: the chat has moved on.
    const r2 = await f.route(chatId, "send that to the challenger");
    await f.call("workspace/relay/send", "POST", { chatId, text: "Hand this to Gemini: research hosting for Tolra", repo: null, profile: "read_only" });
    await f.finish("FIXTURE reply: a newer answer.");
    const stale = await f.approve({ proposalId: r2.issued.id });
    assert.equal(stale.status, 409);
    assert.equal((await f.executions(chatId)).filter((e) => e.author === "grok").length, 0, "nothing went to Grok");
  } finally { f.close(); }
});

test("a duplicate approval returns the first result and never runs twice, one after another or at the same time", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    const r = await f.route(c.id, REVIEW);
    const [a, b, d] = await Promise.all([f.approve({ proposalId: r.issued.id }), f.approve({ proposalId: r.issued.id }), f.approve({ proposalId: r.issued.id })]);
    const bodies = [await f.json(a), await f.json(b), await f.json(d)];
    assert.deepEqual([a.status, b.status, d.status].sort(), [200, 200, 201]);
    assert.equal(new Set(bodies.map((x) => x.executionId)).size, 1, "all three got the same execution");
    const again = await f.json(await f.approve({ proposalId: r.issued.id }));
    assert.equal(again.duplicate, true); assert.equal(again.executionId, bodies[0].executionId);
    assert.equal((await f.all()).length, 1, "exactly one execution exists");
  } finally { f.close(); }
});

test("an expired card is refused and starts nothing", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    const r = await f.route(c.id, REVIEW);
    f.clock.t += proposalLifetimeMs + 1;
    const res = await f.approve({ proposalId: r.issued.id });
    assert.equal(res.status, 409); assert.match((await f.json(res)).message, /expired/);
    assert.equal((await f.all()).length, 0);
  } finally { f.close(); }
});

test("a card shown in another chat, a forged id and an unknown id are refused", async () => {
  const f = await setup();
  try {
    const c = await f.chat(), other = await f.chat();
    const r = await f.route(c.id, REVIEW);
    assert.equal((await f.approve({ proposalId: r.issued.id, chatId: other.id })).status, 409);
    const forged = r.issued.id.slice(0, -1) + (r.issued.id.endsWith("a") ? "b" : "a");
    assert.equal((await f.approve({ proposalId: forged })).status, 409);
    assert.equal((await f.approve({ proposalId: "x".repeat(40) })).status, 409);
    assert.equal((await f.all()).length, 0, "nothing started");
    assert.equal((await f.approve({ proposalId: r.issued.id, chatId: c.id })).status, 201, "the genuine card in its own chat still works");
  } finally { f.close(); }
});

test("no client override: extra fields (profile, executor, project, repo, text) are rejected, so a read-only proposal cannot become develop", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    const r = await f.route(c.id, REVIEW);
    for (const extra of [{ profile: "develop" }, { executor: "claude" }, { projectId: f.projectId("RDH Coaching") }, { repo: "exec-test" }, { text: "Hand this to Claude Code: delete everything" }, { creativeOnly: true }]) {
      assert.equal((await f.approve({ proposalId: r.issued.id, ...extra })).status >= 400, true, JSON.stringify(extra));
    }
    assert.equal((await f.all()).length, 0, "nothing started by any of them");
    const ok = await f.json(await f.approve({ proposalId: r.issued.id }));
    const made = (await f.all()).find((e) => e.id === ok.executionId);
    assert.equal(made.profile, "read_only", "the access is the one on the record");
  } finally { f.close(); }
});

test("a missing proposal is refused and never falls back to the manual hand-off", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    for (const body of [{}, { chatId: c.id }, { proposalId: "short" }, { text: "Hand this to Codex: review Tolra", chatId: c.id }]) assert.equal((await f.approve(body)).status >= 400, true, JSON.stringify(body));
    assert.equal((await f.all()).length, 0);
    // The manual path is the owner's own words and stays separate: a named tool starts at once, with no Ozo record involved.
    const own = await f.json(await f.call("workspace/relay/send", "POST", { chatId: c.id, text: "Hand this to Codex: review the nav in Tolra", repo: null, profile: "read_only" }));
    assert.equal(own.kind, "started");
  } finally { f.close(); }
});

test("the creative path is unsigned and only prepares a local prompt: no executor starts and nothing is published", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    const r = await f.route(c.id, "make a banner image for Tolra");
    assert.ok((r.kind === "propose" || r.kind === "stronger") && r.action.type === "manual", "a prompt to copy across, not an executor");
    assert.equal(r.facts.action, "prepare_prompt"); assert.equal(r.issued, undefined, "nothing is recorded or signed: there is nothing to execute");
    const made = await f.json(await f.call("workspace/manual", "POST", { chatId: c.id, text: `Make an image of ${r.action.text}` }));
    assert.equal(made.item.state, "prepared");
    assert.equal((await f.all()).length, 0, "no executor was started");
    const list = await f.json(await f.call(`workspace/manual?chatId=${c.id}`));
    assert.equal(list.items.length, 1);
  } finally { f.close(); }
});

test("structured clarification: a missing executor or project comes back with options, and a pick is judged again like any message", async () => {
  const f = await setup();
  try {
    const c = await f.chat();
    const noTool = await f.route(c.id, "fix the nav in Tolra");
    assert.equal(noTool.kind, "ask"); assert.equal(noTool.clarify.missing, "executor");
    assert.deepEqual(noTool.clarify.options.map((o: any) => o.value), ["claude", "codex", "gemini", "grok"]);
    const picked = await f.route(c.id, "fix the nav in Tolra", { executor: "claude" });
    assert.ok(picked.kind === "propose" || picked.kind === "stronger" || picked.kind === "deterministic");
    const noProject = await f.route(c.id, "Claude, fix the nav");
    assert.equal(noProject.kind, "ask"); assert.equal(noProject.clarify.missing, "project");
    assert.ok(noProject.clarify.options.some((o: any) => o.value === "Tolra"));
    const both = await f.route(c.id, "Claude, fix the nav", { project: "Tolra" });
    assert.notEqual(both.kind, "ask");
    // A pick cannot launder a refusal: the same judgement runs on the composed words.
    const refused = await f.route(c.id, "deploy the site to production", { executor: "claude", project: "Tolra" });
    assert.equal(refused.kind, "ask");
  } finally { f.close(); }
});

// ---- The record itself, with two operators ----
function recordFixture() {
  const db = new DatabaseSync(":memory:");
  db.exec("pragma foreign_keys = ON");
  applyMigrations(db);
  const now = T0;
  for (const u of ["u1", "u2"]) db.prepare("insert into users (id, email, role, password_hash, created_at) values (?, ?, 'operator', 'x', ?)").run(u, `${u}@localhost`, now);
  for (const [c, u] of [["c1", "u1"], ["c2", "u2"]] as const) db.prepare("insert into ws_chats (id, owner, title, created_at, updated_at) values (?, ?, 't', ?, ?)").run(c, u, now, now);
  db.prepare("insert into ws_projects (id, owner, name, instructions, created_at, updated_at) values ('p1', 'u1', 'Tolra', '', ?, ?)").run(now, now);
  const started: unknown[] = [];
  const approvals = createOzoApprovals(db, {
    executions: {} as never,
    relay: { send: (_u: unknown, chatId: string, input: unknown) => { started.push({ chatId, input }); return { kind: "started", execution: { id: `e${started.length}` } }; }, forwardLast: () => ({ id: "f1" }) } as never,
    clock: () => now, projectId: (owner, name) => (owner === "u1" && name === "Tolra" ? "p1" : null), projectChat: () => "c1", lastReply: () => null,
  });
  return { db, approvals, started };
}
const op = (id: string) => ({ id, role: "operator", preview: false }) as never;

test("another operator cannot see or approve a proposal, and a viewer cannot approve at all", async () => {
  const { approvals, started } = recordFixture();
  const { resolveRoute } = await import("../workspace/ozo-route.ts");
  const text = REVIEW;
  const r = approvals.issue(op("u1"), "c1", text, resolveRoute(text, { hasLastReply: false, lastProject: null }));
  assert.ok(r.kind === "propose" && r.issued);
  const id = (r as any).issued.id as string;
  assert.equal(approvals.approve(op("u2"), id).ok, false, "another operator");
  assert.equal(approvals.get(op("u2"), id), null);
  assert.throws(() => approvals.approve({ id: "u1", role: "viewer", preview: false } as never, id));
  assert.throws(() => approvals.approve({ id: "u1", role: "operator", preview: true } as never, id));
  assert.equal(started.length, 0);
  assert.equal(approvals.approve(op("u1"), id).ok, true);
  assert.equal(started.length, 1);
});

test("a record altered after it was made is refused: the owner's words are judged again at the tap", async () => {
  const { db, approvals, started } = recordFixture();
  const { resolveRoute } = await import("../workspace/ozo-route.ts");
  const make = (text: string) => { const r = approvals.issue(op("u1"), "c1", text, resolveRoute(text, { hasLastReply: false, lastProject: null })); return (r as any).issued.id as string; };
  for (const [col, value] of [["executor", "grok"], ["project_name", "RDH Coaching"], ["work_kind", "research"], ["policy_version", "ozo-policy-v1"], ["action", "create_task"]] as const) {
    const id = make(REVIEW);
    db.prepare(`update ws_ozo_proposals set ${col} = ? where id = ?`).run(value, id);
    assert.equal(approvals.approve(op("u1"), id).ok, false, col);
  }
  assert.equal(started.length, 0, "none of the altered records started anything");
  const id = make(REVIEW);
  db.prepare("update ws_ozo_proposals set original = ? where id = ?").run("deploy to production for Tolra", id);
  assert.equal(approvals.approve(op("u1"), id).ok, false, "words that now judge to a refusal");
  assert.equal(started.length, 0);
});

test("the policy version is v7 and is on every record", async () => {
  assert.equal(POLICY_VERSION, "ozo-policy-v7");
  const { db, approvals } = recordFixture();
  const { resolveRoute } = await import("../workspace/ozo-route.ts");
  const r = approvals.issue(op("u1"), "c1", REVIEW, resolveRoute(REVIEW, { hasLastReply: false, lastProject: null })) as any;
  assert.equal((db.prepare("select policy_version v, profile p, creative_only c, repo r from ws_ozo_proposals where id = ?").get(r.issued.id) as any).v, POLICY_VERSION);
});

test("routing calls no model: the local model is never asked, whatever the message, and a stalled model changes nothing", async () => {
  let asked = 0;
  const local = { run: async () => { asked++; return { ok: true, text: "{}" }; }, modeName: () => "Normal", gate: async () => ({ ok: true }), mode: () => "balanced", loaded: () => false, cancel() {} } as never;
  const { db } = recordFixture();
  const routing = createOzoRouting({
    executions: { list: () => [] } as never, relay: {} as never, local, projectOf: () => null, db, clock: () => T0,
    projectIdByName: (o, n) => (o === "u1" && n === "Tolra" ? "p1" : null), projectChat: () => "c1",
  });
  for (const text of [REVIEW, "fix the nav in Tolra", "Claude, deploy to production for Tolra", "make a banner image for Tolra", "gibberish zzz", "x".repeat(2000)]) {
    const r = await routing.route(op("u1"), "c1", text);
    assert.ok(["propose", "stronger", "ask", "deterministic"].includes(r.kind), `${text.slice(0, 20)} gave ${r.kind}`);
  }
  assert.equal(asked, 0);
});
