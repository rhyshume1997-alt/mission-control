import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { defaultProfile } from "../agents/workforce.ts";
import { cloudPresets } from "../agents/cloud-api.ts";
import type { Fetcher } from "./integration-http.ts";
import { createMissionHost } from "./router.ts";
import type { HostConfig } from "./config.ts";

const GIB = 1024 ** 3;
const T0 = Date.UTC(2026, 5, 1, 12);

type Options = { dataDir?: string; secretsDir?: string; host?: Partial<HostConfig>; clock?: { t: number } };
async function fixture(o: Options = {}) {
  const dataDir = o.dataDir ?? mkdtempSync(join(tmpdir(), "agents-workforce-"));
  const password = "isolated-workforce-test-pw";
  const clock = o.clock ?? { t: T0 };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, now: () => clock.t,
    integrationSecretDir: o.secretsDir, ...o.host,
  });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie }, body);
  const json = async (res: Response) => (await res.json()) as any;
  const state = async () => json(await call("agents/state"));
  const workforce = async (id: string) => json(await call(`agents/agents/${id}/workforce`));
  const task = async (id: string) => (await state()).tasks.find((x: any) => x.id === id);
  const until = async (id: string, states: string[], ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      const t = await task(id);
      if (t && states.includes(t.state)) return t;
      if (Date.now() > end) throw new Error(`task ${id} stuck in ${t?.state}: ${t?.note}`);
      await new Promise((r) => setTimeout(r, 30));
    }
  };
  const setup = async (agents = ["scout", "keeper"]) => {
    await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    for (const id of agents) {
      assert.equal((await call("agents/agents", "POST", { id, templateId: "website-prospect-researcher", name: `Agent ${id}` })).status, 201);
      await call("agents/budgets", "PUT", { id: `agent-${id}`, dimension: "tokens", limit: 200_000 });
    }
  };
  const profile = (over: object = {}) => ({ ...defaultProfile("Scout"), ...over });
  return { host, call, json, state, workforce, task, until, setup, profile, clock, dataDir, close: () => { host.close(); if (!o.dataDir) rmSync(dataDir, { recursive: true, force: true }); } };
}

it("groups, versioned profiles and memories are kept per agent, and one agent can never reach another's memory", async () => {
  const f = await fixture();
  try {
    await f.setup();
    assert.equal((await f.call("agents/groups/sales", "PUT", { name: "Sales team", colour: "blue", workspace: null, description: "Prospecting bots" })).status, 200);
    assert.equal((await f.call("agents/agents/scout/profile", "PUT", f.profile({ groupId: "nope" }))).status, 404, "unknown group");
    assert.equal((await f.json(await f.call("agents/agents/scout/profile", "PUT", f.profile({ groupId: "sales" })))).version, 1);
    assert.equal((await f.json(await f.call("agents/agents/scout/profile", "PUT", f.profile({ groupId: "sales", instructions: "Be brief." })))).version, 2);
    assert.equal(f.host.db.prepare("select count(*) as n from agent_profile_versions where agent_id='scout'").get()?.n, 2, "earlier versions kept");
    const scoutMemory = (await f.json(await f.call("agents/agents/scout/memories", "POST", { text: "Scout-only fact" }))).id;
    await f.call("agents/agents/keeper/memories", "POST", { text: "Keeper-only fact" });
    const keeper = await f.workforce("keeper");
    assert.deepEqual(keeper.memories.map((m: any) => m.text), ["Keeper-only fact"]);
    assert.equal(keeper.version, 0, "no profile saved yet: defaults, version 0");
    assert.equal((await f.call(`agents/agents/keeper/memories/${scoutMemory}`, "PUT", { text: "overwritten" })).status, 404);
    assert.equal((await f.call(`agents/agents/keeper/memories/${scoutMemory}`, "DELETE")).status, 404);
    assert.equal((await f.call(`agents/agents/keeper/memories/${scoutMemory}/decision`, "PUT", { accept: true })).status, 409);
    assert.deepEqual((await f.workforce("scout")).memories.map((m: any) => m.text), ["Scout-only fact"]);
    assert.equal((await f.call("agents/groups/sales", "DELETE")).status, 409, "a group with agents cannot be deleted");
    const s = await f.state();
    assert.equal(s.workforce.groups[0].name, "Sales team");
    assert.equal(s.workforce.profiles.scout.version, 2);
    assert.equal(s.workforce.cloud.live, false);
    assert.deepEqual(s.workforce.cloud.presets.map((p: any) => p.status), ["disabled", "disabled", "disabled", "disabled"]);
    const audit = f.host.db.prepare("select action from audit_log where action like 'Agent%'").all().map((r) => String(r.action));
    for (const a of ["Agent group saved", "Agent profile saved", "Agent memory added"]) assert.ok(audit.includes(a), a);
  } finally { f.close(); }
});

