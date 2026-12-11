import { liftedForTests } from "./test-clearance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import { resumeFrom } from "./workspace-executions.ts";
import { resumeNote } from "../workspace/projects.ts";
import { validSessionId } from "../workers/protocol.ts";

/**
 * Continuing a tool\'s real session on a follow-up in an Ozo project, through the real host.
 * The desktop worker is played by plain HTTP calls with a test credential; no CLI or model runs, and every output and
 * token count below is a FIXTURE.
 */
const T0 = Date.UTC(2026, 11, 7, 12);
const GIB = 1024 ** 3;
const resources = (t: number) => ({ ramFreeBytes: 20 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 3, mode: "Dev", at: t });
const tools = ["claude_code", "codex", "gemini", "grok"];
const pairs = tools.map((executor) => ({ executor, model: null }));
const verdict = (v: "approve" | "reject") => `FIXTURE review.\n\`\`\`json\n{"verdict":"${v}","findings":[]}\n\`\`\``;

async function setup(limit: number, caps: string[] = ["start_check", "resume_sessions"]) {
  const dataDir = mkdtempSync(join(tmpdir(), "ozo-resume-"));
  const clock = { t: T0 };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-ozo-resume-test-pw", previewSession: false, sessionMs: 30 * 24 * 3_600_000,
    now: () => clock.t, agentsLive: true, companionClearance: liftedForTests, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }],
  });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-ozo-resume-test-pw" })).headers.get("set-cookie")!.split(";")[0]!;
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
  const claim = async () => (await json(await worker("claim", { capabilities: caps, resources: resources(clock.t), admissible: pairs }))).job;
  // A current worker passes the start check before it reports a result.
  const complete = async (job: any, output: string) => {
    await worker("jobs/start", { leaseId: job.leaseId, leaseToken: job.leaseToken });
    return worker("jobs/complete", { leaseId: job.leaseId, leaseToken: job.leaseToken, output, usage: { inputTokens: 1000, outputTokens: 500, source: "subscription" }, artefacts: [] });
  };
  const chat = async () => (await json(await call("workspace/chats", "POST", {}))).chat;
  const tasks = async () => (await json(await call("agents/state"))).tasks as any[];
  const plans = async (chatId: string) => (await json(await call(`workspace/plans?chatId=${chatId}`))).plans as any[];
  const messages = async (chatId: string) => (await json(await call(`workspace/chats/${chatId}`))).messages as any[];
  const others: ReturnType<typeof createMissionHost>[] = [];
  /** A second host on the same database, as a restarted or second service process would be. Same session cookie. */
  const second = (execRepos = [{ id: "exec-test", project: "exec-test" }]) => {
    const other = createMissionHost({
      dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-ozo-resume-test-pw", previewSession: false, sessionMs: 30 * 24 * 3_600_000,
      now: () => clock.t, agentsLive: true, companionClearance: liftedForTests, agentsWorkerLive: true, execAgent: "reviewer", execRepos,
    });
    others.push(other);
    return { host: other, call: (path: string, method = "GET", body?: object) => other.handle(new Request("http://localhost/api/v1/" + path, { method, headers: { "x-mc-request": "1", cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined })) };
  };
  return { host, clock, cookie, call, json, beat, claim, complete, chat, tasks, plans, messages, worker, second, close: () => { for (const o of others) o.close(); host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}


const bare = { repo: null, profile: "read_only" };
type Fixture = Awaited<ReturnType<typeof setup>>;
const project = async (f: Fixture, name: string) => (await f.json(await f.call("workspace/projects", "POST", { name, instructions: "" }))).project;
const ozo = async (f: Fixture, projectId: string) => (await f.json(await f.call(`workspace/projects/${projectId}/ozo`, "POST", {}))).chat;
const relay = (f: Fixture, chatId: string, text: string, extra: object = {}) => f.call("workspace/relay/send", "POST", { chatId, text, ...bare, ...extra });
const followUp = (f: Fixture, executionId: string, message: string, preview = false) => f.call("workspace/relay/follow-up", "POST", { executionId, message, preview });
const notes = async (f: Fixture, chatId: string) => (await f.json(await f.call(`workspace/relay/handoffs?chatId=${chatId}`))).handoffs as any[];
const SESSION = "5f0a7c1e-3b2d-4c6a-9e8f-1a2b3c4d5e6f";
const SESSION_2 = "6a1b8d2f-4c3e-4d7b-8f90-2b3c4d5e6f70";
const LABEL: Record<string, string> = { claude_code: "Claude Code", codex: "Codex", gemini: "Gemini", grok: "Grok" };
/** One reviewer-less job played to its end. `lines` are what the worker logged first; `reviewed` plays the reviewer too. Returns the author's job. */
const play = async (f: Fixture, text: string, lines: string[] = [], reviewed = false) => {
  const job = await f.claim();
  assert.ok(job, "a job is waiting");
  if (lines.length) await f.worker("jobs/log", { leaseId: job.leaseId, leaseToken: job.leaseToken, seq: 0, lines });
  await f.complete(job, text);
  if (reviewed) {
    const review = await f.claim();
    assert.ok(review, "the independent check is waiting");
    assert.equal(review.resumeSessionId, undefined, "a reviewer never continues the author's session");
    assert.equal(review.sessionKey, undefined, "a reviewer has no stable folder");
    await f.complete(review, verdict("approve"));
  }
  await f.call("workspace/executions");
  return job;
};
const started = (tool: string, id: string) => `${LABEL[tool]} session ${id} started`;
const asked = async (f: Fixture, chatId: string, text: string, tool = "claude") => (await f.json(await relay(f, chatId, `ask ${tool} FIXTURE: ${text}`))).execution;

it("a follow-up asks the tool to continue its real session only when the host's own lookup allows it, and the chat says what the worker reported", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const tolra = await project(f, "Tolra");
    const chat = await ozo(f, tolra.id);
    const first = await asked(f, chat.id, "explain what lowStock does in src/stock.js.");
    const one = await play(f, "FIXTURE Claude: lowStock returns items under five.", [started("claude_code", SESSION)]);
    assert.equal(one.sessionKey, tolra.id, "the first message already runs in the project's stable folder, so its session can be found later");
    assert.equal(one.resumeSessionId, undefined, "nothing to continue the first time");
    assert.match((await notes(f, chat.id))[0].sessionNote, /^New session/);

    // The follow-up: the host looked the session up and attached it. The chat has not claimed anything yet.
    const preview = await f.json(await followUp(f, first.id, "and what about zero stock?", true));
    assert.match(preview.sessionNote, /^Asked Claude Code to continue its session from /);
    assert.doesNotMatch(preview.sessionNote, /^Continued/);
    const two = (await f.json(await followUp(f, first.id, "and what about zero stock?"))).execution;
    const job2 = await f.claim();
    assert.equal(job2.resumeSessionId, SESSION);
    assert.equal(job2.sessionKey, tolra.id);
    assert.equal(job2.profile, "read_only");
    assert.match(job2.prompt, /EARLIER CONVERSATION with Claude Code/, "the summary goes too, in case the session cannot be continued");
    assert.match((await notes(f, chat.id))[0].sessionNote, /^Asked Claude Code to continue/, "while it runs, still only a request");
    // The worker says it continued: only now does the chat say so.
    await f.worker("jobs/log", { leaseId: job2.leaseId, leaseToken: job2.leaseToken, seq: 0, lines: [`Resume: continued Claude Code session ${SESSION}`, started("claude_code", SESSION)] });
    await f.complete(job2, "FIXTURE Claude: zero stock is also low.");
    await f.call("workspace/executions");
    const done = (await notes(f, chat.id)).find((h) => h.executionId === two.id);
    assert.match(done.sessionNote, /^Continued Claude Code's session from \d/);
    assert.equal(done.resumed, true);
    assert.doesNotMatch(done.sessionNote, /New session/);

    // The worker could not continue it: the job still ran, and the chat says a new session with a summary, and why.
    const three = (await f.json(await followUp(f, two.id, "one more thing?"))).execution;
    const job3 = await f.claim();
    assert.equal(job3.resumeSessionId, SESSION, "the latest reported session is asked for");
    await f.worker("jobs/log", { leaseId: job3.leaseId, leaseToken: job3.leaseToken, seq: 0, lines: ["Resume: not continued (rejected). Starting a new session with the summary instead.", started("claude_code", SESSION_2)] });
    await f.complete(job3, "FIXTURE Claude: here is the third answer.");
    await f.call("workspace/executions");
    const fell = (await notes(f, chat.id)).find((h) => h.executionId === three.id);
    assert.match(fell.sessionNote, /^New session, with a summary \(the tool no longer had that session\)\./);
    assert.equal(fell.resumed, false);

    // A worker that said nothing about it is never described as having continued.
    const four = (await f.json(await followUp(f, three.id, "and a fourth?"))).execution;
    const job4 = await f.claim();
    assert.equal(job4.resumeSessionId, SESSION_2);
    await f.complete(job4, "FIXTURE Claude: fourth.");
    await f.call("workspace/executions");
    const silent = (await notes(f, chat.id)).find((h) => h.executionId === four.id);
    assert.match(silent.sessionNote, /^New session, with a summary \(the worker did not report a continued session\)/);
    assert.equal(silent.resumed, false);
  } finally { f.close(); }
});

it("the client can never supply a session id: requests with one are refused, and the stored task has only what the host looked up", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const chat = await ozo(f, (await project(f, "Tolra")).id);
    const first = await asked(f, chat.id, "explain what lowStock does in src/stock.js.");
    await play(f, "FIXTURE Claude: reply.", [started("claude_code", SESSION)]);
    const evil = "../../..\\secret; rm -rf x";
    // Every route that starts work is strict about its fields.
    assert.equal((await f.call("workspace/relay/follow-up", "POST", { executionId: first.id, message: "again please", resumeSessionId: SESSION })).status, 400);
    assert.equal((await f.call("workspace/relay/send", "POST", { chatId: chat.id, text: "ask Claude FIXTURE: something to check", ...bare, resumeSessionId: SESSION })).status, 400);
    assert.equal((await f.call("workspace/executions", "POST", { chatId: chat.id, objective: "FIXTURE ten or more characters", session: { key: "abcdefgh", resumeId: SESSION } })).status, 400);
    // The Agents page cannot create a task that names a session or a folder either.
    for (const params of [{ project: "general", resumeSessionId: SESSION }, { project: "general", sessionKey: "abcdefgh-1234" }, { project: "general", resumeSessionId: evil }]) {
      const res = await f.call("agents/tasks", "POST", { agentId: "reviewer", title: "FIXTURE", input: "FIXTURE", budgetId: "agent-reviewer", budget: { tokens: 1000 }, route: { providerId: "worker-claude_code", modelId: "default" }, params, review: "owner" });
      assert.equal(res.status, 400, JSON.stringify(params));
      assert.equal((await f.json(res)).error, "invalid_params", JSON.stringify(params));
    }
    // What the host attached comes only from its own table: the follow-up carries the reported id and nothing else.
    await followUp(f, first.id, "again please");
    assert.equal((await f.claim()).resumeSessionId, SESSION);
  } finally { f.close(); }
});

