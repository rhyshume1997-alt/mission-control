import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModeId } from "../agents/modes.ts";
import { createHeavyDetector, createOzoLocal, heavyAppIn } from "./ozo-local.ts";
import type { CompleteOptions, OzoProvider } from "./ozo-provider.ts";
import { loopbackOllama } from "./workspace-adapters.ts";
import { createOzoRouting } from "./workspace-ozo.ts";
import { DatabaseSync } from "node:sqlite";
import { applyMigrations } from "./db.ts";
import { routeSchema } from "../workspace/ozo-route.ts";

const operator = { id: "o", email: "o@x", role: "operator", preview: false } as never;
const JSONOK = (o: object) => JSON.stringify({ action: "ask", provider: "none", project: "none", message: "", question: "Which tool?", title: "", priority: "normal", needs_other: false, ...o });

/** A fake Ollama behind the provider interface: it records every call and never touches a real runtime. */
function fake(answer: () => string | Promise<string> = () => JSONOK({})) {
  const calls: { kind: "models" | "complete" | "unload"; model?: string; options?: CompleteOptions; messages?: unknown }[] = [];
  const provider: OzoProvider = {
    models: async () => { calls.push({ kind: "models" }); return [{ name: "qwen3.5:4b-q4_K_M", digest: "d" }]; },
    chat: async () => { throw new Error("not used"); },
    unload: async (model) => { calls.push({ kind: "unload", model }); },
    complete: async (model, messages, options) => { calls.push({ kind: "complete", model, options, messages }); return answer(); },
  };
  return { provider, calls, count: (k: string) => calls.filter((c) => c.kind === k).length };
}
function local(o: { mode?: { v: ModeId }; heavy?: { v: string | null }; pressure?: { v: string | null }; busy?: boolean; p: OzoProvider; clock?: { t: number } }) {
  const mode = o.mode ?? { v: "balanced" as ModeId };
  const heavy = o.heavy ?? { v: null };
  const pressure = o.pressure ?? { v: null };
  const held = new Set<string>();
  const brain = createOzoLocal({
    provider: () => o.p, mode: () => mode.v, heavyApp: () => heavy.v, pressure: () => pressure.v, watchMs: 20, clock: o.clock ? () => o.clock!.t : undefined,
    lease: { acquire: (id) => { if (o.busy) return false; held.add(id); return true; }, release: (id) => held.delete(id) },
  });
  return { brain, mode, heavy, pressure, held };
}
const msgs = [{ role: "user" as const, content: "hi" }];

test("idle costs nothing: building the brain loads nothing and starts no timer; a first use sends the owner's load options", async () => {
  const f = fake();
  const l = local({ p: f.provider });
  assert.equal(f.calls.length, 0);
  assert.equal(l.brain.loaded(), false);
  const r = await l.brain.run(msgs, { format: routeSchema });
  assert.equal(r.ok, true);
  const c = f.calls.find((x) => x.kind === "complete")!;
  assert.equal(c.model, "qwen3.5:4b-q4_K_M");
  assert.deepEqual(c.options, { numCtx: 4096, numPredict: 300, temperature: 0, keepAlive: "30s", think: false, format: routeSchema });
  assert.equal(l.brain.loaded(), true);
  assert.equal(l.held.size, 0, "the shared inference lease is released");
  l.brain.close();
});

test("Creative, Gaming and Low resource: the model does not load and Ozo says so; Normal allows it", async () => {
  for (const [mode, name] of [["editing", "Creative"], ["gaming", "Gaming"], ["low_resource", "Low resource"]] as const) {
    const f = fake();
    const l = local({ p: f.provider, mode: { v: mode } });
    const r = await l.brain.run(msgs);
    assert.equal(r.ok, false);
    assert.deepEqual(!r.ok && r.why, { kind: "mode", detail: name });
    assert.equal(f.calls.length, 0, `${mode}: Ollama is not contacted at all`);
    l.brain.close();
  }
  const f = fake();
  assert.equal((await local({ p: f.provider, mode: { v: "balanced" } }).brain.run(msgs)).ok, true);
});