it("a conversation runs as a normal task: gated, budgeted, recorded with the guidance version, and paused groups or disabled agents wait", async () => {
  const f = await fixture();
  try {
    await f.setup();
    await f.call("agents/groups/ops", "PUT", { name: "Ops", colour: "green", workspace: null, description: "" });
    await f.call("agents/agents/scout/profile", "PUT", f.profile({ groupId: "ops", displayName: "Scout" }));
    await f.call("agents/gates", "PUT", { register: true, schedule: false, execute: true });
    assert.equal((await f.call("agents/agents/scout/chat", "POST", { message: "Hello" })).status, 403, "chat needs the schedule gate");
    await f.call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    const t = await f.json(await f.call("agents/agents/scout/chat", "POST", { message: "Hello there, what can you do?" }));
    assert.equal(t.priority, 8);
    await f.call("agents/groups/ops/paused", "PUT", { paused: true });
    await f.call("agents/dispatch", "POST", {});
    assert.equal((await f.task(t.id)).state, "queued", "a paused group defers, it does not block");
    await f.call("agents/groups/ops/paused", "PUT", { paused: false });
    await f.call("agents/dispatch", "POST", {});
    assert.equal((await f.task(t.id)).state, "succeeded");
    const w = await f.workforce("scout");
    assert.deepEqual(w.messages.map((m: any) => m.role), ["owner", "agent"]);
    assert.match(w.messages[1].content, /^FIXTURE REPLY from Scout/);
    const run = (await f.state()).runs.find((r: any) => r.taskId === t.id);
    assert.equal(run.profileVersion, 1, "every run records the guidance version it used");
    const queued = await f.json(await f.call("agents/agents/scout/chat", "POST", { message: "Another" }));
    await f.call("agents/agents/scout/profile", "PUT", f.profile({ groupId: "ops", enabled: false }));
    await f.call("agents/dispatch", "POST", {});
    assert.equal((await f.task(queued.id)).state, "blocked");
    assert.match((await f.task(queued.id)).note, /disabled/);
    assert.equal((await f.call("agents/agents/scout/chat", "POST", { message: "Again" })).status, 409);
  } finally { f.close(); }
});

