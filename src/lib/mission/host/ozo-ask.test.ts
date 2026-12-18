import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { applyMigrations } from "./db.ts";
import { createOzoAskStore, type OzoAskOptions } from "./ozo-ask-store.ts";
import { createOzoAskRouter } from "./ozo-ask-router.ts";
import { PageError } from "./ozo-ask-page.ts";
import { createWorkerRouter } from "./worker-router.ts";
import type { WorkerStore } from "./worker-store.ts";
import type { SessionUser } from "./auth.ts";

const OWNER = "owner@example.test";
function fresh(fetchPage?: OzoAskOptions["fetchPage"]) {
  const db = new DatabaseSync(":memory:");
  db.exec("pragma foreign_keys = ON");
  db.exec("create table if not exists audit_log (id integer primary key autoincrement, at integer, actor text, action text, detail text)");
  applyMigrations(db);
  const time = { now: 1_000_000 };
  const store = createOzoAskStore(db, { clock: () => time.now, ...(fetchPage ? { fetchPage } : {}) });
  // A desktop that can run Claude and Codex has polled (most tests plan for those two).
  store.claim("wk-aaaaaa", ["claude_code", "codex"]);
  return { db, store, time };
}
const count = (db: DatabaseSync, table: string) => Number(db.prepare(`select count(*) as n from ${table}`).get()?.n ?? 0);
/** Tables where anything that can run, or an approval, would be recorded. Ask must write none of them. */
const runTables = ["ws_executions", "ws_ozo_proposals", "ws_hops", "agent_tasks", "agent_approvals", "worker_leases"];