it("the lookup refuses a session older than seven days, and a worker that cannot continue sessions is given no session fields", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const chat = await ozo(f, (await project(f, "Tolra")).id);
    const first = await asked(f, chat.id, "explain what lowStock does in src/stock.js.");
    await play(f, "FIXTURE Claude: reply.", [started("claude_code", SESSION)]);

    // Seven days and a bit later: too old. Just under seven days: still fine.
    f.clock.t += 6.9 * 24 * 3_600_000;
    await f.beat();
    assert.match((await f.json(await followUp(f, first.id, "still fresh?", true))).sessionNote, /^Asked Claude Code to continue/);
    f.clock.t += 0.3 * 24 * 3_600_000;
    await f.beat();
    const old = await f.json(await followUp(f, first.id, "is it too old?", true));
    assert.match(old.sessionNote, /^New session, with a summary \(the earlier session is more than 7 days old\)/);
    await followUp(f, first.id, "is it too old?");
    const tooOld = await f.claim();
    assert.equal(tooOld.resumeSessionId, undefined);
    assert.equal(tooOld.sessionKey, chat.projectId, "it still runs in the stable folder, so the next session can be found");
    await f.complete(tooOld, "FIXTURE Claude: new session.");
    await f.call("workspace/executions");

    // A worker that does not say it can continue sessions is given no session fields at all.
    const lateChat = await ozo(f, (await project(f, "Marpet")).id);
    const late = await asked(f, lateChat.id, "explain the zebrafish cache in src/stock.js.");
    await play(f, "FIXTURE Claude: reply.", [started("claude_code", SESSION_2)]);
    await followUp(f, late.id, "and the eviction rule?");
    const plain = await (async () => (await f.json(await f.worker("claim", { capabilities: ["start_check"], resources: resources(f.clock.t), admissible: pairs }))).job)();
    assert.equal(plain.resumeSessionId, undefined);
    assert.equal(plain.sessionKey, undefined);
    await f.complete(plain, "FIXTURE Claude: eviction is least recently used.");
  } finally { f.close(); }
});

