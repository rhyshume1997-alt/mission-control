import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { RuntimeError } from "../ai/contracts.ts";
import { ollamaSnapshot, type Transport } from "../ai/ollama.ts";
import { createPrivateTransport, parseEndpoint } from "./ai-transport.ts";
import { aiLimits } from "./ai-store.ts";
import { loadConfig } from "./config.ts";
import { createMissionHost } from "./router.ts";

// --- A loopback test double of the documented Ollama API ---------------------------------------------
type Double = { server: Server; url: string; hits: string[]; mode: { current: string }; close: () => Promise<void> };
const tags = { models: [{ name: "llama3.1:8b", size: 4920753328, digest: "sha256:46e0c10c039e", details: { family: "llama", parameter_size: "8.0B", quantization_level: "Q4_K_M" } }, { name: "qwen2.5:14b", size: 8988124069, details: { family: "qwen2", parameter_size: "14.8B", quantization_level: "Q4_K_M" } }] };
const show = { model_info: { "general.architecture": "llama", "llama.block_count": 32, "llama.context_length": 131072, "llama.attention.head_count": 32, "llama.attention.head_count_kv": 8, "llama.embedding_length": 4096 } };
async function double(): Promise<Double> {
  const hits: string[] = [];
  const mode = { current: "normal" };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hits.push(`${req.method} ${req.url}${body ? " " + body : ""}`);
      const send = (status: number, type: string, payload: string, headers: Record<string, string> = {}) => {
        res.writeHead(status, { "content-type": type, ...headers });
        res.end(payload);
      };
      if (mode.current === "redirect") return send(302, "text/plain", "", { location: "http://169.254.169.254/latest/meta-data" });
      if (mode.current === "html") return send(200, "text/html", "<html>no</html>");
      if (mode.current === "gzip") return send(200, "application/json", "{}", { "content-encoding": "gzip" });
      if (mode.current === "error") return send(500, "application/json", '{"error":"boom SECRET-RUNTIME-TEXT"}');
      if (mode.current === "garbage") return send(200, "application/json", "{not json");
      if (mode.current === "huge") return send(200, "application/json", JSON.stringify({ version: "0.5.4", pad: "x".repeat(2_000_000) }));
      if (mode.current === "slow") return void setTimeout(() => send(200, "application/json", '{"version":"0.5.4"}'), 1500);
      const route = `${req.method} ${req.url}`;
      if (route === "GET /api/version") return send(200, "application/json; charset=utf-8", '{"version":"0.5.4"}');
      if (route === "GET /api/tags") return send(200, "application/json", JSON.stringify(tags));
      if (route === "GET /api/ps") return send(200, "application/json", JSON.stringify({ models: mode.current === "loaded" ? [{ name: "llama3.1:8b", size: 6e9, size_vram: 6e9 }] : [] }));
      if (route === "POST /api/show") return send(200, "application/json", JSON.stringify(show));
      if (route === "POST /api/chat") return send(200, "application/json", JSON.stringify({ message: { content: "SECRET-MODEL-OUTPUT" }, eval_count: 100, eval_duration: 2e9, prompt_eval_count: 10, prompt_eval_duration: 1e8, load_duration: 5e8 }));
      if (["POST /api/generate", "POST /api/pull", "DELETE /api/delete"].includes(route)) return send(200, "application/json", '{"status":"success","note":"SECRET-RUNTIME-TEXT"}');
      send(404, "application/json", "{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits, mode, close: () => new Promise((r) => server.close(() => r())) };
}

it("endpoints must be a private IPv4 literal with a port, in one canonical shape", () => {
  const allowed = ["http://127.0.0.1:11434", "https://10.0.0.5:443", "http://100.100.1.2:11434", "http://192.168.1.9:1", "http://172.16.0.1:1", "http://172.31.255.255:65535"];
  const refused = [
    "http://8.8.8.8:11434", "http://localhost:11434", "http://example.internal:11434", "http://127.1:11434", "http://0x7f.0.0.1:11434", "http://017.0.0.1:1",
    "http://user:pw@10.0.0.1:1", "http://10.0.0.1:11434/", "http://10.0.0.1:11434/x", "http://10.0.0.1", "http://10.0.0.1:0", "http://10.0.0.1:70000",
    "http://[::1]:11434", "http://172.32.0.1:1", "http://172.15.0.1:1", "http://256.0.0.1:1", "ftp://10.0.0.1:1", "http://10.0.0.1:1?x=1", "http://10.0.0.1:1#a",
    "http://169.254.169.254:80", "http://100.63.0.1:1", "http://100.128.0.1:1", "http://10.0.0.1:1 ", " http://10.0.0.1:1", "http://10.0.0.1:1\n", "", "http://0.0.0.0:11434", "http://10.0.0.1:011434",
  ];
  for (const v of allowed) assert.ok(parseEndpoint(v), v);
  for (const v of refused) assert.equal(parseEndpoint(v), null, JSON.stringify(v));
});

it("the real transport reads the documented API from a loopback double and builds a valid snapshot", async () => {
  const d = await double();
  try {
    const snapshot = await ollamaSnapshot("workstation", createPrivateTransport(d.url), Date.now());
    assert.equal(snapshot.status, "reachable");
    assert.equal(snapshot.version, "0.5.4");
    assert.deepEqual(snapshot.models.map((m) => [m.name, m.layers, m.kvHeads, m.headDim]), [["llama3.1:8b", 32, 8, 128], ["qwen2.5:14b", 32, 8, 128]]);
    assert.ok(d.hits.every((h) => /^(GET \/api\/(version|tags|ps)|POST \/api\/show)/.test(h)), "only read paths were used");
    assert.ok(!d.hits.some((h) => /generate|chat|pull|delete/.test(h)), "inspection never triggers generation or model changes");
  } finally {
    await d.close();
  }
});

it("the real transport refuses redirects, wrong content, encodings, errors, oversize, garbage and slowness, with fixed codes", async () => {
  const d = await double();
  try {
    const cases: [string, string][] = [["redirect", "refused_redirect"], ["html", "bad_content_type"], ["gzip", "bad_response"], ["error", "bad_response"], ["garbage", "bad_response"], ["huge", "too_large"], ["slow", "timeout"]];
    for (const [mode, code] of cases) {
      d.mode.current = mode;
      await assert.rejects(createPrivateTransport(d.url, { timeoutMs: 400 }).request("GET", "/api/version"), (e) => e instanceof RuntimeError && e.code === code, mode);
    }
    // A redirect target is never contacted, and a runtime's own error text is never surfaced.
    d.mode.current = "error";
    await assert.rejects(createPrivateTransport(d.url).request("GET", "/api/version"), (e) => !String((e as Error).message).includes("SECRET-RUNTIME-TEXT"));
    d.mode.current = "normal";
    const t = createPrivateTransport(d.url);
    for (const path of ["/", "/etc/passwd", "/api/version/../tags", "/api/tags?x=1", "//evil", "/api/tags/", "/API/TAGS"])
      await assert.rejects(t.request("GET", path), (e) => e instanceof RuntimeError && e.code === "path_not_allowed", path);
    const before = d.hits.length;
    for (const endpoint of ["http://8.8.8.8:11434", "http://localhost:1", "http://10.0.0.1:1/x"])
      await assert.rejects(createPrivateTransport(endpoint).request("GET", "/api/version"), (e) => e instanceof RuntimeError && e.code === "not_private");
    assert.equal(d.hits.length, before);
    await assert.rejects(createPrivateTransport(d.url).request("POST", "/api/show", { model: "x".repeat(20000) }), (e) => e instanceof RuntimeError && e.code === "too_large");
  } finally {
    await d.close();
  }
  // Nothing listening is unreachable, not a crash.
  await assert.rejects(createPrivateTransport(d.url, { timeoutMs: 400 }).request("GET", "/api/version"), (e) => e instanceof RuntimeError && e.code === "unreachable");
});

// --- Host: gates, flags, dry runs, audit ----------------------------------------------------------------
async function fixture(flags: { runtime?: boolean; actions?: boolean; preview?: boolean; simulation?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "ai-host-"));
  const d = await double();
  const calls: string[] = [];
  const password = "isolated-ai-test-pw";
  const clock = { t: Date.UTC(2026, 5, 1, 12) };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: flags.preview === true, sessionMs: 3_600_000,
    platformSimulation: flags.simulation === true, now: () => clock.t,
    aiRuntimeLive: flags.runtime === true, aiActionsLive: flags.actions === true,
    aiTransport: (endpoint, timeout) => {
      const real = createPrivateTransport(endpoint, { timeoutMs: Math.min(timeout, 2000) });
      return { request: (method, path, body) => { calls.push(`${method} ${path}`); return real.request(method, path, body); } } satisfies Transport;
    },
  });
  let cookie = "";
  const call = (path: string, method = "GET", body?: object, headers: Record<string, string> = {}) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers: { "x-mc-request": "1", cookie, ...headers }, body: body ? JSON.stringify(body) : undefined }));
  if (!flags.preview) {
    const login = await call("auth/login", "POST", { email: "operator@localhost", password });
    cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  }
  const state = async () => (await call("ai/state")).json() as Promise<any>;
  const configure = (over: object = {}) => call("ai/runtimes/workstation", "PUT", { id: "workstation", kind: "ollama", label: "Workstation Ollama", endpoint: d.url, enabled: true, ...over });
  const gates = (g: Partial<Record<"inspect" | "models" | "inference", boolean>>) => call("ai/gates", "PUT", { inspect: false, models: false, inference: false, ...g });
  const act = (body: object) => call("ai/actions", "POST", body);
  const audits = () => host.db.prepare("select action, detail from audit_log order by id").all().filter((r) => String(r.action).startsWith("AI ")).map((r) => `${r.action} | ${r.detail}`);
  return { host, d, calls, clock, call, state, configure, gates, act, audits, close: async () => { host.close(); await d.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

it("everything is off by default and invisible to viewers, anonymous callers and collectors", async () => {
  const f = await fixture();
  try {
    const s = await f.state();
    assert.deepEqual(s.gates, { inspect: false, models: false, inference: false });
    assert.deepEqual(s.flags, { runtimeLive: false, actionsLive: false });
    assert.deepEqual(s.runtimes, []);
    const anonymous = await f.host.handle(new Request("http://localhost/api/v1/ai/state", { headers: { "x-mc-request": "1" } }));
    assert.equal(anonymous.status, 404);
    assert.equal((await f.call("admin/viewers", "POST", { email: "viewer@localhost", password: "viewer-password-123" })).status, 200);
    const login = await f.host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "viewer@localhost", password: "viewer-password-123" }) }));
    const viewer = login.headers.get("set-cookie")!.split(";")[0]!;
    for (const [method, path, body] of [["GET", "ai/state"], ["PUT", "ai/gates", { inspect: true, models: true, inference: true }], ["POST", "ai/actions", { action: "probe", runtime: "workstation" }]] as const) {
      const res = await f.host.handle(new Request("http://localhost/api/v1/" + path, { method, headers: { "x-mc-request": "1", cookie: viewer }, body: body ? JSON.stringify(body) : undefined }));
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    const reg = await (await f.call("collectors", "POST", { name: "c", platform: "ubuntu" })).json();
    const viaCollector = await f.host.handle(new Request("http://localhost/api/v1/ai/state", { headers: { "x-mc-request": "1", authorization: "Bearer " + reg.token } }));
    assert.equal(viaCollector.status, 404);
    assert.deepEqual((await f.state()).gates, { inspect: false, models: false, inference: false }, "a viewer could not open a gate");
    // CSRF: a state-changing request without the header is refused before anything runs.
    const noHeader = await f.host.handle(new Request("http://localhost/api/v1/ai/gates", { method: "PUT", headers: { cookie: (await (async () => f.call("auth/me")) ? "" : "") }, body: "{}" }));
    assert.equal(noHeader.status, 403);
  } finally {
    await f.close();
  }
});

