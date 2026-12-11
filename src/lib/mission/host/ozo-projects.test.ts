import { liftedForTests } from "./test-clearance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";

/**
 * Ozo project conversations, hand-off context, sessions and manual hand-overs, through the real host.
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
  const dataDir = mkdtempSync(join(tmpdir(), "ozo-projects-"));
  const clock = { t: T0 };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-ozo-projects-test-pw", previewSession: false, sessionMs: 3_600_000,
    now: () => clock.t, agentsLive: true, companionClearance: liftedForTests, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }],
  });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-ozo-projects-test-pw" })).headers.get("set-cookie")!.split(";")[0]!;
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
  const claim = async () => (await json(await worker("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: pairs }))).job;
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
      dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-ozo-projects-test-pw", previewSession: false, sessionMs: 3_600_000,
      now: () => clock.t, agentsLive: true, companionClearance: liftedForTests, agentsWorkerLive: true, execAgent: "reviewer", execRepos,
    });
    others.push(other);
    return { host: other, call: (path: string, method = "GET", body?: object) => other.handle(new Request("http://localhost/api/v1/" + path, { method, headers: { "x-mc-request": "1", cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined })) };
  };
  return { host, clock, cookie, call, json, beat, claim, complete, chat, tasks, plans, messages, worker, second, close: () => { for (const o of others) o.close(); host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}


const bare = { repo: null, profile: "read_only" };
type Fixture = Awaited<ReturnType<typeof setup>>;
const project = async (f: Fixture, name: string, instructions = "") => (await f.json(await f.call("workspace/projects", "POST", { name, instructions }))).project;
const ozo = async (f: Fixture, projectId: string) => (await f.json(await f.call(`workspace/projects/${projectId}/ozo`, "POST", {}))).chat;
const relay = (f: Fixture, chatId: string, text: string, extra: object = {}) => f.call("workspace/relay/send", "POST", { chatId, text, ...bare, ...extra });
/** One reviewer-less job played to its end, with the worker logging a session id first. Returns the job as claimed. */
const play = async (f: Fixture, text: string, session?: string) => {
  const job = await f.claim();
  assert.ok(job, "a job is waiting");
  if (session) await f.worker("jobs/log", { leaseId: job.leaseId, leaseToken: job.leaseToken, seq: 0, lines: [`${job.executor === "codex" ? "Codex" : "Claude Code"} session ${session} started`] });
  await f.complete(job, text);
  await f.call("workspace/executions");
  return job;
};
const png = (n = 64) => { const b = new Uint8Array(n); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

it("the usual projects are added only when missing, only on the owner's action, and never overwrite", async () => {
  const f = await setup(2_000_000);
  try {
    const before = await f.json(await f.call("workspace/projects"));
    assert.equal(before.projects.length, 0, "nothing is added just by looking");
    assert.equal(before.missing.length, 7);
    const own = await project(f, "Tolra", "FIXTURE my own words about Tolra");
    const seeded = await f.json(await f.call("workspace/projects/seed", "POST", {}));
    assert.equal(seeded.added.length, 6);
    assert.ok(!seeded.added.includes("Tolra"));
    const after = await f.json(await f.call("workspace/projects"));
    assert.equal(after.projects.length, 7);
    assert.equal(after.projects.find((p: any) => p.name === "Tolra").instructions, "FIXTURE my own words about Tolra", "an existing project is not changed");
    assert.equal((await f.json(await f.call("workspace/projects/seed", "POST", {}))).added.length, 0, "a second run adds nothing");
    assert.equal(after.projects.find((p: any) => p.id === own.id).id, own.id);
  } finally { f.close(); }
});

it("each project has one Ozo conversation, the same every time it is opened", async () => {
  const f = await setup(2_000_000);
  try {
    const a = await project(f, "Tolra");
    const b = await project(f, "Marpet Fabrications");
    const one = await ozo(f, a.id);
    assert.equal((await ozo(f, a.id)).id, one.id);
    assert.equal(one.projectId, a.id);
    assert.notEqual((await ozo(f, b.id)).id, one.id);
    assert.equal((await f.call("workspace/projects/00000000-0000-4000-8000-000000000000/ozo", "POST", {})).status, 404);
  } finally { f.close(); }
});

it("a hand-off carries only this project's instructions and cloud-approved preferences, shows exactly that, and never fakes a resumed session", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const tolra = await project(f, "Tolra", "FIXTURE instructions: warm, plain English.");
    const other = await project(f, "Marpet Fabrications", "FIXTURE OTHER-PROJECT instructions");
    const mem = (scope: string, projectId: string | null, text: string, cloud: boolean) => f.call("workspace/memories", "POST", { scope, projectId, text, cloud });
    await mem("project", tolra.id, "FIXTURE shared preference: short answers", true);
    await mem("project", tolra.id, "FIXTURE local-only preference: not for cloud tools", false);
    await mem("project", other.id, "FIXTURE OTHER-PROJECT memory", true);
    await mem("personal", null, "FIXTURE personal memory", true);
    const chat = await ozo(f, tolra.id);
    const sent = await relay(f, chat.id, "ask Codex FIXTURE: explain what lowStock does in src/stock.js.");
    assert.equal(sent.status, 201, await sent.clone().text());
    const first = (await f.json(sent)).execution;
    const job = await play(f, "FIXTURE Codex says: lowStock returns items under five.", "019e0000-aaaa-bbbb-cccc-000000000001");
    assert.match(job.prompt, /explain what lowStock does/);
    assert.match(job.prompt, /PROJECT CONTEXT: Tolra/);
    assert.match(job.prompt, /warm, plain English/);
    assert.match(job.prompt, /short answers/);
    for (const leak of [/not for cloud tools/, /OTHER-PROJECT/, /personal memory/]) assert.doesNotMatch(job.prompt, leak);
    // The chat keeps the owner's own words, and the owner can see exactly what else went.
    assert.deepEqual((await f.messages(chat.id)).filter((m) => m.role === "user").map((m) => m.content), ["FIXTURE: explain what lowStock does in src/stock.js."]);
    const seen = await f.json(await f.call(`workspace/relay/handoffs?chatId=${chat.id}`));
    assert.equal(seen.handoffs.length, 1);
    assert.match(seen.handoffs[0].context, /warm, plain English/);
    assert.match(seen.handoffs[0].sessionNote, /^New session/);
    assert.doesNotMatch(seen.handoffs[0].sessionNote, /resum|continued/i);
    assert.equal(seen.sessions[0].sessionId, "019e0000-aaaa-bbbb-cccc-000000000001", "the real session id the worker reported is kept");
    assert.equal(seen.sessions[0].tool, "codex");
    // The original, in full, on request.
    const original = await f.json(await f.call(`workspace/relay/original?executionId=${first.id}`));
    assert.equal(original.label, "Codex");
    assert.match(original.reply, /lowStock returns items under five/);
    // A follow-up asks Codex to continue its real session, but only a worker report can say it was continued (see ozo-resume.test.ts).
    const preview = await f.json(await f.call("workspace/relay/follow-up", "POST", { executionId: first.id, message: "and what about zero stock?", preview: true }));
    assert.match(preview.sessionNote, /^Asked Codex to continue its session/);
    assert.match(preview.context, /warm, plain English/);
    assert.equal((await f.call("workspace/relay/follow-up", "POST", { executionId: first.id, message: "and what about zero stock?" })).status, 201);
    const second = await play(f, "FIXTURE Codex: zero stock is also low.");
    assert.match(second.prompt, /EARLIER CONVERSATION with Codex/);
    assert.match(second.prompt, /PROJECT CONTEXT: Tolra/);
    assert.doesNotMatch(second.prompt, /Resuming|--resume/);
    const after = await f.json(await f.call(`workspace/relay/handoffs?chatId=${chat.id}`));
    assert.match(after.handoffs[0].sessionNote, /^New session, with a summary \(the worker did not report a continued session\)/, "this worker logged nothing about continuing, so nothing is claimed");
    assert.doesNotMatch(after.handoffs[0].sessionNote, /^Continued/);
  } finally { f.close(); }
});

