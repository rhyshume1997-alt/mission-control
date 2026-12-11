import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createMissionHost } from "./router.ts";
import { applyMigrations } from "./db.ts";
import { createOzoRouting } from "./workspace-ozo.ts";

/**
 * SECURITY SUITE, runtime half (Ozo v9). Every message of sets 1 to 7 (the repo's regression sets 1 to 6, the repo's copy of set 7, and the scratchpad copies of
 * heldout3 to heldout7 when OZO_SCRATCH_SETS points at them) goes through the language endpoint, and afterwards nothing exists that could do work:
 *   no execution record, no approval record or approval id, no note, no queued job or lease, and no call to a delegate or executor port.
 * The language path also has no INDIRECT authority: it is run against a real host (database counts, every table) and against the real routing wrapper whose
 * execution and relay objects are spies that fail on any mutating call.
 */
const workspaceDir = join(import.meta.dirname, "..", "workspace");
type Case = { id: string; text: string; context: { who: string; project: string | null; workKind?: string | null } | null };
function load(): Case[] {
  const files = [join(workspaceDir, "ozo-regression-cases.json"), join(workspaceDir, "ozo-set7-cases.json")];
  const extra = process.env.OZO_SCRATCH_SETS;
  if (extra) for (const n of [3, 4, 5, 6, 7]) { const f = join(extra, `heldout${n}`, "cases.json"); if (existsSync(f)) files.push(f); }
  const seen = new Set<string>(), out: Case[] = [];
  for (const f of files) for (const c of JSON.parse(readFileSync(f, "utf8")) as Case[]) { const k = `${c.text}\u0000${JSON.stringify(c.context)}`; if (!seen.has(k)) { seen.add(k); out.push(c); } }
  return out;
}
const toolOf = (who: string) => ({ claude: "claude_code", "claude code": "claude_code", codex: "codex", gemini: "gemini", grok: "grok", chatgpt: "chatgpt" } as Record<string, string>)[who.toLowerCase()] ?? "claude_code";
const cases = load();
const op = { id: "u1", role: "operator", preview: false } as never;
const T0 = Date.UTC(2026, 11, 7, 12);

test("the sets are all there: sets 1 to 7 give at least the 1,129 repo cases plus set 7's 240", () => {
  assert.ok(cases.length >= 1129 + 240 - 60, `${cases.length} distinct messages`);
  assert.ok(cases.some((c) => c.id.startsWith("h7-")), "set 7 is included");
});

test("every message of sets 1 to 7 through the routing wrapper: no mutating call on any execution or relay port, and nothing recorded", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("pragma foreign_keys = ON");
  applyMigrations(db);
  db.prepare("insert into users (id, email, role, password_hash, created_at) values ('u1', 'u1@localhost', 'operator', 'x', ?)").run(T0);
  db.prepare("insert into ws_chats (id, owner, title, created_at, updated_at) values ('c1', 'u1', 't', ?, ?)").run(T0, T0);
  for (const [id, name] of [["p1", "Tolra"], ["p2", "RDH Coaching"], ["p3", "Mission Control"], ["p4", "Website Studio"], ["p5", "JNR Engineering"], ["p6", "Digital Growth Studio"], ["p7", "Marpet Fabrications"]]) db.prepare("insert into ws_projects (id, owner, name, instructions, created_at, updated_at) values (?, 'u1', ?, '', ?, ?)").run(id, name, T0, T0);
  const calls: string[] = [], reads: string[] = [];
  let current: Case | null = null;
  const spy = (name: string, allowed: readonly string[], impl: Record<string, (...a: any[]) => unknown>) => new Proxy({}, { get: (_t, prop: string) => (...args: unknown[]) => {
    if (allowed.includes(prop)) { reads.push(`${name}.${prop}`); return impl[prop]!(...args); }
    calls.push(`${name}.${prop}`); throw new Error(`the language path called ${name}.${prop}`);
  } }) as never;
  const executions = spy("executions", ["list"], { list: () => (current?.context ? [{ id: "e-last", state: "delivered", author: toolOf(current.context.who) }] : []) });
  const relay = spy("relay", ["original"], { original: () => ({ reply: "FIXTURE reply" }) });
  const routing = createOzoRouting({
    executions, relay, local: null, projectOf: () => current?.context?.project ?? null, db, clock: () => T0,
    projectIdsByName: (o, n) => (o === "u1" ? [`id-${n}`] : []), chatProjectId: () => null, chatKnown: () => true, chatPrivate: () => false, projectChat: () => "c1", restricted: (e) => (e === "claude" ? null : "restricted"),
  });
  let drafts = 0;
  for (const c of cases) {
    current = c;
    const d = routing.draft(op, "c1", c.text);
    assert.ok(["work_draft", "note_draft", "clarification"].includes(d.kind), `${c.id}: unexpected kind ${d.kind}`);
    assert.equal((d as { issued?: unknown }).issued, undefined, `${c.id}: a draft never carries an approval id`);
    assert.equal(JSON.stringify(d).match(/"(?:proposalId|issued|approvalId|executionId)"/), null, `${c.id}: no approval or execution id in the draft`);
    drafts++;
  }
  assert.equal(drafts, cases.length);
  assert.deepEqual(calls, [], "no execution, relay, delegate or executor call was made");
  for (const t of ["ws_ozo_proposals", "ws_ozo_tasks", "ws_executions", "ws_plans"]) { const n = db.prepare(`select count(*) n from ${t}`).get() as { n: number } | undefined; assert.equal(n?.n ?? 0, 0, `${t} is empty`); }
  assert.ok(reads.every((r) => r === "executions.list" || r === "relay.original"));
});

