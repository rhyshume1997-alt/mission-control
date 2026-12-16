/**
 * AI workspace host tests. Every provider here is a FIXTURE adapter defined in this file: these tests prove Mission
 * Control's own behaviour (storage, streaming, branching, budgets, retrieval, isolation), not any live provider.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, it } from "node:test";
import { applyMigrations } from "./db.ts";
import type { SessionUser } from "./auth.ts";
import { createWorkspace, type WorkerReport } from "./workspace-router.ts";
import type { Adapter, Turn } from "./workspace-adapters.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

type Seen = { model: string; system: string; turns: Turn[] };
function fixtureAdapter(id: string, opts: { local: boolean; models: string[]; slow?: number; reply?: (turns: Turn[]) => string }): Adapter & { seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen, id, provider: id, method: opts.local ? "local" : "api", label: `Fixture ${id}`,
    async status() { return { state: "connected", detail: "fixture" }; },
    async models() { return opts.models.map((m) => ({ id: m, label: `Fixture ${m}`, local: opts.local, price: null, contextTokens: null })); },
    async stream(model, system, turns, _o, hooks) {
      seen.push({ model, system, turns: structuredClone(turns) });
      const text = opts.reply ? opts.reply(turns) : `echo: ${turns[turns.length - 1]!.content.slice(-40)}`;
      for (const word of text.split(/(?<= )/)) {
        if (hooks.signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        hooks.delta(word);
        await new Promise((r) => setTimeout(r, opts.slow ?? 1));
      }
      if (hooks.signal.aborted) throw new Error("aborted");
      return { text, inputTokens: 1000, outputTokens: 200, stop: "end_turn" };
    },
  };
}

function setup(adapters: Adapter[], workers?: () => WorkerReport[], clock = Date.now) {
  const dir = mkdtempSync(join(tmpdir(), "mc-ws-"));
  dirs.push(dir);
  const db = new DatabaseSync(":memory:");
  db.exec("pragma foreign_keys = on");
  applyMigrations(db);
  db.prepare("insert into users (id, email, password_hash, role, created_at) values ('u1', 'owner@localhost', 'x', 'operator', 0)").run();
  db.prepare("insert into users (id, email, password_hash, role, created_at) values ('u2', 'other@localhost', 'x', 'operator', 0)").run();
  const ws = createWorkspace(db, { adapters, clock, secretsDir: join(dir, "secrets"), prices: () => ({ "cloud-1": { inputPerM: 2, outputPerM: 10 } }), workers });
  const call = async (method: string, path: string, body?: object, who = "u1") => {
    const user: SessionUser = { id: who, email: `${who}@localhost`, role: "operator", sessionId: "s", expiresAt: Infinity, preview: false };
    const request = new Request(`http://127.0.0.1/api/v1/workspace/${path}`, { method });
    const res = await ws.handle({ request, path: `/api/v1/workspace/${path.split("?")[0]}`, url: new URL(request.url), json: (b, s = 200) => new Response(JSON.stringify(b), { status: s }), user: () => user, allowed: () => true, read: async () => (body ?? {}) as Record<string, unknown> });
    return { status: res.status, res, json: async () => (await res.json()) as Record<string, any> };
  };
  const waitDone = async (replyId: string) => {
    for (let i = 0; i < 400; i++) {
      const row = ws.store.message(replyId);
      if (row && !["pending", "streaming"].includes(row.status) && !ws.activity().some((a) => a.replyId === replyId)) return row;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("reply did not finish");
  };
  return { db, ws, call, waitDone, dir };
}

it("a conversation persists: send, stream, finish, reopen; the title comes from the first message", async () => {
  const local = fixtureAdapter("ollama", { local: true, models: ["qwen-fixture"] });
  const { call, waitDone } = setup([local]);
  const chat = (await (await call("POST", "chats", {})).json()).chat;
  const sent = await call("POST", `chats/${chat.id}/messages`, { content: "Explain what a local language model is." });
  assert.equal(sent.status, 202);
  const { reply } = await sent.json();
  const stream = await call("GET", `messages/${reply.id}/stream`);
  const text = await stream.res.text();
  assert.match(text, /"type":"(snapshot|done)"/);
  const done = await waitDone(reply.id);
  assert.equal(done.status, "complete");
  assert.match(done.content, /^echo:/);
  assert.equal(done.adapter, "ollama");
  const reopened = await (await call("GET", `chats/${chat.id}`)).json();
  assert.equal(reopened.chat.title, "Explain what a local language model is");
  assert.equal(reopened.messages.length, 2);
  assert.equal(reopened.chat.headId, reply.id);
  // Another owner cannot see it.
  assert.equal((await call("GET", `chats/${chat.id}`, undefined, "u2")).status, 404);
});

it("model switching keeps the history, regenerate and edit make branches, cancel stops a reply", async () => {
  const a = fixtureAdapter("ollama", { local: true, models: ["one"] });
  const b = fixtureAdapter("cloudfix", { local: false, models: ["cloud-1"], slow: 15 });
  const { call, waitDone } = setup([a, b]);
  const chat = (await (await call("POST", "chats", {})).json()).chat;
  const first = await (await call("POST", `chats/${chat.id}/messages`, { content: "My project codename is HERON-42.", choice: { kind: "local" } })).json();
  await waitDone(first.reply.id);
  const second = await (await call("POST", `chats/${chat.id}/messages`, { content: "What is the codename?", choice: { kind: "model", adapter: "cloudfix", model: "cloud-1" } })).json();
  const done2 = await waitDone(second.reply.id);
  assert.equal(done2.adapter, "cloudfix");
  assert.ok(b.seen[0]!.turns.some((t) => t.content.includes("HERON-42")), "the new model received the earlier turns");
  // Regenerate: a sibling reply under the same question.
  const regen = await (await call("POST", `chats/${chat.id}/messages`, { regenerateOf: second.reply.id, choice: { kind: "local" } })).json();
  const r = await waitDone(regen.reply.id);
  assert.equal(r.parentId, second.user.id);
  // Edit and resubmit: a new user message with the same parent as the edited one.
  const edit = await (await call("POST", `chats/${chat.id}/messages`, { content: "What is the codename, in capitals?", parentId: first.reply.id, choice: { kind: "local" } })).json();
  await waitDone(edit.reply.id);
  const all = (await (await call("GET", `chats/${chat.id}`)).json()).messages as { parentId: string | null; role: string }[];
  assert.equal(all.filter((m) => m.parentId === first.reply.id && m.role === "user").length, 2);
  // Cancel.
  const slow = await (await call("POST", `chats/${chat.id}/messages`, { content: "Write a long story " + "please ".repeat(5), choice: { kind: "model", adapter: "cloudfix", model: "cloud-1" } })).json();
  await new Promise((r2) => setTimeout(r2, 20));
  await call("POST", `messages/${slow.reply.id}/cancel`, {});
  const cancelled = await waitDone(slow.reply.id);
  assert.equal(cancelled.status, "cancelled");
});

it("a cloud reply is refused before sending when it would break a budget, and actual cost is recorded", async () => {
  const cloud = fixtureAdapter("cloudfix", { local: false, models: ["cloud-1"] });
  const { call, waitDone, db } = setup([cloud]);
  await call("PUT", "settings", { limits: { monthMicro: 90_000_000, chatMicro: 50_000, missionMicro: 1_000_000 }, models: { everyday: "cloud-1", deep: "cloud-1", local: "none" } });
  const chat = (await (await call("POST", "chats", {})).json()).chat;
  // Worst case: 8,000 reply tokens at $10/M = $0.08, above the $0.05 chat cap.
  const sent = await (await call("POST", `chats/${chat.id}/messages`, { content: "Hello" })).json();
  const refused = await waitDone(sent.reply.id);
  assert.equal(refused.status, "failed");
  assert.match(refused.error!, /conversation's budget/);
  assert.equal(cloud.seen.length, 0, "nothing was sent to the provider");
  await call("PUT", "settings", { limits: { monthMicro: 90_000_000, chatMicro: 1_000_000, missionMicro: 1_000_000 } });
  const ok = await (await call("POST", `chats/${chat.id}/messages`, { content: "Hello again" })).json();
  const done = await waitDone(ok.reply.id);
  assert.equal(done.status, "complete");
  // 1,000 input tokens at $2/M + 200 output at $10/M = $0.004 = 4,000 micro-dollars.
  assert.equal(done.costMicro, 4000);
  assert.equal(Number((db.prepare("select sum(cost_micro) s from ws_usage").get() as { s: number }).s), 4000);
});

it("cross-conversation memory: a decision in one chat is retrieved in another, with a reference; projects do not leak", async () => {
  const local = fixtureAdapter("ollama", { local: true, models: ["one"] });
  const { call, waitDone } = setup([local]);
  const p1 = (await (await call("POST", "projects", { name: "Homelab" })).json()).project;
  const p2 = (await (await call("POST", "projects", { name: "RDH Coaching" })).json()).project;
  const c1 = (await (await call("POST", "chats", { projectId: p1.id })).json()).chat;
  const d = await (await call("POST", `chats/${c1.id}/messages`, { content: "Decision: the homelab backup window is 02:30 with retention of 35 days." })).json();
  await waitDone(d.reply.id);
  await call("PATCH", `chats/${c1.id}`, { title: "Homelab backup decisions" });
  // Same project: retrieved.
  const c2 = (await (await call("POST", "chats", { projectId: p1.id })).json()).chat;
  const q = await (await call("POST", `chats/${c2.id}/messages`, { content: "What backup window did we decide earlier?" })).json();
  const ans = await waitDone(q.reply.id);
  const sent = local.seen[local.seen.length - 1]!.turns.at(-1)!.content;
  assert.match(sent, /<reference source="Conversation: Homelab backup decisions/);
  assert.match(sent, /02:30/);
  assert.ok(ans.refs.some((r) => r.kind === "chat" && r.id === c1.id), "the reply records which chat it drew on");
  // Different project: not retrieved.
  const c3 = (await (await call("POST", "chats", { projectId: p2.id })).json()).chat;
  const q3 = await (await call("POST", `chats/${c3.id}/messages`, { content: "What backup window did we decide earlier?" })).json();
  await waitDone(q3.reply.id);
  const sent3 = local.seen[local.seen.length - 1]!.turns.at(-1)!.content;
  assert.doesNotMatch(sent3, /02:30/);
  assert.match(sent3, /No matching earlier conversation/);
  // Search finds it from anywhere for the owner, never for someone else.
  const found = await (await call("GET", "search?q=backup%20window")).json();
  assert.ok(found.results.some((r: { chatId: string }) => r.chatId === c1.id));
  const other = await (await call("GET", "search?q=backup%20window", undefined, "u2")).json();
  assert.equal(other.results.length, 0);
});

it("imported Claude and ChatGPT conversations reach local models through Recall, and never a cloud model", async () => {
  const local = fixtureAdapter("ollama", { local: true, models: ["one"] });
  const cloud = fixtureAdapter("cloudfix", { local: false, models: ["cloud-1"] });
  const { call, waitDone } = setup([local, cloud]);
  // FIXTURE import: invented text, shaped like a parsed export.
  const imported = await call("POST", "imports", { source: "chatgpt", conversations: [{ externalId: "g-1", title: "FIXTURE wombat launch", createdAt: 5, messages: [{ role: "user", text: "We chose the wombat launch date of 14 March.", at: null }] }] });
  assert.equal(imported.status, 201);
  // Long earlier chats on the same words must not crowd the import out (found live: they used the whole Recall budget).
  for (let i = 0; i < 4; i++) {
    const busy = (await (await call("POST", "chats", {})).json()).chat;
    const sent = await (await call("POST", `chats/${busy.id}/messages`, { content: `Thinking about the wombat launch date again. ${"wombat launch notes ".repeat(150)}` })).json();
    await waitDone(sent.reply.id);
  }
  const chat = (await (await call("POST", "chats", {})).json()).chat;
  const q = await (await call("POST", `chats/${chat.id}/messages`, { content: "What wombat launch date did we choose?", recall: true, choice: { kind: "model", adapter: "ollama", model: "one" } })).json();
  const ans = await waitDone(q.reply.id);
  assert.match(local.seen.at(-1)!.turns.at(-1)!.content, /<reference source="Imported from ChatGPT: FIXTURE wombat launch[\s\S]*14 March/);
  assert.ok(ans.refs.some((r) => r.kind === "import"), "the reply records that it used an import");
  const c = await (await call("POST", `chats/${chat.id}/messages`, { content: "What wombat launch date did we choose?", recall: true, choice: { kind: "model", adapter: "cloudfix", model: "cloud-1" } })).json();
  await waitDone(c.reply.id);
  const toCloud = JSON.stringify(cloud.seen.at(-1)!);
  assert.doesNotMatch(toCloud, /14 March|Imported from/, "the cloud model never receives imported text");
  const other = await (await call("GET", "imports?q=wombat", undefined, "u2")).json();
  assert.equal(other.hits.length, 0);
});

it("memories stay on local models unless the owner approves each one for cloud models", async () => {
  const local = fixtureAdapter("ollama", { local: true, models: ["one"] });
  const cloud = fixtureAdapter("cloudfix", { local: false, models: ["cloud-1"] });
  const { call, waitDone } = setup([local, cloud]);
  const priv = (await (await call("POST", "memories", { scope: "personal", text: "FIXTURE private: the spare key is under the blue pot." })).json()).memory;
  assert.equal(priv.cloud, false, "a new memory is local-only by default");
  const shared = (await (await call("POST", "memories", { scope: "personal", text: "FIXTURE shareable: sign off as Captain Teapot.", cloud: true })).json()).memory;
  assert.equal(shared.cloud, true);
  const ask = async (adapter: string, model: string) => {
    const chat = (await (await call("POST", "chats", {})).json()).chat;
    const s = await (await call("POST", `chats/${chat.id}/messages`, { content: "Hello", choice: { kind: "model", adapter, model } })).json();
    await waitDone(s.reply.id);
  };
  await ask("cloudfix", "cloud-1");
  const toCloud = JSON.stringify(cloud.seen.at(-1)!);
  assert.match(toCloud, /Captain Teapot/);
  assert.doesNotMatch(toCloud, /blue pot/, "a private memory never reaches a cloud model");
  await ask("ollama", "one");
  const toLocal = JSON.stringify(local.seen.at(-1)!);
  assert.match(toLocal, /blue pot/);
  assert.match(toLocal, /Captain Teapot/);
  // Editing the text alone keeps the sharing choice; switching it off takes it back.
  const edited = (await (await call("PUT", `memories/${shared.id}`, { scope: "personal", text: "FIXTURE shareable: sign off as Captain Teapot, briefly." })).json()).memory;
  assert.equal(edited.cloud, true);
  const revoked = (await (await call("PUT", `memories/${shared.id}`, { scope: "personal", text: edited.text, cloud: false })).json()).memory;
  assert.equal(revoked.cloud, false);
  await ask("cloudfix", "cloud-1");
  assert.doesNotMatch(JSON.stringify(cloud.seen.at(-1)!), /Captain Teapot|blue pot/);
});

it("memories: secrets are refused; keys are stored only on the server with owner-only permissions and never returned", async () => {
  const { call, dir } = setup([]);
  const bad = await call("POST", "memories", { scope: "personal", text: "my key is sk-ant-" + "x".repeat(30) });
  assert.equal(bad.status, 400);
  const good = await call("POST", "memories", { scope: "personal", text: "I prefer British English and short answers." });
  assert.equal(good.status, 201);
  const fake = "sk-ant-" + "test".repeat(8);
  const saved = await call("PUT", "connections/anthropic/key", { key: fake });
  const savedBody = JSON.stringify(await saved.json());
  assert.doesNotMatch(savedBody, /sk-ant/);
  const file = join(dir, "secrets", "workspace.anthropic");
  assert.equal(readFileSync(file, "utf8").trim(), fake);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o077, 0);
  const listed = JSON.stringify(await (await call("GET", "connections")).json());
  assert.doesNotMatch(listed, /sk-ant/);
  assert.equal((await call("PUT", "connections/anthropic/key", { key: "not a key at all" })).status, 400);
});

it("deleting a chat needs confirmation and removes it from search", async () => {
  const local = fixtureAdapter("ollama", { local: true, models: ["one"] });
  const { call, waitDone } = setup([local]);
  const c = (await (await call("POST", "chats", {})).json()).chat;
  const s = await (await call("POST", `chats/${c.id}/messages`, { content: "Unique marker ZEBRA-77" })).json();
  await waitDone(s.reply.id);
  assert.equal((await call("DELETE", `chats/${c.id}`, {})).status, 400);
  assert.equal((await call("DELETE", `chats/${c.id}`, { confirm: true })).status, 200);
  const found = await (await call("GET", "search?q=ZEBRA-77")).json();
  assert.equal(found.results.length, 0);
});

it("with no model connected, the reply explains that instead of pretending", async () => {
  const { call, waitDone } = setup([]);
  const c = (await (await call("POST", "chats", {})).json()).chat;
  const s = await (await call("POST", `chats/${c.id}/messages`, { content: "Hello" })).json();
  const r = await waitDone(s.reply.id);
  assert.equal(r.status, "failed");
  assert.match(r.error!, /No model is connected/);
});

it("command-line routes report only what an enrolled worker says, and never claim chat can use them", async () => {
  let reports: WorkerReport[] = [];
  const { call } = setup([fixtureAdapter("local-1", { local: true, models: ["small"] })], () => reports);
  const statusOf = async () => Object.fromEntries(((await (await call("GET", "connections")).json()).routes as { id: string; status: { state: string }; inChat: boolean }[]).map((r) => [r.id, r]));
  let routes = await statusOf();
  assert.equal(routes.claude_code.status.state, "needs_worker");
  assert.equal(routes.grok_cli.status.state, "needs_worker", "Grok Build now has a worker runner");
  reports = [{ online: true, executors: [{ id: "claude_code", verified: true, models: [] }, { id: "codex", verified: false, models: [] }] }];
  routes = await statusOf();
  assert.equal(routes.claude_code.status.state, "available");
  assert.equal(routes.codex.status.state, "not_found", "an unverified executor is not available");
  reports = [{ online: false, executors: [{ id: "claude_code", verified: true, models: [] }] }];
  assert.equal((await statusOf()).claude_code.status.state, "offline");
  for (const r of Object.values(routes)) assert.equal(r.inChat, false);
});

it("station routes refuse viewers, anonymous sessions and preview writes before reading a question", async () => {
  const { ws, call } = setup([]);
  const chat = (await (await call("POST", "chats", { localOnly: true })).json()).chat;
  const endpoints = [
    ["GET", "station-models"], ["POST", "station-question"],
    ["GET", "models"], ["GET", "relay/clearance"], ["POST", "chats"],
    ["POST", `chats/${chat.id}/messages`], ["POST", "relay/submit-work"], ["POST", "relay/ozo-approve"],
  ] as const;
  for (const [method, endpoint] of endpoints) {
    const path = "/api/v1/workspace/" + endpoint;
    const request = new Request("http://localhost" + path, { method });
    for (const role of ["viewer", "anonymous", "preview", "disabled"] as const) {
      if (role === "preview" && method === "GET") continue;
      const user: SessionUser | null = role === "anonymous" ? null : {
        id: "u1", email: "owner@localhost", sessionId: "s", expiresAt: Infinity,
        role: role === "viewer" ? "viewer" : "operator", preview: role === "preview",
      };
      let reads = 0;
      const response = await ws.handle({
        request, path, url: new URL(request.url), user: () => user, allowed: () => role !== "disabled",
        read: async () => { reads++; return {}; }, json: (data, status = 200) => new Response(JSON.stringify(data), { status }),
      });
      assert.equal(response.status, role === "anonymous" ? 401 : role === "preview" ? 403 : 404, role + " " + endpoint);
      assert.equal(reads, 0);
    }
  }
  assert.deepEqual((await (await call("GET", `chats/${chat.id}`)).json()).messages, []);
  assert.deepEqual(ws.activity(), []);
});

it("station Send revalidates the catalogue, consumes one session ticket and never routes to cloud", async () => {
  const ids = ["qwen3:8b", "llama3.2", "qwen3:cloud", "other/qwen3", "qwen3:paid", "qwen3:remote"];
  const local = fixtureAdapter("ollama", { local: true, models: ids });
  const cloud = fixtureAdapter("anthropic", { local: false, models: ["cloud-1"] });
  const original = local.models;
  local.models = async signal => (await original(signal)).map(m => ({
    ...m, local: !m.id.endsWith("remote"), price: m.id.endsWith("paid") ? { inputPerM: 1, outputPerM: 2 } : null,
  }));
  let time = Date.now();
  const { call, waitDone } = setup([local, cloud], undefined, () => time);
  const catalogue = async () => (await call("GET", "station-models")).json();
  const { models, requestId } = await catalogue();
  assert.deepEqual(models.map((m: { model: string }) => m.model), ids.slice(0, 2));
  const input = { requestId, target: "qwen", model: ids[0], content: "private question" };
  const send = (extra = {}) => call("POST", "station-question", { ...input, ...extra });
  assert.equal((await call("GET", "station-question")).status, 404);
  assert.equal((await call("POST", "station-question?model=qwen", input)).status, 404);
  assert.equal((await call("POST", "station-question", input, "u2")).status, 409);
  for (const extra of [{ target: "claude" }, { localOnly: false }, { adapter: "anthropic" }, { content: " " }, { webSearch: true }])
    assert.equal((await send(extra)).status, 400);
  for (const model of [...ids.slice(1), "cloud-1", "qwen3:not-installed"])
    assert.equal((await send({ model })).status, 422);
  const saved = ids.shift()!;
  assert.equal((await send()).status, 422);
  ids.unshift(saved);
  const pair = await Promise.all([send(), send()]);
  assert.deepEqual(pair.map(r => r.status).sort(), [202, 409]);
  assert.equal((await send()).status, 409);
  const { replyId, chatId } = await pair.find(r => r.status === 202)!.json();
  assert.equal((await call("GET", "chats/" + chatId, undefined, "u2")).status, 404);
  assert.equal((await call("GET", "messages/" + replyId + "/stream", undefined, "u2")).status, 404);
  assert.deepEqual((await (await call("GET", "state", undefined, "u2")).json()).live, []);
  assert.equal((await waitDone(replyId)).status, "complete");
  assert.equal((await (await call("GET", "chats/" + chatId)).json()).chat.localOnly, true);
  const choice = { kind: "model", adapter: "anthropic", model: "cloud-1" };
  assert.equal((await call("PATCH", "chats/" + chatId, { localOnly: false, choice })).status, 409);
  assert.equal((await call("POST", "chats/" + chatId + "/messages", { content: "transfer", choice })).status, 409);
  assert.equal((await call("POST", "chats", { source: "station" })).status, 400);
  assert.equal((await call("POST", "missions", { chatId, objective: "Send this conversation to a different provider" })).status, 409);
  const llama = await send({ requestId: (await catalogue()).requestId, target: "meta", model: "llama3.2" });
  assert.equal((await waitDone((await llama.json()).replyId)).status, "complete");
  const expired = (await catalogue()).requestId;
  time += 600_000;
  assert.equal((await send({ requestId: expired })).status, 409);
  assert.deepEqual(local.seen.map(s => s.model), ["qwen3:8b", "llama3.2"]);
  assert.deepEqual(cloud.seen, []);
});

it("a revoked session during local discovery cannot create a conversation", async () => {
  const local = fixtureAdapter("ollama", { local: true, models: ["qwen3"] });
  const { call, ws } = setup([local]);
  const { requestId } = await (await call("GET", "station-models")).json();
  let revoked = false;
  const original = local.models;
  local.models = async signal => { revoked = true; return original(signal); };
  const path = "/api/v1/workspace/station-question";
  const url = new URL("http://localhost" + path);
  const result = await ws.handle({ path, url, request: new Request(url, { method: "POST" }),
    user: () => revoked ? null : { id: "u1", email: "u1@localhost", role: "operator", sessionId: "s", expiresAt: Infinity, preview: false },
    allowed: () => true, read: async () => ({ requestId, model: "qwen3", target: "qwen", content: "test" }),
    json: (data, status = 200) => new Response(JSON.stringify(data), { status }) });
  assert.equal(result.status, 401);
  assert.equal(local.seen.length, 0);
  assert.deepEqual((await (await call("GET", "chats")).json()).chats, []);
});