test("a heavy app or memory pressure stops it loading; a busy lease says busy", async () => {
  const f = fake();
  const heavy = local({ p: f.provider, heavy: { v: "DaVinci Resolve" } });
  const r = await heavy.brain.run(msgs);
  assert.deepEqual(!r.ok && r.why, { kind: "heavy", detail: "DaVinci Resolve" });
  const press = await local({ p: f.provider, pressure: { v: "only 2.0 GB of RAM free on the desktop" } }).brain.run(msgs);
  assert.equal(!press.ok && press.why.kind, "pressure");
  const busy = await local({ p: f.provider, busy: true }).brain.run(msgs);
  assert.equal(!busy.ok && busy.why.kind, "busy");
  assert.equal(f.calls.length, 0);
});

test("a heavy app appearing while the model is loaded unloads it (keep_alive 0) once the request has finished, never mid-request", async () => {
  let release!: (s: string) => void;
  const f = fake(() => new Promise<string>((r) => { release = r; }));
  const l = local({ p: f.provider });
  const running = l.brain.run(msgs);
  await new Promise((r) => setTimeout(r, 30));
  l.heavy.v = "DaVinci Resolve"; // appears while the request is in flight
  await new Promise((r) => setTimeout(r, 60)); // several watch ticks pass
  assert.equal(f.count("unload"), 0, "the running request is not interrupted");
  release(JSONOK({}));
  const r = await running;
  assert.equal(r.ok, true, "the request still completes");
  assert.equal(f.count("unload"), 1, "unloaded straight after it finished");
  assert.equal(l.brain.loaded(), false);
  l.brain.close();
});

test("a model that is idle but loaded is unloaded when a heavy app or a mode change arrives, and the timer then stops", async () => {
  const f = fake();
  const l = local({ p: f.provider });
  await l.brain.run(msgs);
  assert.equal(f.count("unload"), 0);
  l.mode.v = "editing"; // the owner switches to Creative
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(f.count("unload"), 1);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(f.count("unload"), 1, "no further traffic once unloaded");
  l.brain.close();
});

test("cancel stops a running request, the one exception", async () => {
  let seen: AbortSignal | undefined;
  const f = fake();
  f.provider.complete = async (_m, _x, _o, signal) => { seen = signal; await new Promise((_r, rej) => signal.addEventListener("abort", () => rej(new Error("aborted")))); return ""; };
  const l = local({ p: f.provider });
  const running = l.brain.run(msgs);
  await new Promise((r) => setTimeout(r, 20));
  l.brain.cancel();
  const r = await running;
  assert.equal(r.ok, false);
  assert.equal(seen?.aborted, true);
  l.brain.close();
});

test("Ollama not running or the model not installed is said plainly", async () => {
  const down = fake();
  down.provider.models = async () => { throw new Error("ECONNREFUSED"); };
  const r = await local({ p: down.provider }).brain.run(msgs);
  assert.equal(!r.ok && r.why.kind, "offline");
  const none = fake();
  none.provider.models = async () => [];
  const m = await local({ p: none.provider }).brain.run(msgs);
  assert.equal(!m.ok && m.why.kind, "missing");
});

test("heavy apps are found by image name or by a render or whisper command line; unrelated processes are not", () => {
  assert.equal(heavyAppIn([{ name: "Resolve.exe" }]), "DaVinci Resolve");
  assert.equal(heavyAppIn([{ name: "whisper-cli.exe" }]), "Whisper");
  assert.equal(heavyAppIn([{ name: "node.exe", command: "node node_modules/@remotion/cli/remotion-cli.js render src/index.ts" }]), "Remotion");
  assert.equal(heavyAppIn([{ name: "python.exe", command: "python -m faster_whisper audio.wav" }]), "Whisper");
  assert.equal(heavyAppIn([{ name: "chrome.exe" }, { name: "node.exe", command: "node server.js" }]), null);
  assert.equal(heavyAppIn([{ name: "obs64.exe" }], ["OBS64.exe"]), "obs64.exe", "the owner's own list");
});