describe("Ozo Ask store", () => {
  it("research: both AIs answer, then Claude combines them, with no execution, approval or lease anywhere", () => {
    const { db, store } = fresh();
    const before = runTables.map((t) => count(db, t));
    const created = store.create(OWNER, "what's the evidence on creatine?");
    assert.ok(created.ok);
    assert.equal(created.ask.kind, "research");
    assert.equal(store.claim("wk-aaaaaa", ["grok"]), null, "a tool Ask doesn't use is never handed an item");
    const a = store.claim("wk-aaaaaa", ["claude_code", "codex"])!;
    const b = store.claim("wk-aaaaaa", ["claude_code", "codex"])!;
    assert.deepEqual([a.tool, b.tool].sort(), ["claude_code", "codex"]);
    assert.ok(a.prompt.includes("You have no tools") && a.prompt.includes("creatine"));
    assert.equal(store.claim("wk-aaaaaa", ["claude_code", "codex"]), null, "the summary waits for both answers");
    assert.equal(store.answer("wk-bbbbbb", { itemId: a.itemId, ok: true, text: "from someone else" }), false, "another worker cannot answer");
    assert.ok(store.answer("wk-aaaaaa", { itemId: a.itemId, ok: true, text: "Answer A" }));
    assert.ok(store.answer("wk-aaaaaa", { itemId: b.itemId, ok: true, text: "Answer B" }));
    assert.equal(store.answer("wk-aaaaaa", { itemId: b.itemId, ok: true, text: "again" }), false, "an item is answered once");
    const s = store.claim("wk-aaaaaa", ["claude_code", "codex"])!;
    assert.equal(s.tool, "claude_code");
    assert.ok(s.prompt.includes("UNTRUSTED ANSWER FROM") && s.prompt.includes("Answer A") && s.prompt.includes("Answer B"));
    store.answer("wk-aaaaaa", { itemId: s.itemId, ok: true, text: "Combined" });
    const done = store.get(OWNER, created.ask.id)!;
    assert.equal(done.state, "done");
    assert.equal(done.summary, "Combined");
    assert.deepEqual(runTables.map((t) => count(db, t)), before);
  });

  it("writing: Claude drafts, Codex checks, Claude gives the finished version", () => {
    const { store } = fresh();
    const created = store.create(OWNER, "write me a carousel on protein myths");
    assert.ok(created.ok);
    const draft = store.claim("wk-aaaaaa", ["claude_code", "codex"])!;
    assert.equal(draft.tool, "claude_code");
    store.answer("wk-aaaaaa", { itemId: draft.itemId, ok: true, text: "Slide 1..." });
    const check = store.claim("wk-aaaaaa", ["claude_code", "codex"])!;
    assert.equal(check.tool, "codex");
    assert.ok(check.prompt.includes("Slide 1..."));
    store.answer("wk-aaaaaa", { itemId: check.itemId, ok: true, text: "Slide 3 is wrong" });
    const final = store.claim("wk-aaaaaa", ["claude_code", "codex"])!;
    assert.ok(final.prompt.includes("Slide 3 is wrong"));
    store.answer("wk-aaaaaa", { itemId: final.itemId, ok: true, text: "Finished carousel" });
    assert.equal(store.get(OWNER, created.ask.id)!.summary, "Finished carousel");
  });

  it("a failed check still gives the owner the draft, and says so", () => {
    const { store } = fresh();
    const created = store.create(OWNER, "write a caption for my transformation post");
    assert.ok(created.ok);
    const d = store.claim("wk-aaaaaa", ["claude_code", "codex"])!;
    store.answer("wk-aaaaaa", { itemId: d.itemId, ok: true, text: "Draft" });
    const c = store.claim("wk-aaaaaa", ["claude_code", "codex"])!;
    store.answer("wk-aaaaaa", { itemId: c.itemId, ok: false, error: "it took too long to answer" });
    const v = store.get(OWNER, created.ask.id)!;
    assert.equal(v.state, "done");
    assert.equal(v.summary, "Draft");
    assert.match(v.note ?? "", /check didn't come back/);
  });

  it("a code change is not an Ask: it is pointed at the approve-once path and nothing is recorded", () => {
    const { db, store } = fresh();
    const r = store.create(OWNER, "fix the bug in my booking app");
    assert.equal(r.ok, false);
    assert.equal(count(db, "ozo_asks"), 0);
  });

  it("the global stop refuses new questions and hands out nothing", () => {
    const { db, store } = fresh();
    const created = store.create(OWNER, "what is zone 2 training?");
    assert.ok(created.ok);
    db.prepare("update agent_control set value='1' where key='global_stop'").run();
    assert.equal(store.claim("wk-aaaaaa", ["claude_code", "codex"]), null);
    assert.throws(() => store.create(OWNER, "another question"), /global stop/);
  });

  it("work nobody picks up fails after ten minutes with a plain reason", () => {
    const { store, time } = fresh();
    const created = store.create(OWNER, "what is zone 2 training?");
    assert.ok(created.ok);
    time.now += 11 * 60_000;
    const v = store.list(OWNER)[0]!;
    assert.equal(v.state, "failed");
    assert.match(v.note ?? "", /No AI answered/);
    assert.match(v.items[0]!.error ?? "", /is the PC on/);
  });

  it("plans for all four AIs when the desktop can run them: each answers, Claude combines", () => {
    const { store } = fresh();
    store.claim("wk-aaaaaa", ["claude_code", "codex", "gemini", "grok"]);
    const created = store.create(OWNER, "what is zone 2 training?");
    assert.ok(created.ok);
    assert.deepEqual(created.ask.items.map((i) => `${i.tool}:${i.role}`), ["claude_code:answer", "codex:answer", "gemini:answer", "grok:answer", "claude_code:summary"]);
    for (let n = 0; n < 4; n++) { const it = store.claim("wk-aaaaaa", ["claude_code", "codex", "gemini", "grok"])!; store.answer("wk-aaaaaa", { itemId: it.itemId, ok: n !== 3, text: `A${n}`, error: "it took too long to answer" }); }
    const s = store.claim("wk-aaaaaa", ["claude_code", "codex", "gemini", "grok"])!;
    assert.ok(s.prompt.includes("A0") && s.prompt.includes("A2") && !s.prompt.includes("A3"), "only the answers that came back are combined");
    store.answer("wk-aaaaaa", { itemId: s.itemId, ok: true, text: "All combined" });
    const v = store.get(OWNER, created.ask.id)!;
    assert.equal(v.summary, "All combined");
    assert.match(v.note ?? "", /Grok didn't answer/);
  });

  it("plans only for the AIs the desktop says it can run", () => {
    const { store } = fresh();
    store.claim("wk-aaaaaa", ["claude_code"]);
    const created = store.create(OWNER, "what is zone 2 training?");
    assert.ok(created.ok);
    assert.deepEqual(created.ask.items.map((i) => i.tool), ["claude_code"]);
  });

  it("website: Mission Control reads the page once, and the AIs get its text as untrusted data", async () => {
    const { store } = fresh(async (url) => ({ url, text: "Title: Home\nVisible text: Book now" }));
    const created = store.create(OWNER, "look at my website example.com and tell me what to fix");
    assert.ok(created.ok);
    assert.equal(created.ask.state, "preparing");
    await store.settle();
    const item = store.claim("wk-aaaaaa", ["claude_code", "codex"])!;
    assert.ok(item.prompt.includes("UNTRUSTED WEB PAGE TEXT") && item.prompt.includes("Book now"));
  });

  it("website: a page that can't be read sends nothing to the AIs", async () => {
    const { store } = fresh(async () => { throw new PageError("That address is on your own network, so it can't be looked at. Only public websites can."); });
    const created = store.create(OWNER, "look at http://192.168.1.10 and tell me what to fix");
    assert.ok(created.ok);
    await store.settle();
    assert.equal(store.claim("wk-aaaaaa", ["claude_code", "codex"]), null);
    const v = store.get(OWNER, created.ask.id)!;
    assert.equal(v.state, "failed");
    assert.match(v.note ?? "", /own network.*Nothing was sent/);
  });

  it("only the owner who asked can see or stop it", () => {
    const { store } = fresh();
    const created = store.create(OWNER, "what is zone 2 training?");
    assert.ok(created.ok);
    assert.equal(store.get("someone@else.test", created.ask.id), null);
    assert.equal(store.stop("someone@else.test", created.ask.id), false);
    assert.ok(store.stop(OWNER, created.ask.id));
    assert.equal(store.claim("wk-aaaaaa", ["claude_code", "codex"]), null);
  });
});

describe("Ozo Ask routes", () => {
  const user = (over: Partial<SessionUser> = {}): SessionUser => ({ id: "u1", email: OWNER, role: "operator" as never, sessionId: "s", expiresAt: 9e15, preview: false, ...over });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it("only an operator with the assistant module can ask; a preview session can read but not send", async () => {
    const { store } = fresh();
    const handle = createOzoAskRouter(store);
    const post = (u: SessionUser | null, allowed = true) => handle({ request: new Request("http://x/api/v1/ozo-ask", { method: "POST" }), path: "/api/v1/ozo-ask", json, user: () => u, allowed: () => allowed, read: async () => ({ text: "what is zone 2?" }) });
    assert.equal((await post(null)).status, 404);
    assert.equal((await post(user({ role: "viewer" as never }))).status, 404);
    assert.equal((await post(user(), false)).status, 404);
    assert.equal((await post(user({ preview: true }))).status, 403);
    assert.equal((await post(user())).status, 201);
    const work = await handle({ request: new Request("http://x/api/v1/ozo-ask", { method: "POST" }), path: "/api/v1/ozo-ask", json, user: () => user(), allowed: () => true, read: async () => ({ text: "fix the bug in my app" }) });
    assert.equal(work.status, 200);
    assert.equal(((await work.json()) as { work: boolean }).work, true);
  });

  it("the worker routes need a worker credential and take only a tool name list", async () => {
    const { store } = fresh();
    store.create(OWNER, "what is zone 2 training?");
    const fake = { authenticate: (h: string | null) => (h === "Bearer good" ? { id: "wk-aaaaaa" } : null), allow: () => true } as unknown as WorkerStore;
    const router = createWorkerRouter(fake, { ask: () => store });
    const call = (auth: string | null, body: unknown, route = "ask/claim") => router.handle({ request: new Request(`http://x/api/v1/workers/${route}`, { method: "POST", headers: auth ? { authorization: auth } : {}, body: JSON.stringify(body) }), path: `/api/v1/workers/${route}`, json, operator: () => null });
    assert.equal((await call(null, { tools: ["codex"], capability: "ask_no_tools_v1" })).status, 401);
    assert.equal((await call("Bearer good", { tools: ["codex"], capability: "ask_no_tools_v1", repo: "C:\\" })).status, 400, "no extra fields");
    const ok = await call("Bearer good", { tools: ["codex"], capability: "ask_no_tools_v1" });
    const item = ((await ok.json()) as { item: { itemId: string; tool: string } }).item;
    assert.equal(item.tool, "codex");
    const answered = await call("Bearer good", { itemId: item.itemId, ok: true, text: "hi" }, "ask/answer");
    assert.deepEqual(await answered.json(), { ok: true });
  });
});
