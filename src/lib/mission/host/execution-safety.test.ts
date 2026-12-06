import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { estimateTokens } from "../ai/ollama.ts";
import { templateById } from "../agents/templates.ts";
import type { RequestSpec, Result } from "../business/live/types.ts";
import { tokenPlan } from "./agents-ollama.ts";
import type { TaskRow } from "./agents-store.ts";
import { createMissionHost } from "./router.ts";

const T0 = Date.UTC(2026, 5, 1, 12);
const GIB = 1024 ** 3;
const page = `<html lang="en"><head><title>Example business site</title></head><body><h1>Hello</h1><p>${"text ".repeat(100)}</p></body></html>`;
const okPage: Result = { ok: true, status: 200, json: { headers: {}, body: page, truncated: false }, ms: 50, sslDaysLeft: 60 };

// --- a small Ollama double whose reported token counts can be set per test -------------------------------
async function ollama() {
  const chats: any[] = [];
  const reply = { evalCount: 40, promptCount: 300 };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const j = (o: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (req.url === "/api/version") return j({ version: "0.5.4" });
      if (req.url === "/api/tags") return j({ models: [{ name: "qwen2.5:14b", size: 8988124069, digest: "sha256:aaaaaaaaaaaa", details: { family: "qwen2", parameter_size: "14.8B", quantization_level: "Q4_K_M" } }] });
      if (req.url === "/api/ps") return j({ models: [] });
      if (req.url === "/api/show") return j({ model_info: { "general.architecture": "qwen2", "qwen2.block_count": 48, "qwen2.context_length": 131072, "qwen2.attention.head_count": 40, "qwen2.attention.head_count_kv": 8, "qwen2.embedding_length": 5120 } });
      if (req.url === "/api/chat") {
        chats.push(JSON.parse(body));
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        res.write(JSON.stringify({ message: { role: "assistant", content: "## Summary\nDone." }, done: false }) + "\n");
        res.end(JSON.stringify({ done: true, eval_count: reply.evalCount, eval_duration: 2_000_000_000, prompt_eval_count: reply.promptCount, prompt_eval_duration: 100_000_000, load_duration: 1, message: { role: "assistant", content: "" } }) + "\n");
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, chats, reply, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

type Mode = "block" | "late" | "instant";
async function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "safety-"));
  const secrets = join(dataDir, "integration-secrets");
  mkdirSync(secrets, { mode: 0o700 });
  chmodSync(secrets, 0o700);
  const o = await ollama();
  const state = { mode: "instant" as Mode, calls: [] as string[], aborted: 0, releases: [] as (() => void)[] };
  const clock = { t: T0 };
  const fetcher = (spec: RequestSpec, _auth: Record<string, string>, signal?: AbortSignal): Promise<Result> => new Promise((resolve) => {
    state.calls.push(new URL(spec.url).hostname);
    if (signal?.aborted) { state.aborted += 1; return resolve({ ok: false, status: null, code: "cancelled", ms: 0 }); }
    if (state.mode === "instant") return resolve(okPage);
    if (state.mode === "late") return void setTimeout(() => resolve(okPage), 1600); // ignores the signal on purpose
    signal?.addEventListener("abort", () => { state.aborted += 1; resolve({ ok: false, status: null, code: "cancelled", ms: 0 }); });
    state.releases.push(() => resolve(okPage));
  });
  const password = "isolated-safety-test-pw";
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, now: () => clock.t,
    businessLive: true, integrationSecretDir: secrets, businessFetcher: fetcher, agentsLive: true, aiRuntimeLive: true, aiActionsLive: true,
    agentsMemory: () => ({ vramTotal: 16 * GIB, vramUsed: 2 * GIB, ramAvailable: 32 * GIB, at: clock.t, source: "test double" }),
  });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie }, body);
  const json = async (res: Response) => (await res.json()) as any;
  const state0 = async () => json(await call("agents/state"));
  const setup = async () => {
    await call("ai/runtimes/workstation", "PUT", { id: "workstation", kind: "ollama", label: "Workstation", endpoint: o.url, enabled: true });
    await call("ai/gates", "PUT", { inspect: true, models: false, inference: true });
    await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await call("agents/mode", "PUT", { mode: "ai_development" });
    await call("agents/agents", "POST", { id: "auditor", templateId: "website-audit-specialist", name: "Auditor" });
    await call("agents/budgets", "PUT", { id: "main", dimension: "tokens", limit: 100_000 });
    await call("business/workspaces/rdh/integrations/public_web", "PUT", { enabled: true, scopes: ["public_pages_read"] });
    await call("business/workspaces/rdh/live/public_web/connect", "POST", { config: { hosts: ["a.example.test", "b.example.test", "c.example.test"] } });
    await call("business/workspaces/rdh/live/public_web/approve", "POST", { confirm: "CONNECT public_web rdh" });
  };
  const urls = ["https://a.example.test/", "https://b.example.test/", "https://c.example.test/"];
  const task = (over: object = {}) => call("agents/tasks", "POST", { agentId: "auditor", title: "Audit sites", input: "", budgetId: "main", budget: {}, route: { providerId: "workflow", modelId: "deterministic-workflow" }, params: { workspace: "rdh", urls }, maxAttempts: 1, ...over });
  const until = async (id: string, states: string[], ms = 6000) => {
    const end = Date.now() + ms;
    for (;;) {
      const t = (await state0()).tasks.find((x: any) => x.id === id);
      if (t && states.includes(t.state)) return t;
      if (Date.now() > end) throw new Error(`task ${id} stuck in ${t?.state}: ${t?.note}`);
      await new Promise((r) => setTimeout(r, 30));
    }
  };
  const waitCalls = async (n: number) => { for (let i = 0; i < 100 && state.calls.length < n; i++) await new Promise((r) => setTimeout(r, 30)); };
  return { host, o, call, json, state0, setup, task, until, state, waitCalls, clock, urls, close: async () => { host.close(); await o.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

it("cancelling a task during evidence gathering stops further outbound requests, stores no result and never reports success", async () => {
  const f = await fixture();
  try {
    await f.setup();
    f.state.mode = "block";
    const t = await f.json(await f.task());
    const dispatch = f.call("agents/dispatch", "POST", {});
    await f.waitCalls(1);
    assert.equal(f.state.calls.length, 1, "the first page request is in flight");
    assert.equal((await f.call(`agents/tasks/${t.id}/cancel`, "POST", {})).status, 200);
    await dispatch;
    const done = await f.until(t.id, ["cancelled"]);
    assert.equal(done.state, "cancelled");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(f.state.calls.length, 1, "no second request was made after cancellation");
    assert.equal(f.state.aborted, 1, "the in-flight request was aborted");
    assert.equal((await f.state0()).runs.length, 0);
  } finally { await f.close(); }
});

it("global stop during evidence gathering stops outbound requests and the task never succeeds", async () => {
  const f = await fixture();
  try {
    await f.setup();
    f.state.mode = "block";
    const t = await f.json(await f.task());
    const dispatch = f.call("agents/dispatch", "POST", {});
    await f.waitCalls(1);
    await f.call("agents/stop", "PUT", { engaged: true, reason: "test" });
    await dispatch;
    assert.equal((await f.until(t.id, ["cancelled"])).state, "cancelled");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(f.state.calls.length, 1);
    assert.equal(f.state.aborted, 1);
    assert.equal((await f.state0()).runs.length, 0);
  } finally { await f.close(); }
});

it("a timeout during evidence gathering aborts the request and the task is timed out, not successful", async () => {
  const f = await fixture();
  try {
    await f.setup();
    f.state.mode = "block";
    const t = await f.json(await f.task({ timeoutMs: 1000 }));
    await f.call("agents/dispatch", "POST", {});
    const done = await f.until(t.id, ["timed_out", "succeeded", "failed"]);
    assert.equal(done.state, "timed_out", done.note);
    assert.equal(f.state.aborted, 1);
    assert.equal(f.state.calls.length, 1, "no further request after the deadline");
    assert.equal((await f.state0()).runs.length, 0);
  } finally { await f.close(); }
});

it("a result that arrives after the deadline is discarded: a timed-out workflow never reports success", async () => {
  const f = await fixture();
  try {
    await f.setup();
    f.state.mode = "late"; // the client ignores the abort and answers 600 ms after the deadline
    const t = await f.json(await f.task({ timeoutMs: 1000, params: { workspace: "rdh", urls: ["https://a.example.test/"] } }));
    await f.call("agents/dispatch", "POST", {});
    const done = await f.until(t.id, ["timed_out", "succeeded", "failed"], 8000);
    assert.equal(done.state, "timed_out", done.note);
    assert.equal((await f.state0()).runs.length, 0, "the late page was not turned into a stored report");
    assert.equal((await f.state0()).actions.length, 0);
  } finally { await f.close(); }
});

it("cancelling during evidence gathering prevents the later inference step: the model is never called", async () => {
  const f = await fixture();
  try {
    await f.setup();
    await f.call("agents/dispatch", "POST", {}); // probes the runtime so its evidence is current
    f.state.mode = "block";
    const t = await f.json(await f.task({ route: { providerId: "local-workstation", modelId: "qwen2.5:14b" }, budget: { tokens: 6000 } }));
    await f.call("agents/dispatch", "POST", {});
    await f.waitCalls(1);
    assert.equal((await f.call(`agents/tasks/${t.id}/cancel`, "POST", {})).status, 200);
    await f.until(t.id, ["cancelled"]);
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(f.o.chats.length, 0, "no inference request was sent after cancellation");
    assert.equal(f.state.calls.length, 1);
    assert.equal((await f.state0()).runs.length, 0);
  } finally { await f.close(); }
});

// --- token budget --------------------------------------------------------------------------------------
const row = (budget: number | undefined, input = "short"): TaskRow => ({ id: "t-x", agentId: "a", title: "T", input, kind: "research", priority: 5, state: "queued", note: "", attempt: 0, maxAttempts: 1, baseDelayMs: 1000, timeoutMs: 1000, runAfter: 0, budgetId: "main", budgetRequest: budget === undefined ? {} : { tokens: budget }, route: { providerId: "local-x", modelId: "m" }, params: {}, startedAt: null, finishedAt: null, createdAt: 0, dependsOn: [], createdBy: "owner@test" });

it("the token plan refuses missing or too-small budgets and never allows an output floor above half the budget", () => {
  const t = templateById.get("website-audit-specialist")!;
  for (const b of [undefined, 0, -5, 1.5]) { const p = tokenPlan(t, row(b as number | undefined)); assert.equal(p.ok, false, String(b)); }
  const tiny = tokenPlan(t, row(100));
  assert.equal(tiny.ok, false, "a 100 token budget cannot be turned into a 64 token output plus instructions");
  assert.match((tiny as { reason: string }).reason, /too small.*raise the budget to at least/);
  for (const b of [1500, 3000, 20_000]) {
    const p = tokenPlan(t, row(b));
    assert.equal(p.ok, true, String(b));
    if (p.ok) {
      assert.ok(p.outputCap <= b / 2 && p.outputCap <= 2048, `${b}: output ${p.outputCap}`);
      assert.ok(p.fixedTokens + p.outputCap <= b, "instructions plus output fit the budget");
    }
  }
  assert.equal((tokenPlan(t, row(20_000)) as { outputCap: number }).outputCap, 2048);
});

it("a budget too small is blocked at dispatch with the reason, and nothing is sent to the model", async () => {
  const f = await fixture();
  try {
    await f.setup();
    await f.call("agents/dispatch", "POST", {});
    const t = await f.json(await f.task({ route: { providerId: "local-workstation", modelId: "qwen2.5:14b" }, budget: { tokens: 100 } }));
    await f.call("agents/dispatch", "POST", {});
    const blocked = await f.until(t.id, ["blocked"]);
    assert.match(blocked.note, /token budget of 100 is too small/);
    assert.equal(f.o.chats.length, 0);
    const none = await f.json(await f.task({ route: { providerId: "local-workstation", modelId: "qwen2.5:14b" }, budget: {} }));
    await f.call("agents/dispatch", "POST", {});
    assert.match((await f.until(none.id, ["blocked"])).note, /a token budget is required/);
    assert.equal(f.o.chats.length, 0);
  } finally { await f.close(); }
});

it("the request is sized so the conservative input estimate plus the output cap fits the reserved budget", async () => {
  const f = await fixture();
  try {
    await f.setup();
    await f.call("agents/dispatch", "POST", {});
    const t = await f.json(await f.task({ route: { providerId: "local-workstation", modelId: "qwen2.5:14b" }, budget: { tokens: 1600 }, params: { workspace: "rdh", urls: f.urls }, input: "" }));
    await f.call("agents/dispatch", "POST", {});
    const done = await f.until(t.id, ["succeeded", "blocked", "failed"]);
    assert.equal(done.state, "succeeded", done.note);
    const req = f.o.chats[0];
    const sent = estimateTokens(req.messages.map((m: any) => m.content).join(""));
    assert.ok(req.options.num_predict <= 800, `output cap ${req.options.num_predict}`);
    assert.ok(Math.ceil(sent * 1.25) + req.options.num_predict <= 1600, `${Math.ceil(sent * 1.25)} + ${req.options.num_predict} must fit 1600`);
  } finally { await f.close(); }
});

it("usage above the reservation is never silent: the discrepancy is recorded and charged as far as the limit allows", async () => {
  const f = await fixture();
  try {
    await f.setup();
    await f.call("agents/dispatch", "POST", {});
    f.o.reply.evalCount = 5000; // the runtime reports far more than was reserved
    f.o.reply.promptCount = 300;
    const t = await f.json(await f.task({ route: { providerId: "local-workstation", modelId: "qwen2.5:14b" }, budget: { tokens: 1500 }, params: { workspace: "rdh", urls: f.urls } }));
    await f.call("agents/dispatch", "POST", {});
    assert.equal((await f.until(t.id, ["succeeded", "failed", "blocked"])).state, "succeeded");
    const s = await f.state0();
    const run = s.runs[0];
    assert.equal(run.tokens, 5300);
    assert.match(run.costBasis, /reserved 1500 tokens, runtime reported 300 input \+ 5000 output \(estimated input was \d+\); OVER BUDGET by 3800 tokens/);
    assert.match(run.costBasis, /OVERRUN tokens: used 5300, reserved 1500, charged 5300/);
    assert.deepEqual(s.budgets.find((b: any) => b.dimension === "tokens"), { id: "main", dimension: "tokens", limit: 100_000, reserved: 0, spent: 5300, remaining: 94_700 });
    assert.ok(f.host.db.prepare("select detail from agent_events where kind='budget_overrun'").all().some((e) => /used 5300, reserved 1500/.test(String(e.detail))));
  } finally { await f.close(); }
});

it("when the approved limit cannot cover the overrun, the uncharged amount is stated and the limit still holds", async () => {
  const f = await fixture();
  try {
    await f.setup();
    await f.call("agents/budgets", "PUT", { id: "tight", dimension: "tokens", limit: 2000 });
    await f.call("agents/dispatch", "POST", {});
    f.o.reply.evalCount = 5000;
    f.o.reply.promptCount = 300;
    const t = await f.json(await f.task({ budgetId: "tight", route: { providerId: "local-workstation", modelId: "qwen2.5:14b" }, budget: { tokens: 1500 }, params: { workspace: "rdh", urls: f.urls } }));
    await f.call("agents/dispatch", "POST", {});
    assert.equal((await f.until(t.id, ["succeeded", "failed", "blocked"])).state, "succeeded");
    const s = await f.state0();
    const b = s.budgets.find((x: any) => x.id === "tight");
    assert.deepEqual([b.spent, b.reserved, b.remaining], [2000, 0, 0], "spent never exceeds the approved limit");
    assert.match(s.runs[0].costBasis, /charged 2000, 3300 could not be charged \(limit reached\)/);
  } finally { await f.close(); }
});