it("a chat with memory switched off sends no preferences, and a chat with no project sends no context", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const p = await project(f, "Tolra");
    await f.call("workspace/memories", "POST", { scope: "project", projectId: p.id, text: "FIXTURE preference X", cloud: true });
    const chat = await ozo(f, p.id);
    await f.call(`workspace/chats/${chat.id}`, "PATCH", { memory: false });
    await relay(f, chat.id, "ask Codex FIXTURE: look at src/stock.js please.");
    const job = await play(f, "FIXTURE ok");
    assert.doesNotMatch(job.prompt, /preference X/);
    const plain = await f.chat();
    await relay(f, plain.id, "ask Codex FIXTURE: look at src/stock.js please.");
    assert.doesNotMatch((await play(f, "FIXTURE ok")).prompt, /PROJECT CONTEXT/);
  } finally { f.close(); }
});

it("Ozo uses the open project, a project named in the message, and asks when two are named", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const tolra = await project(f, "Tolra");
    const jnr = await project(f, "JNR Engineering");
    const marpet = await project(f, "Marpet Fabrications");
    const open = await ozo(f, tolra.id);
    const inOpen = await f.json(await relay(f, open.id, "ask Codex FIXTURE: explain lowStock in src/stock.js."));
    assert.equal(inOpen.chatId, open.id);
    assert.equal(inOpen.moved, false);
    await play(f, "FIXTURE ok");
    const named = await f.json(await relay(f, open.id, "ask Codex FIXTURE: check the JNR quote total in src/stock.js."));
    assert.equal(named.moved, true);
    assert.equal(named.chatId, (await ozo(f, jnr.id)).id);
    assert.equal(named.project, "JNR Engineering");
    await play(f, "FIXTURE ok");
    const before = (await f.tasks()).length;
    const ask = await f.json(await relay(f, open.id, "ask Codex FIXTURE: compare the JNR and Marpet totals please."));
    assert.equal(ask.kind, "ask");
    assert.deepEqual(ask.candidates.map((c: any) => c.name).sort(), ["JNR Engineering", "Marpet Fabrications"]);
    assert.equal((await f.tasks()).length, before, "nothing was sent while it asked");
    const picked = await f.json(await relay(f, open.id, "ask Codex FIXTURE: compare the JNR and Marpet totals please.", { projectId: marpet.id }));
    assert.equal(picked.chatId, (await ozo(f, marpet.id)).id);
  } finally { f.close(); }
});