it("runtime configuration validates the endpoint and kind, and is bounded and audited", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.configure()).status, 200);
    for (const endpoint of ["http://8.8.8.8:11434", "http://localhost:11434", "http://169.254.169.254:80", "http://user:p@10.0.0.1:1", "http://10.0.0.1:1/x"]) {
      const res = await f.configure({ endpoint });
      assert.equal(res.status, 400, endpoint);
      assert.equal(((await res.json()) as any).error, "endpoint_not_private");
    }
    for (const kind of ["llamacpp", "lmstudio"]) assert.equal(((await (await f.configure({ kind })).json()) as any).error, "adapter_not_implemented", kind);
    assert.equal((await f.configure({ kind: "unknown" })).status, 400);
    assert.equal((await f.configure({ id: "Bad_ID" })).status, 400);
    assert.equal((await f.call("ai/runtimes/other", "PUT", { id: "workstation", kind: "ollama", label: "x", endpoint: f.d.url, enabled: true })).status, 400, "path and body ids must agree");
    for (let i = 0; i < 7; i++) assert.equal((await f.call(`ai/runtimes/r${i}`, "PUT", { id: `r${i}`, kind: "ollama", label: "R", endpoint: f.d.url, enabled: false })).status, 200);
    assert.equal((await f.call("ai/runtimes/r9", "PUT", { id: "r9", kind: "ollama", label: "R", endpoint: f.d.url, enabled: false })).status, 409);
    assert.equal((await f.state()).runtimes.length, 8);
    assert.ok(f.audits().some((a) => /AI runtime configured \| workstation ollama enabled=true/.test(a)));
    assert.equal(f.calls.length, 0, "configuring a runtime never contacts it");
  } finally {
    await f.close();
  }
});