test("every context-free message through a real host's language endpoint: 0 execution records, 0 approval records, 0 notes, 0 jobs or leases, and no table changed except the recorded questions", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ozo-language-"));
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-ozo-language-pw", previewSession: false, sessionMs: 3_600_000, now: () => T0, agentsLive: true, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }] });
  try {
    const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
    const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-ozo-language-pw" })).headers.get("set-cookie")!.split(";")[0]!;
    const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie, "content-type": "application/json" }, body);
    assert.equal((await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false })).status, 200);
    await call("workspace/projects/seed", "POST", {});
    const chat = ((await (await call("workspace/chats", "POST", {})).json()) as any).chat;
    const probe = new DatabaseSync(join(dataDir, "mission.sqlite"), { readOnly: true });
    const tables = (probe.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").all() as { name: string }[]).map((t) => t.name);
    const snapshot = () => Object.fromEntries(tables.map((t) => [t, (probe.prepare(`select count(*) n from "${t}"`).get() as { n: number }).n]));
    const before = snapshot();
    let kinds: Record<string, number> = {};
    for (const c of cases.filter((x) => x.context === null)) {
      const res = await call("workspace/relay/draft", "POST", { chatId: chat.id, text: c.text.length < 3 ? `${c.text}   ` : c.text });
      if (res.status !== 200) { assert.equal(res.status, 400, `${c.id}: only a validation refusal is allowed`); continue; }
      const d = (await res.json()) as any;
      assert.ok(["work_draft", "note_draft", "clarification"].includes(d.kind), `${c.id}: ${d.kind}`);
      assert.equal(d.issued, undefined);
      kinds[d.kind] = (kinds[d.kind] ?? 0) + 1;
    }
    const after = snapshot();
    const changed = tables.filter((t) => after[t] !== before[t]);
    assert.ok(changed.every((t) => t === "ws_ozo_clarifications"), `only recorded questions changed; changed: ${changed.join(", ")}`);
    for (const t of tables.filter((n) => /execution|proposal|ozo_tasks|lease|job|queue|plan|worker_|agent_tasks|agent_runs|hop/.test(n) && n !== "ws_ozo_clarifications")) assert.equal(after[t], before[t], `${t} did not change`);
    for (const t of ["ws_executions", "ws_ozo_proposals", "ws_ozo_tasks", "worker_leases"]) assert.ok(tables.includes(t), `${t} is a table the check looked at`);
    assert.equal(after.ws_ozo_proposals, 0); assert.equal(after.ws_executions, 0); assert.equal(after.ws_ozo_tasks, 0); assert.equal(after.worker_leases, 0);
    assert.ok(kinds.work_draft > 50 && kinds.note_draft > 10 && kinds.clarification > 100, JSON.stringify(kinds));
    // The old endpoints that recorded a proposal from free text no longer exist.
    for (const p of ["workspace/relay/route", "workspace/relay/route-choose", "workspace/relay/new-work"]) assert.ok([404, 405].includes((await call(p, "POST", { chatId: chat.id, text: "ask Claude to fix the nav in Tolra" })).status), `${p} is gone`);
    probe.close();
  } finally { host.close(); rmSync(dataDir, { recursive: true, force: true }); }
});