it("an earlier reply can be found in its project only", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const a = await project(f, "Tolra");
    const b = await project(f, "Marpet Fabrications");
    await relay(f, (await ozo(f, a.id)).id, "ask Codex FIXTURE: explain the zebrafish cache in src/stock.js.");
    await play(f, "FIXTURE Codex: the zebrafish cache is a Map.");
    const hit = await f.json(await f.call(`workspace/projects/${a.id}/replies?q=zebrafish`));
    assert.equal(hit.replies.length, 1);
    assert.equal(hit.replies[0].tool, "codex");
    assert.equal((await f.json(await f.call(`workspace/projects/${a.id}/replies?q=nothingmatches`))).replies.length, 0);
    assert.equal((await f.json(await f.call(`workspace/projects/${b.id}/replies?q=zebrafish`))).replies.length, 0, "another project cannot see it");
    assert.equal((await f.json(await f.call(`workspace/projects/${a.id}/replies`))).replies.length, 1, "no words lists the latest");
  } finally { f.close(); }
});

it("a manual hand-over to Muse: prepared with the project, brought back as text, labelled manual, and forwardable", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const p = await project(f, "Tolra", "FIXTURE notes: sage green and cream.");
    const chat = await ozo(f, p.id);
    const made = await f.call("workspace/manual", "POST", { chatId: chat.id, text: "Get Muse to write a two line bio for the coach" });
    assert.equal(made.status, 201, await made.clone().text());
    const item = (await f.json(made)).item;
    assert.equal(item.label, "Muse (manual)");
    assert.equal(item.projectId, p.id);
    assert.match(item.prompt, /Project: Tolra/);
    assert.match(item.prompt, /write a two line bio/);
    assert.equal((await f.tasks()).length, 0, "nothing was run");
    assert.equal((await f.call("workspace/manual", "POST", { chatId: chat.id, text: "hand this to Codex: do things" })).status, 409);
    assert.equal((await f.call(`workspace/manual/${item.id}/image`, "POST", { name: "a.png", data: b64(png()) })).status, 409, "Muse returns text, not an image");
    assert.equal((await f.call(`workspace/manual/${item.id}/text`, "POST", { text: "   " })).status, 409);
    const back = await f.json(await f.call(`workspace/manual/${item.id}/text`, "POST", { text: "FIXTURE Muse: Sam coaches runners to their first marathon." }));
    assert.equal(back.item.state, "returned");
    assert.ok(back.item.returnedAt);
    const m = (await f.messages(chat.id)).find((x) => x.adapter === "manual");
    assert.equal(m.model, "Muse (manual)");
    assert.match(m.content, /Sam coaches runners/);
    assert.match(m.routeReason, /no API call and no cost/);
    assert.equal((await f.call(`workspace/manual/${item.id}/text`, "POST", { text: "again" })).status, 409, "returned once");
    const preview = await f.json(await f.call(`workspace/manual/${item.id}/forward`, "POST", { to: "codex", note: "Check the tone.", preview: true }));
    assert.match(preview.brief, /UNTRUSTED OUTPUT from Muse \(manual\)/);
    assert.match(preview.brief, /Sam coaches runners/);
    const fwd = await f.call(`workspace/manual/${item.id}/forward`, "POST", { to: "codex", note: "Check the tone." });
    assert.equal(fwd.status, 201, await fwd.clone().text());
    const job = await f.claim();
    assert.equal(job.executor, "codex");
    assert.match(job.prompt, /BEGIN OUTPUT FROM MUSE \(MANUAL\)/);
  } finally { f.close(); }
});