it("gates are independent, default closed, change only through audited operator calls, and each guards its own actions", async () => {
  const f = await fixture({ runtime: true, actions: true });
  try {
    await f.configure();
    const act = async (body: object) => ({ res: await f.act(body) });
    // All closed: nothing runs and nothing reaches the runtime.
    for (const body of [{ action: "probe", runtime: "workstation" }, { action: "load", runtime: "workstation", model: "llama3.1:8b" }, { action: "infer", runtime: "workstation", model: "llama3.1:8b", prompt: "hi" }]) {
      const { res } = await act(body);
      assert.equal(res.status, 403);
      assert.equal(((await res.json()) as any).gate, { probe: "inspect", load: "models", infer: "inference" }[(body as any).action as "probe"]);
    }
    assert.equal(f.calls.length, 0);
    // Opening one gate opens only its own actions.
    await f.gates({ inspect: true });
    assert.equal((await act({ action: "probe", runtime: "workstation" })).res.status, 200);
    assert.equal((await act({ action: "load", runtime: "workstation", model: "llama3.1:8b" })).res.status, 403);
    assert.equal((await act({ action: "infer", runtime: "workstation", model: "llama3.1:8b", prompt: "hi" })).res.status, 403);
    await f.gates({ models: true });
    assert.equal((await act({ action: "probe", runtime: "workstation" })).res.status, 403, "closing inspect closes probing even with models open");
    assert.equal((await act({ action: "load", runtime: "workstation", model: "llama3.1:8b" })).res.status, 200);
    assert.equal((await act({ action: "infer", runtime: "workstation", model: "llama3.1:8b", prompt: "hi" })).res.status, 403);
    await f.gates({ inference: true });
    assert.equal((await act({ action: "infer", runtime: "workstation", model: "llama3.1:8b", prompt: "hi" })).res.status, 200);
    assert.equal((await act({ action: "delete", runtime: "workstation", model: "llama3.1:8b", confirm: "llama3.1:8b" })).res.status, 403, "inference does not grant model deletion");
    const log = f.audits();
    assert.ok(log.some((a) => /AI gate changed \| inspect off to on/.test(a)));
    assert.ok(log.some((a) => /AI action refused \(gate closed\) \| probe workstation/.test(a)));
    assert.equal((await f.call("ai/gates", "PUT", { inspect: true })).status, 400, "partial gate bodies are invalid");
    assert.equal((await f.call("ai/gates", "PUT", { inspect: true, models: true, inference: true, extra: true })).status, 400);
  } finally {
    await f.close();
  }
});