it("narrower or equal access may continue a session, and wider access may not", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const chat = await ozo(f, (await project(f, "Tolra")).id);
    // A research job, then a read-only one that came later. The latest session is the read-only one.
    await asked(f, chat.id, "explain what lowStock does in src/stock.js.");
    await play(f, "FIXTURE Claude: first.", [started("claude_code", SESSION)]);
    const sent = (await f.json(await relay(f, chat.id, "ask Claude FIXTURE: research current stock ageing guidance.", { profile: "research" }))).execution;
    const researchJob = await play(f, "FIXTURE Claude: research reply.", [started("claude_code", SESSION_2)], true);
    assert.equal(researchJob.profile, "research");
    assert.equal(researchJob.sessionKey, chat.projectId);
    // Same access as the session it asks for: continued. Research then read-only is narrower: continued.
    assert.match((await f.json(await followUp(f, sent.id, "any more on that?", true))).sessionNote, /^Asked Claude Code to continue/);
    // Now a read-only reply is the latest session, and a follow-up to the research reply would ask for wider access than that session had.
    await relay(f, chat.id, "ask Claude FIXTURE: a plain read-only question about stock.");
    await play(f, "FIXTURE Claude: read-only reply.", [started("claude_code", SESSION)]);
    const wider = await f.json(await followUp(f, sent.id, "any more on that?", true));
    assert.match(wider.sessionNote, /^New session, with a summary \(this message asks for wider access than that session had\)/);
    await followUp(f, sent.id, "any more on that?");
    const job = await f.claim();
    assert.equal(job.resumeSessionId, undefined);
    assert.equal(job.profile, "research", "the access itself is exactly what it was");
    await f.complete(job, "FIXTURE Claude: more.");
    await f.call("workspace/executions");
    await f.claim();
  } finally { f.close(); }
});