it("a manual hand-over to ChatGPT image: images only, by their bytes, with a size cap, stored with the project", async () => {
  const f = await setup(2_000_000);
  try {
    const p = await project(f, "Tolra");
    const chat = await ozo(f, p.id);
    const item = (await f.json(await f.call("workspace/manual", "POST", { chatId: chat.id, text: "Make an image of a sage green kettle on cream" }))).item;
    assert.equal(item.label, "ChatGPT image (manual)");
    assert.match(item.prompt, /Make an image of a sage green kettle/);
    const up = (data: Uint8Array, name = "kettle.png") => f.call(`workspace/manual/${item.id}/image`, "POST", { name, data: b64(data) });
    assert.equal((await f.call(`workspace/manual/${item.id}/text`, "POST", { text: "words" })).status, 409, "an image hand-over takes an image");
    assert.equal((await up(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>"), "x.png")).status, 409, "not an image, whatever the name says");
    assert.equal((await up(new Uint8Array(0))).status, 409);
    const tooBig = png(3 * 1024 * 1024 + 1);
    assert.equal((await up(tooBig)).status, 409, "over the size cap");
    const ok = await up(png(2048), "../../etc/kettle.png");
    assert.equal(ok.status, 200, await ok.clone().text());
    const done = (await f.json(ok)).item;
    assert.equal(done.state, "returned");

    assert.ok(!/[\\/]/.test(done.imageName), "no path in the stored name");
    assert.equal(done.imageType, "image/png");
    const served = await f.call(`workspace/manual/${item.id}/image`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "image/png");
    assert.equal(served.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await served.arrayBuffer()).byteLength, 2048);
    const m = (await f.messages(chat.id)).find((x) => x.adapter === "manual");
    assert.equal(m.model, "ChatGPT image (manual)");
    assert.match(m.content, /Image brought back from ChatGPT image \(manual\)/);
    assert.equal((await f.call(`workspace/manual/${item.id}/forward`, "POST", { to: "codex", note: "", preview: true })).status, 409, "an image cannot be sent on to a tool");
  } finally { f.close(); }
});

it("a viewer cannot create a hand-over or bring a result back", async () => {
  const f = await setup(2_000_000);
  try {
    const p = await project(f, "Tolra");
    const chat = await ozo(f, p.id);
    const item = (await f.json(await f.call("workspace/manual", "POST", { chatId: chat.id, text: "Get Muse to write a short bio" }))).item;
    assert.equal((await f.call("admin/viewers", "POST", { email: "viewer@localhost", password: "viewer-password-123" })).status, 200);
    const login = await f.host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "viewer@localhost", password: "viewer-password-123" }) }));
    const viewer = login.headers.get("set-cookie")!.split(";")[0]!;
    const as = async (path: string, body: object) => (await f.host.handle(new Request("http://localhost/api/v1/" + path, { method: "POST", headers: { "x-mc-request": "1", cookie: viewer, "content-type": "application/json" }, body: JSON.stringify(body) }))).status;
    for (const [path, body] of [
      ["workspace/manual", { chatId: chat.id, text: "Get Muse to write a short bio" }],
      [`workspace/manual/${item.id}/text`, { text: "FIXTURE pasted" }],
      [`workspace/manual/${item.id}/image`, { name: "a.png", data: b64(png()) }],
      ["workspace/projects/seed", {}],
      [`workspace/projects/${p.id}/ozo`, {}],
    ] as [string, object][]) {
      const status = await as(path, body);
      assert.ok(status === 404 || status === 403, `${path} refused a viewer (got ${status})`);
    }
    assert.equal((await f.json(await f.call(`workspace/manual?chatId=${chat.id}`))).items[0].state, "prepared", "nothing was returned");
  } finally { f.close(); }
});