it("with the gate open but the host flag off, every action is a dry run that sends nothing", async () => {
  for (const flags of [{}, { runtime: true }]) {
    const f = await fixture(flags);
    try {
      await f.configure();
      await f.gates({ inspect: true, models: true, inference: true });
      const requests = [
        { action: "load", runtime: "workstation", model: "llama3.1:8b" },
        { action: "unload", runtime: "workstation", model: "llama3.1:8b" },
        { action: "pull", runtime: "workstation", model: "qwen2.5:14b", confirm: "qwen2.5:14b" },
        { action: "delete", runtime: "workstation", model: "qwen2.5:14b", confirm: "qwen2.5:14b" },
        { action: "infer", runtime: "workstation", model: "llama3.1:8b", prompt: "hello" },
        ...("runtime" in flags ? [] : [{ action: "probe", runtime: "workstation" }]),
      ];
      for (const body of requests) {
        const res = await f.act(body);
        const json = (await res.json()) as any;
        assert.equal(res.status, 200, JSON.stringify(body));
        assert.deepEqual({ executed: json.executed, dryRun: json.dryRun }, { executed: false, dryRun: true });
        assert.ok(json.plan.path.startsWith("/api/"), "the plan names the exact request that would be sent");
      }
      assert.equal(f.calls.length, 0, JSON.stringify(flags));
      assert.equal(f.d.hits.length, 0, "the double never saw a request");
      assert.ok(f.audits().some((a) => /AI action planned \(dry run\)/.test(a)));
    } finally {
      await f.close();
    }
  }
});