test("the heavy-app check is cached, and a failed listing is not a heavy app", async () => {
  let n = 0; const clock = { t: 0 };
  const check = createHeavyDetector({ list: async () => { n++; return [{ name: "Resolve.exe" }]; }, clock: () => clock.t, ttlMs: 15_000 });
  assert.equal(await check(), "DaVinci Resolve"); assert.equal(await check(), "DaVinci Resolve"); assert.equal(n, 1);
  clock.t = 16_000; await check(); assert.equal(n, 2);
  assert.equal(await createHeavyDetector({ list: async () => { throw new Error("x"); } })(), null);
});

test("the loopback client sends num_ctx 4096, keep_alive 30s, think false, temperature 0 and the schema, and unloads with keep_alive 0", async () => {
  const bodies: { path: string; body: any }[] = [];
  const fetcher = (async (url: URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    bodies.push({ path: new URL(String(url)).pathname, body });
    const path = new URL(String(url)).pathname;
    return new Response(JSON.stringify(path === "/api/show" ? {} : { message: { content: "{}" } }), { status: 200 });
  }) as unknown as typeof fetch;
  const p = loopbackOllama("http://127.0.0.1:11434", fetcher);
  await p.complete!("qwen3.5:4b-q4_K_M", msgs, { numCtx: 4096, numPredict: 300, temperature: 0, keepAlive: "30s", think: false, format: routeSchema }, AbortSignal.timeout(2000));
  const chat = bodies.find((b) => b.path === "/api/chat")!.body;
  assert.equal(chat.options.num_ctx, 4096); assert.equal(chat.keep_alive, "30s"); assert.equal(chat.think, false); assert.equal(chat.options.temperature, 0); assert.equal(chat.stream, false);
  assert.deepEqual(chat.format, routeSchema);
  await p.unload!("qwen3.5:4b-q4_K_M", AbortSignal.timeout(2000));
  const un = bodies.filter((b) => b.path === "/api/chat").at(-1)!.body;
  assert.equal(un.keep_alive, 0); assert.deepEqual(un.messages, []);
  assert.ok(bodies.every((b) => !/qwen4|coder/.test(JSON.stringify(b.body))), "never touches qwen4 or the 14B coder");
});

// ---- the routing function, with the fake Ollama behind it ----
/** A real schema with the owner, one chat and one project, so a proposal can be recorded. */
function db() {
  const d = new DatabaseSync(":memory:");
  d.exec("pragma foreign_keys = ON");
  applyMigrations(d);
  d.prepare("insert into users (id, email, role, password_hash, created_at) values ('o', 'o@x', 'operator', 'x', 1)").run();
  d.prepare("insert into ws_chats (id, owner, title, created_at, updated_at) values ('c', 'o', 't', 1, 1)").run();
  d.prepare("insert into ws_projects (id, owner, name, instructions, created_at, updated_at) values ('p1', 'o', 'Website Studio', '', 1, 1)").run();
  // The reply's project comes from the hand-off saved when the work started, not from where the chat is now.
  d.prepare("insert into ws_handoffs (execution_id, owner, chat_id, project_id, tool, kind, context, context_note, session_note, created_at) values ('e1', 'o', 'c', 'p1', 'claude_code', 'sent', '', '', '', 1)").run();
  return d;
}
function routing(p: OzoProvider, state: { mode?: ModeId; heavy?: string | null } = {}, last: { reply: string } | null = null) {
  const l = local({ p, mode: { v: state.mode ?? "balanced" }, heavy: { v: state.heavy ?? null } });
  const r = createOzoRouting({
    executions: { list: () => (last ? [{ id: "e1", state: "delivered", author: "claude_code" }] : []) } as never,
    relay: { original: () => ({ reply: last?.reply ?? "" }) } as never,
    local: l.brain, projectOf: () => "Website Studio",
    db: db(), clock: () => 1, projectIdsByName: () => ["p1"], chatProjectId: () => "p1", projectChat: () => "c", chatKnown: () => true, chatPrivate: () => false, restricted: () => null,
  });
  return { r, l };
}