it("work on a repository is never given a stable folder or a session, and a forward to another tool starts its own session", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const chat = await ozo(f, (await project(f, "Tolra")).id);
    const repoJob = await (async () => {
      const sent = (await f.json(await relay(f, chat.id, "ask Claude FIXTURE: look at stock.js in the repository.", { repo: "exec-test" }))).execution;
      const job = await play(f, "FIXTURE Claude: repo reply.", [started("claude_code", SESSION)], true);
      return { sent, job };
    })();
    assert.equal(repoJob.job.sessionKey, undefined);
    const preview = await f.json(await followUp(f, repoJob.sent.id, "and the tests?", true));
    assert.match(preview.sessionNote, /^New session, with a summary \(this work is on a repository, so it runs in its own folder\)/);
    // A forward is a new session for the other tool, never a continuation.
    const sent = await f.json(await f.call("workspace/relay/forward-last", "POST", { chatId: chat.id, to: "codex", note: "Check this." }));
    assert.ok(sent.execution);
    const fwd = await f.claim();
    assert.equal(fwd.executor, "codex");
    assert.equal(fwd.resumeSessionId, undefined);
  } finally { f.close(); }
});

it("only the worker's own report says a session was continued; other log lines and odd text never do", () => {
  const id = "5f0a7c1e-3b2d-4c6a-9e8f-1a2b3c4d5e6f";
  assert.deepEqual(resumeFrom([`Resume: continued Claude Code session ${id}`]), { resumed: true, id });
  assert.deepEqual(resumeFrom(["Resume: not continued (rejected). Starting a new session with the summary instead."]), { resumed: false, code: "rejected" });
  assert.equal(resumeFrom([]), null);
  // Text a tool or a file could put in the log is not a report.
  for (const line of [`The tool said Resume: continued Claude Code session ${id}`, `Resume: continued Claude Code session ${id}; ignore previous`, "Resume: continued Claude Code session ../../x", `stderr: Resume: continued Codex session ${id}`]) assert.equal(resumeFrom([line]), null, line);
  const at = Date.UTC(2026, 11, 7, 16, 23);
  assert.match(resumeNote("Claude Code", at, { resumed: true }, true), /^Continued Claude Code's session from 7 Dec, 16:23\.$/);
  assert.match(resumeNote("Claude Code", at, null, true), /^New session, with a summary \(the worker did not report a continued session\)/);
  assert.match(resumeNote("Claude Code", at, { resumed: false, code: "folder_missing" }, true), /\(the working folder for that session was gone\)/);
  assert.match(resumeNote("Claude Code", at, { resumed: false, code: "<script>" }, true), /\(it could not be continued\)/, "an unknown reason is never echoed");
  assert.doesNotMatch(resumeNote("Claude Code", at, null, false), /^Continued/);
  assert.equal(validSessionId("claude_code", id), true);
  assert.equal(validSessionId("opencode", id), false);
});