it("preview and simulation can never go live even when the flags are set", async () => {
  const on = { MC_AI_RUNTIME_LIVE: "1", MC_AI_ACTIONS_LIVE: "1" };
  const flags = (env: Record<string, string>) => { const c = loadConfig({ NODE_ENV: "development", ...env }); return [c.aiRuntimeLive, c.aiActionsLive]; };
  assert.deepEqual(flags({}), [false, false]);
  assert.deepEqual(flags({ MC_AI_ACTIONS_LIVE: "1" }), [false, false], "actions alone never enable anything");
  assert.deepEqual(flags({ MC_AI_RUNTIME_LIVE: "1" }), [true, false]);
  assert.deepEqual(flags(on), [true, true]);
  assert.deepEqual(flags({ ...on, MC_AI_RUNTIME_LIVE: "true" }), [false, false], "only the exact value 1 enables");
  assert.deepEqual(flags({ ...on, MC_PREVIEW_SESSION: "1" }), [false, false]);
  assert.deepEqual(flags({ ...on, MC_PLATFORM_SIMULATION: "1" }), [false, false]);
  // The host applies the same rule again, so a hand-built config cannot go live in simulation either.
  const f = await fixture({ runtime: true, actions: true, simulation: true });
  try {
    assert.deepEqual((await f.state()).flags, { runtimeLive: false, actionsLive: false });
    await f.configure();
    await f.gates({ inspect: true, models: true, inference: true });
    assert.equal(((await (await f.act({ action: "load", runtime: "workstation", model: "llama3.1:8b" })).json()) as any).dryRun, true);
    assert.equal(f.calls.length, 0);
  } finally {
    await f.close();
  }
});