it("profile schedules create one turn per slot, survive a restart without repeating, and stop under global stop", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-workforce-"));
  const clock = { t: Date.UTC(2026, 5, 1, 12, 10) };
  try {
    const f = await fixture({ dataDir, clock });
    await f.setup(["scout"]);
    await f.call("agents/agents/scout/profile", "PUT", f.profile({ schedule: { kind: "interval", everyMinutes: 60 }, scheduledPrompt: "Status please" }));
    assert.equal((await f.json(await f.call("agents/schedule/tick", "POST", {}))).created.length, 1);
    assert.equal((await f.json(await f.call("agents/schedule/tick", "POST", {}))).created.length, 0, "same slot");
    const turn = (await f.workforce("scout")).messages[0];
    assert.match(turn.content, /Every 1 hour\) Status please/);
    f.close();
    const g = await fixture({ dataDir, clock });
    try {
      assert.equal((await g.json(await g.call("agents/schedule/tick", "POST", {}))).created.length, 0, "the slot key survives a restart");
      clock.t += 60 * 60_000;
      await g.call("agents/stop", "PUT", { engaged: true, reason: "test" });
      assert.equal((await g.json(await g.call("agents/schedule/tick", "POST", {}))).created.length, 0, "nothing is scheduled under global stop");
      await g.call("agents/stop", "PUT", { engaged: false });
      assert.equal((await g.json(await g.call("agents/schedule/tick", "POST", {}))).created.length, 1);
      await g.call("agents/agents/scout/profile", "PUT", g.profile({ enabled: false, schedule: { kind: "interval", everyMinutes: 60 } }));
      clock.t += 60 * 60_000;
      assert.equal((await g.json(await g.call("agents/schedule/tick", "POST", {}))).created.length, 0, "a disabled agent is not scheduled");
    } finally { g.close(); }
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

it("fallback is applied at dispatch from cloud to local, but local work never falls back to a cloud provider", async () => {
  const f = await fixture();
  try {
    await f.setup();
    await f.call("agents/providers/cloud-anthropic", "PUT", cloudPresets()[1]);
    await f.call("agents/agents/scout/profile", "PUT", f.profile({ preferred: { providerId: "cloud-anthropic", modelId: "claude-model" }, fallback: { providerId: "fixture", modelId: "fixture-model" } }));
    const a = await f.json(await f.call("agents/agents/scout/chat", "POST", { message: "Use the fallback" }));
    await f.call("agents/dispatch", "POST", {});
    assert.equal((await f.task(a.id)).state, "succeeded");
    assert.equal((await f.task(a.id)).route.providerId, "fixture");
    assert.ok((await f.state()).events.some((e: any) => e.taskId === a.id && e.kind === "fallback"));
    await f.call("agents/agents/keeper/profile", "PUT", f.profile({ preferred: { providerId: "local-workstation", modelId: "qwen2.5:14b" }, fallback: { providerId: "cloud-anthropic", modelId: "claude-model" } }));
    const b = await f.json(await f.call("agents/agents/keeper/chat", "POST", { message: "Never escalate" }));
    await f.call("agents/dispatch", "POST", {});
    const tb = await f.task(b.id);
    assert.equal(tb.state, "blocked");
    assert.equal(tb.route.providerId, "local-workstation");
    assert.ok(!(await f.state()).events.some((e: any) => e.taskId === b.id && e.kind === "fallback"));
  } finally { f.close(); }
});

// --- A loopback double of the Ollama API for conversations ---------------------------------------------------------
const tags = { models: [{ name: "qwen2.5:14b", size: 8988124069, digest: "sha256:aaaaaaaaaaaa", details: { family: "qwen2", parameter_size: "14.8B", quantization_level: "Q4_K_M" } }] };
const show = { model_info: { "general.architecture": "qwen2", "qwen2.block_count": 48, "qwen2.context_length": 131072, "qwen2.attention.head_count": 40, "qwen2.attention.head_count_kv": 8, "qwen2.embedding_length": 5120 } };
async function ollamaDouble() {
  const chats: any[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const json = (payload: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(payload)); };
      if (req.url === "/api/version") return json({ version: "0.5.4" });
      if (req.url === "/api/tags") return json(tags);
      if (req.url === "/api/ps") return json({ models: [] });
      if (req.url === "/api/show") return json(show);
      if (req.url === "/api/chat") {
        chats.push(JSON.parse(body));
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        const send = (o: unknown) => res.write(JSON.stringify(o) + "\n");
        send({ message: { role: "assistant", content: "Noted, I will keep answers short.\n" }, done: false });
        send({ message: { role: "assistant", content: "MEMORY: The owner prefers short answers\n" }, done: false });
        send({ done: true, eval_count: 20, eval_duration: 1_000_000_000, prompt_eval_count: 400, prompt_eval_duration: 100_000_000, load_duration: 1_000_000, message: { role: "assistant", content: "" } });
        return res.end();
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, chats, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

it("a local conversation waits while Ozo holds the inference lease, then sends rules, guidance and memories as separate messages", async () => {
  const d = await ollamaDouble();
  const clock = { t: T0 };
  const f = await fixture({ clock, host: { agentsLive: true, aiRuntimeLive: true, aiActionsLive: true, agentsMemory: () => ({ vramTotal: 16 * GIB, vramUsed: 2 * GIB, ramAvailable: 32 * GIB, at: clock.t, source: "test double" }) } });
  try {
    await f.call("ai/runtimes/workstation", "PUT", { id: "workstation", kind: "ollama", label: "Workstation", endpoint: d.url, enabled: true });
    await f.call("ai/gates", "PUT", { inspect: true, models: false, inference: true });
    await f.call("agents/mode", "PUT", { mode: "ai_development" });
    await f.setup(["scout"]);
    await f.call("agents/agents/scout/profile", "PUT", f.profile({ instructions: "Answer as a friendly scout.", preferred: { providerId: "local-workstation", modelId: "qwen2.5:14b" } }));
    await f.call("agents/agents/scout/memories", "POST", { text: "Works with Midlands builders" });
    const t = await f.json(await f.call("agents/agents/scout/chat", "POST", { message: "Keep it short from now on." }));
    f.host.inference.acquireOzo("ozo-generation");
    await f.call("agents/dispatch", "POST", {});
    assert.equal((await f.task(t.id)).state, "queued", "deferred while Ozo holds the lease");
    assert.equal(d.chats.length, 0, "nothing was sent");
    f.host.inference.release("ozo-generation");
    await f.call("agents/dispatch", "POST", {});
    const done = await f.until(t.id, ["succeeded", "failed", "blocked"]);
    assert.equal(done.state, "succeeded", done.note);
    assert.equal(f.host.inference.busy(), false, "the lease is released after the run");
    const sent = d.chats[0];
    assert.equal(sent.keep_alive, "2m");
    assert.equal(sent.messages[0].role, "system");
    assert.ok(!sent.messages[0].content.includes("friendly scout"));
    assert.match(sent.messages[1].content, /friendly scout[\s\S]*Midlands builders/);
    assert.equal(sent.messages.at(-1).content, "Keep it short from now on.");
    const w = await f.workforce("scout");
    assert.match(w.messages.at(-1).content, /Noted/);
    const proposal = w.memories.find((m: any) => m.state === "proposed");
    assert.equal(proposal.text, "The owner prefers short answers");
    assert.equal((await f.state()).workforce.proposedMemories.scout, 1);
    await f.call(`agents/agents/scout/memories/${proposal.id}/decision`, "PUT", { accept: true });
    const second = await f.json(await f.call("agents/agents/scout/chat", "POST", { message: "And again?" }));
    await f.call("agents/dispatch", "POST", {});
    await f.until(second.id, ["succeeded"]);
    const again = d.chats[1];
    assert.match(again.messages[1].content, /The owner prefers short answers/, "an accepted memory is used next time");
    assert.deepEqual(again.messages.slice(2, -1).map((m: any) => m.role), ["user", "assistant"], "the earlier turn is in the history");
  } finally { f.close(); await d.close(); }
});

it("cloud providers are blocked by default with every reason, and a commissioned one charges its cost to the task budget and the global cap", async () => {
  const secretsDir = mkdtempSync(join(tmpdir(), "agents-secrets-"));
  const calls: { url: string; auth: Record<string, string>; body: any }[] = [];
  const fetcher: Fetcher = async (spec, auth) => {
    calls.push({ url: spec.url, auth, body: spec.json });
    return { ok: true, status: 200, json: { content: [{ type: "text", text: "Cloud reply.\nMEMORY: Uses the cloud sparingly" }], usage: { input_tokens: 1000, output_tokens: 100 } }, ms: 5 };
  };
  const model = { id: "claude-model", label: "Claude (test entry)", contextTokens: 200_000, capabilities: { coding: 3, reasoning: 3, summarisation: 3, research: 3, documents: 3, automation: 3 }, toolCalling: true, vision: false, price: { inputPerMTokUsd: 3, outputPerMTokUsd: 15, source: "manual" }, arch: null, measuredTokensPerSecond: null };
  const off = await fixture({ secretsDir, host: { agentsCloudFetcher: fetcher } });
  try {
    await off.setup(["scout"]);
    await off.call("agents/providers/cloud-anthropic", "PUT", { ...cloudPresets()[1], models: [model] });
    await off.call("agents/agents/scout/profile", "PUT", off.profile({ preferred: { providerId: "cloud-anthropic", modelId: "claude-model" } }));
    const t = await off.json(await off.call("agents/agents/scout/chat", "POST", { message: "Hello cloud" }));
    await off.call("agents/dispatch", "POST", {});
    const blocked = await off.task(t.id);
    assert.equal(blocked.state, "blocked");
    for (const needle of ["switched off", "not been commissioned", "privacy", "API key", "cloud spending cap"]) assert.ok(blocked.note.includes(needle), needle);
    assert.equal(calls.length, 0);
  } finally { off.close(); }

  writeFileSync(join(secretsDir, "agents.cloud-anthropic"), ["placeholder", "key", "for", "tests"].join("-"), { mode: 0o600 });
  const on = await fixture({ secretsDir, host: { agentsLive: true, agentsCloudLive: true, agentsCloudFetcher: fetcher } });
  try {
    await on.setup(["scout"]);
    await on.call("agents/providers/cloud-anthropic", "PUT", { ...cloudPresets()[1], status: "connected", verifiedAt: T0, privacy: "third_party_reviewed", billing: { ...cloudPresets()[1]!.billing, approvedBudgetUsd: 5 }, models: [model] });
    await on.call("agents/budgets", "PUT", { id: "agent-scout", dimension: "api_usd_micro", limit: 1_000_000 });
    await on.call("agents/budgets", "PUT", { id: "cloud-cap", dimension: "api_usd_micro", limit: 2_000_000 });
    await on.call("agents/agents/scout/profile", "PUT", on.profile({ preferred: { providerId: "cloud-anthropic", modelId: "claude-model" } }));
    const t = await on.json(await on.call("agents/agents/scout/chat", "POST", { message: "Hello cloud" }));
    assert.equal(t.budgetRequest.api_usd_micro, 4976 * 3 + 1024 * 15, "worst case at the recorded price: 4,976 input and 1,024 output tokens");
    await on.call("agents/dispatch", "POST", {});
    const done = await on.until(t.id, ["succeeded", "failed", "blocked"]);
    assert.equal(done.state, "succeeded", done.note);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://api.anthropic.com/v1/messages");
    assert.match(calls[0]!.auth.authorization ?? "", /^Bearer /);
    const cost = 1000 * 3 + 100 * 15;
    const budgets = (await on.state()).budgets;
    assert.equal(budgets.find((b: any) => b.id === "agent-scout" && b.dimension === "api_usd_micro").spent, cost);
    assert.equal(budgets.find((b: any) => b.id === "cloud-cap").spent, cost);
    assert.equal(budgets.find((b: any) => b.id === "cloud-cap").reserved, 0);
    const run = (await on.state()).runs.find((r: any) => r.taskId === t.id);
    assert.equal(run.locality, "cloud");
    assert.equal(run.apiUsdMicro, cost);
    assert.match((await on.workforce("scout")).messages.at(-1).content, /Cloud reply/);
  } finally { on.close(); rmSync(secretsDir, { recursive: true, force: true }); }
});

it("a task released by an approval never moves to its fallback model: what was approved runs, or nothing does", async () => {
  const f = await fixture();
  try {
    await f.setup();
    await f.call("agents/providers/cloud-anthropic", "PUT", cloudPresets()[1]);
    await f.call("agents/agents/scout/profile", "PUT", f.profile({ preferred: { providerId: "cloud-anthropic", modelId: "claude-model" }, fallback: { providerId: "fixture", modelId: "fixture-model" } }));
    const a = await f.json(await f.call("agents/agents/scout/chat", "POST", { message: "Needs an approval first" }));
    const ap = await f.json(await f.call("agents/approvals", "POST", { taskId: a.id, action: "publish" }));
    assert.equal((await f.task(a.id)).state, "awaiting_approval");
    assert.equal((await f.call(`agents/approvals/${ap.id}/decide`, "POST", { grant: true })).status, 200);
    await f.call("agents/dispatch", "POST", {});
    const t = await f.task(a.id);
    assert.equal(t.state, "blocked", "the approved route is refused, so nothing runs");
    assert.equal(t.route.providerId, "cloud-anthropic", "the route that was approved is kept");
    assert.match(t.note ?? t.stateNote ?? "", /approved for cloud-anthropic\/claude-model/);
    assert.ok(!(await f.state()).events.some((e: any) => e.taskId === a.id && e.kind === "fallback"));
  } finally { f.close(); }
});