test("routing order: named tools and keywords are rules; an unnamed message is judged by the same rules, and the model is never asked", async () => {
  const f = fake(() => JSONOK({ action: "forward", provider: "claude", message: "" }));
  const { r, l } = routing(f.provider, {}, { reply: "I changed the splice logic." });
  assert.ok(["work_draft", "clarification"].includes(r.draft(operator, "c", "hand this to Codex: review src/stock.js").kind), "v9: naming a tool gives a draft or a question, never work");
  assert.equal(r.draft(operator, "c", "send that to the reviewer").kind, "work_draft");
  const out = r.draft(operator, "c", "give the findings to the one that does the coding");
  assert.ok(out.kind === "work_draft" || out.kind === "clarification", out.kind);
  if (out.kind === "work_draft") assert.deepEqual([out.executor, out.forwardedExecutionId], ["claude", "e1"]);
  assert.equal(f.count("complete"), 0, "no model call for routing, ever");
  l.brain.close();
});

test("routing does not depend on the operating mode, a heavy app or Ollama: it is rules only, and the status still says why the model is paused", async () => {
  const f = fake();
  const { r, l } = routing(f.provider, { mode: "editing", heavy: "DaVinci Resolve" }, { reply: "x" });
  { const a = r.draft(operator, "c", "now get it reviewed"); assert.equal(a.kind, "clarification", "v8: a bare verb is not a registered role, so it asks which tool (only Codex does reviews)"); assert.deepEqual(a.kind === "clarification" && a.clarify?.options.map((o) => o.value), ["codex"]); }
  assert.equal(r.draft(operator, "c", "send that to the reviewer").kind, "work_draft");
  const out = r.draft(operator, "c", "send this on");
  assert.notEqual(out.kind, "paused");
  assert.match((await r.status()).message ?? "", /paused/);
  assert.equal(f.calls.filter((c) => c.kind === "complete").length, 0);
  l.brain.close();
  const down = fake(); down.provider.models = async () => { throw new Error("x"); };
  const d = routing(down.provider);
  assert.notEqual((d.r.draft(operator, "c", "send this on")).kind, "paused");
  d.l.brain.close();
});

test("when the rules cannot tell, the owner is asked a fixed question; a fully specified request proposes the tool the owner named; length changes nothing", async () => {
  const f = fake(() => JSONOK({ question: "Which reply, and to whom?" }));
  const a = routing(f.provider);
  const q = a.r.draft(operator, "c", "send this on");
  assert.equal(q.kind, "clarification");
  assert.equal(f.count("complete"), 0);
  a.l.brain.close();
  const b = routing(fake().provider);
  const out = b.r.draft(operator, "c", "Claude, sort out the Tolra thing");
  assert.equal(out.kind, "clarification", "no work kind named: asks for a concrete deliverable");
  const ok = b.r.draft(operator, "c", "Claude, fix the nav in Tolra");
  assert.equal(ok.kind, "work_draft");
  b.l.brain.close();
  const long = fake();
  const c = routing(long.provider);
  const o3 = c.r.draft(operator, "c", "Claude, please fix this for Tolra: " + "word ".repeat(400));
  assert.notEqual(o3.kind, "paused");
  assert.equal(long.count("complete"), 0);
  c.l.brain.close();
});

test("summaries and progress lines use the model when allowed and the templates otherwise", async () => {
  const f = fake(() => "The splice was fixed.\nFour tests pass.");
  const { r, l } = routing(f.provider, {}, { reply: "I fixed the splice. Four tests pass. The rest was not run." });
  assert.deepEqual(await r.summary(operator, "e1"), { text: "The splice was fixed.\nFour tests pass.", by: "model", note: null });
  l.mode.v = "gaming";
  const t = await r.summary(operator, "e1");
  assert.equal(t.by, "template"); assert.equal(t.text, "I fixed the splice.\nFour tests pass.");
  assert.match(t.note ?? "", /paused in Gaming mode/);
  const prog = await r.progress(operator, { tool: "codex", project: null, state: "queued" });
  assert.deepEqual(prog, { text: "Codex is waiting its turn.", by: "template" });
  l.brain.close();
});

test("the viewer and the preview cannot use routing", async () => {
  const { r, l } = routing(fake().provider);
  await assert.throws(() => r.draft({ id: "v", email: "v@x", role: "viewer", preview: false } as never, "c", "send this on"));
  l.brain.close();
});