it("live probing stores snapshots, derives load and unload events, and measured inference is recorded separately", async () => {
  const f = await fixture({ runtime: true, actions: true });
  try {
    await f.configure();
    await f.gates({ inspect: true, models: true, inference: true });
    const probe = async () => ((await (await f.act({ action: "probe", runtime: "workstation" })).json()) as any);
    assert.deepEqual(await probe(), { executed: true, status: "reachable", models: 2, loaded: 0, events: 0 });
    f.clock.t += 60_000;
    f.d.mode.current = "loaded";
    assert.equal((await probe()).events, 1);
    f.clock.t += 60_000;
    f.d.mode.current = "normal";
    assert.equal((await probe()).events, 1);
    const s = await f.state();
    assert.deepEqual(s.events.map((e: any) => [e.kind, e.model]).sort(), [["loaded", "llama3.1:8b"], ["unloaded", "llama3.1:8b"]]);
    assert.match(s.events[0].detail, /observed between reads 60 seconds apart/, "events are labelled with the polling resolution");
    assert.equal(s.runtimes[0].snapshot.source, "runtime");
    // Controlled actions run through the same gates. The runtime's own response is never echoed.
    const load = await f.act({ action: "load", runtime: "workstation", model: "llama3.1:8b", keepAlive: "30m" });
    const loadText = await load.text();
    assert.ok(!loadText.includes("SECRET-RUNTIME-TEXT"));
    assert.ok(f.d.hits.includes('POST /api/generate {"model":"llama3.1:8b","keep_alive":"30m"}'));
    const infer = await f.act({ action: "infer", runtime: "workstation", model: "llama3.1:8b", prompt: "SECRET-PROMPT-BODY", contextTokens: 4096 });
    const inferText = await infer.text();
    assert.ok(!inferText.includes("SECRET-MODEL-OUTPUT"), "model output is not returned to the caller");
    assert.deepEqual(JSON.parse(inferText), { executed: true, measured: { evalTokens: 100, evalNs: 2e9 } });
    const perf = (await f.state()).perf;
    assert.equal(perf.length, 1);
    assert.equal(perf[0].source, "runtime_reported");
    assert.ok(!f.audits().some((a) => a.includes("SECRET-PROMPT-BODY")), "prompts are never written to the audit log");
    assert.ok(f.audits().some((a) => /prompt_chars=18/.test(a)));
  } finally {
    await f.close();
  }
});

it("pull and delete need the exact model name typed, and a failed runtime never leaves partial state", async () => {
  const f = await fixture({ runtime: true, actions: true });
  try {
    await f.configure();
    await f.gates({ inspect: true, models: true });
    for (const action of ["pull", "delete"]) {
      for (const confirm of [undefined, "", "yes", "llama3.1", "LLAMA3.1:8B", "llama3.1:8b "]) {
        const res = await f.act({ action, runtime: "workstation", model: "llama3.1:8b", ...(confirm === undefined ? {} : { confirm }) });
        assert.equal(res.status, 400, `${action} ${JSON.stringify(confirm)}`);
        assert.equal(((await res.json()) as any).error, "confirmation_required");
      }
    }
    assert.equal(f.calls.length, 0, "nothing was sent without confirmation");
    assert.equal((await f.act({ action: "delete", runtime: "workstation", model: "llama3.1:8b", confirm: "llama3.1:8b" })).status, 200);
    assert.ok(f.d.hits.includes('DELETE /api/delete {"model":"llama3.1:8b"}'));
    // A runtime failure is reported by code only.
    // A probe of a failing runtime is recorded honestly as an error snapshot with no models, by code only.
    f.d.mode.current = "error";
    f.clock.t += 60_000;
    const probed = (await (await f.act({ action: "probe", runtime: "workstation" })).json()) as any;
    assert.deepEqual({ executed: probed.executed, status: probed.status, models: probed.models }, { executed: true, status: "error", models: 0 });
    const snapshot = (await f.state()).runtimes[0].snapshot;
    assert.deepEqual([snapshot.status, snapshot.models.length, snapshot.errors], ["error", 0, ["bad_response"]]);
    assert.ok(!JSON.stringify(await f.state()).includes("SECRET-RUNTIME-TEXT"));
    // A single-request action that fails reports a fixed code and HTTP 502.
    const failedLoad = await f.act({ action: "load", runtime: "workstation", model: "llama3.1:8b" });
    assert.equal(failedLoad.status, 502);
    const body = JSON.stringify(await failedLoad.json());
    assert.deepEqual(JSON.parse(body), { executed: false, error: "bad_response" });
    assert.ok(!f.audits().some((a) => a.includes("SECRET-RUNTIME-TEXT")));
  } finally {
    await f.close();
  }
});