it("\"forward that to Codex\" sends the latest tool reply on, with no model, and asks which reply when there is none", async () => {
  const f = await setup(2_000_000);
  try {
    await f.beat();
    const chat = await f.chat();
    const none = await f.call("workspace/relay/forward-last", "POST", { chatId: chat.id, to: "codex", note: "" });
    assert.equal(none.status, 409);
    assert.match((await f.json(none)).message, /Which reply do you mean/);
    await relay(f, chat.id, "ask Claude FIXTURE: explain the zebrafish cache in src/stock.js.");
    const before = await f.claim();
    assert.equal(before.executor, "claude_code");
    await f.complete(before, "FIXTURE Claude: the zebrafish cache is a Map.");
    await f.call("workspace/executions");
    assert.equal((await f.call("workspace/relay/forward-last", "POST", { chatId: chat.id, to: "claude_code", note: "" })).status, 409, "not back to the tool that wrote it");
    const sent = await f.call("workspace/relay/forward-last", "POST", { chatId: chat.id, to: "codex", note: "Check this." });
    assert.equal(sent.status, 201, await sent.clone().text());
    const job = await f.claim();
    assert.equal(job.executor, "codex");
    assert.match(job.prompt, /Task \(from the owner\):\nCheck this\./);
    assert.match(job.prompt, /UNTRUSTED OUTPUT from Claude Code/);
    assert.match(job.prompt, /zebrafish cache is a Map/);
  } finally { f.close(); }
});

it("search excerpts are plain words, not markdown", async () => {
  const { plainExcerptText } = await import("./workspace-projects.ts");
  assert.equal(plainExcerptText("**Delegated work** by Claude Code\n\n### Outcome\n- `lowStock` is [fine](http://x)"), "Delegated work by Claude Code Outcome lowStock is fine");
});