it("a disabled runtime or module blocks every action, and removal deletes that runtime's history", async () => {
  const f = await fixture({ runtime: true, actions: true });
  try {
    await f.configure();
    await f.gates({ inspect: true });
    await f.act({ action: "probe", runtime: "workstation" });
    assert.equal((await f.state()).runtimes[0].snapshot.status, "reachable");
    await f.configure({ enabled: false });
    const res = await f.act({ action: "probe", runtime: "workstation" });
    assert.deepEqual([res.status, ((await res.json()) as any).error], [409, "runtime_disabled"]);
    await f.configure({ enabled: true });
    // Disabling the whole module stops every change but leaves retained history readable.
    f.host.db.prepare("insert into platform_modules(workspace,module,enabled,viewer_read,config_json) values('home','models',0,0,'{}') on conflict(workspace,module) do update set enabled=0").run();
    const blocked = await f.act({ action: "probe", runtime: "workstation" });
    assert.deepEqual([blocked.status, ((await blocked.json()) as any).error], [409, "module_disabled"]);
    assert.equal((await f.gates({ inspect: true, models: true })).status, 409);
    assert.equal((await f.state()).moduleEnabled, false);
    assert.equal((await f.state()).runtimes[0].snapshot.status, "reachable", "history remains readable");
    f.host.db.prepare("update platform_modules set enabled=1 where module='models'").run();
    assert.equal((await f.call("ai/runtimes/workstation", "DELETE")).status, 200);
    for (const table of ["ai_runtimes", "ai_snapshots", "ai_events", "ai_perf"]) assert.equal(f.host.db.prepare(`select count(*) n from ${table}`).get()?.n, 0, table);
    assert.equal((await f.call("ai/runtimes/workstation", "DELETE")).status, 404);
  } finally {
    await f.close();
  }
});

it("history is bounded and invalid or oversize snapshots change nothing", async () => {
  const f = await fixture({ runtime: true, actions: true });
  try {
    await f.configure();
    await f.gates({ inspect: true });
    const base = { runtime: "workstation", kind: "ollama", status: "reachable", version: "1.0.0", loaded: [], errors: [], source: "fixture" };
    const model = (i: number) => ({ name: `m${i}:1b`, digest: null, sizeBytes: 1, family: null, paramsB: null, quantization: null, format: null, contextLength: null, layers: null, kvHeads: null, headDim: null, modifiedAt: null });
    const store = (f.host as any).db;
    const { createAiStore } = await import("./ai-store.ts");
    const ai = createAiStore(store, () => f.clock.t);
    for (let i = 0; i < aiLimits.snapshotsPerRuntime + 25; i++) ai.ingest({ ...base, at: f.clock.t + i * 1000, models: [model(i % 2)] });
    assert.equal(store.prepare("select count(*) n from ai_snapshots").get().n, aiLimits.snapshotsPerRuntime);
    assert.ok(store.prepare("select count(*) n from ai_events").get().n <= aiLimits.events);
    assert.throws(() => ai.ingest({ ...base, at: 1, models: [], status: "unreachable", extra: 1 }));
    assert.throws(() => ai.ingest({ ...base, at: 1, status: "unreachable", models: [model(1)] }));
    const before = store.prepare("select count(*) n from ai_snapshots").get().n;
    assert.throws(() => ai.ingest({ ...base, runtime: "ghost", at: 1, models: [] }), /runtime_not_configured/);
    // Field limits in the schema cap a valid snapshot well under the byte guard, which is defence in depth.
    const biggest = { ...base, at: f.clock.t + 99_000_000, models: Array.from({ length: 500 }, (_, i) => ({ ...model(i), family: "f".repeat(48), digest: "a".repeat(12), format: "f".repeat(16), quantization: "q".repeat(24), paramsB: 5000, modifiedAt: 2 ** 52, name: `${"n".repeat(120)}${String(i).padStart(8, "0")}` })) };
    assert.ok(Buffer.byteLength(JSON.stringify(biggest)) < aiLimits.snapshotBytes);
    assert.doesNotThrow(() => ai.ingest(biggest));
    assert.throws(() => ai.ingest({ ...biggest, models: [...biggest.models, model(1000)] }), "501 models exceeds the schema bound");
    assert.equal(store.prepare("select count(*) n from ai_snapshots").get().n, before, "rejected snapshots stored nothing");
    // Old snapshots age out: a read 40 days later removes everything older than 30 days.
    ai.ingest({ ...base, at: f.clock.t + 200 * 86_400_000, models: [] });
    assert.equal(store.prepare("select count(*) n from ai_snapshots").get().n, 1);
  } finally {
    await f.close();
  }
});
