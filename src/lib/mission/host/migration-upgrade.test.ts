import { liftedForTests } from "./test-clearance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { applyMigrations } from "./db.ts";
import { createMissionHost, type MissionHost } from "./router.ts";

/**
 * Upgrading a populated database from schema 0026 (the plan tables) to this release (0027 plan links, 0030 start check
 * and budget holds). The data is made by the real host through its own routes, then the file is returned to the 0026
 * schema and given duplicate plan links of the kind an older build could leave. Every token count and tool output is a
 * FIXTURE; no provider or CLI runs.
 */
const T0 = Date.UTC(2026, 11, 7, 18);
const GIB = 1024 ** 3;
const tools = ["claude_code", "codex", "gemini", "grok"];
const password = "isolated-upgrade-test-pw";
const UPGRADE = ["0027_plan_dispatch.sql", "0029_sys_incidents.sql", "0030_start_check_and_holds.sql", "0031_viewer_devices.sql", "0036_ozo_hops.sql", "0037_ozo_projects.sql", "0038_ozo_updates.sql", "0039_ozo_resume.sql", "0042_ozo_creative.sql", "0045_companion_credentials.sql", "0046_companion_work.sql", "0047_ozo_approvals.sql", "0048_timeline_indexes.sql", "0049_ozo_ask.sql", "0050_ozo_talk.sql"];

/** Every row of every table, in rowid order, with exactly the columns the table has now. */
function snapshot(db: DatabaseSync, skip: string[] = []): Map<string, { columns: string[]; rows: unknown[] }> {
  const out = new Map<string, { columns: string[]; rows: unknown[] }>();
  const tables = db.prepare("select name from sqlite_schema where type = 'table' and name not like 'sqlite_%' order by name").all().map((r) => String(r.name));
  for (const t of tables) {
    if (skip.includes(t)) continue;
    const columns = db.prepare(`pragma table_info("${t}")`).all().map((c) => String(c.name));
    const withoutRowid = Boolean(db.prepare("select 1 from sqlite_schema where name = ? and sql like '%without rowid%'").get(t));
    const rows = db.prepare(`select ${columns.map((c) => `"${c}"`).join(", ")} from "${t}" order by ${withoutRowid ? columns.map((c) => `"${c}"`).join(", ") : "rowid"}`).all();
    out.set(t, { columns, rows: rows.map((r) => ({ ...r })) });
  }
  return out;
}
/** The same tables and columns read again from a database that may have gained tables and columns since. */
function reread(db: DatabaseSync, before: Map<string, { columns: string[]; rows: unknown[] }>) {
  const out = new Map<string, unknown[]>();
  for (const [t, { columns }] of before) {
    const withoutRowid = Boolean(db.prepare("select 1 from sqlite_schema where name = ? and sql like '%without rowid%'").get(t));
    out.set(t, db.prepare(`select ${columns.map((c) => `"${c}"`).join(", ")} from "${t}" order by ${withoutRowid ? columns.map((c) => `"${c}"`).join(", ") : "rowid"}`).all().map((r) => ({ ...r })));
  }
  return out;
}

async function populate(dataDir: string, clock: { t: number }) {
  const host: MissionHost = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000,
    now: () => clock.t, agentsLive: true, agentsWorkerLive: true, companionClearance: liftedForTests, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }],
  });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const login = await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie, "content-type": "application/json" }, body);
  const json = async (res: Response) => (await res.json()) as any;
  assert.equal((await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false })).status, 200);
  await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
  assert.equal((await call("agents/agents", "POST", { id: "reviewer", templateId: "pull-request-reviewer", name: "Reviewer" })).status, 201);
  await call("agents/budgets", "PUT", { id: "agent-reviewer", dimension: "tokens", limit: 2_000_000 });
  const { token } = await json(await call("workers/enrolment", "POST", {}));
  const enrolled = await json(await raw("workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" }));
  const worker = (path: string, body: object) => raw(`workers/${path}`, "POST", { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" }, body);
  const resources = () => ({ ramFreeBytes: 20 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 3, mode: "Dev", at: clock.t });
  await worker("heartbeat", { resources: resources(), executors: tools.map((id) => ({ id, version: "FIXTURE 1.0", verified: true, models: [] })), running: [] });
  // Conversations, memories and a project instruction the owner would have.
  const chats = [];
  for (let i = 0; i < 3; i++) chats.push((await json(await call("workspace/chats", "POST", {}))).chat);
  assert.equal((await call("workspace/memories", "POST", { scope: "personal", text: "FIXTURE: prefers short answers" })).status, 201);
  assert.equal((await call("workspace/memories", "POST", { scope: "personal", text: "FIXTURE: works in British English", cloud: true })).status, 201);
  // A delegated run (tasks, a review chain, an execution, chat messages), one finished with a FIXTURE result.
  const run = await call("workspace/executions", "POST", { chatId: chats[0].id, objective: "FIXTURE: explain what lowStock does in src/stock.js.", repo: "exec-test", profile: "read_only", author: "claude_code", reviewer: "codex", maxRevisions: 1 });
  assert.equal(run.status, 201, await run.clone().text());
  const claim = async () => (await json(await worker("claim", { capabilities: ["start_check"], resources: resources(), admissible: tools.map((executor) => ({ executor, model: null })) }))).job;
  const job = await claim();
  await worker("jobs/start", { leaseId: job.leaseId, leaseToken: job.leaseToken });
  await worker("jobs/complete", { leaseId: job.leaseId, leaseToken: job.leaseToken, output: "FIXTURE explanation", usage: { inputTokens: 900, outputTokens: 300, source: "subscription" }, artefacts: [] });
  // Plans: one approved (its first part linked to an execution), one only proposed, one discarded.
  const approved = (await json(await call("workspace/plans", "POST", { chatId: chats[1].id, objective: "1. Review src/stock.js and list every bug you find\n2. Then write a short fix plan from that review", repo: "exec-test" }))).plan;
  assert.equal((await call(`workspace/plans/${approved.id}/approve`, "POST", { digest: approved.digest })).status, 200);
  (await json(await call("workspace/plans", "POST", { chatId: chats[2].id, objective: "Review src/stock.js and list every bug you find", repo: "exec-test" })));
  const discarded = (await json(await call("workspace/plans", "POST", { chatId: chats[2].id, objective: "Summarise src/stock.js", repo: "exec-test" }))).plan;
  await call(`workspace/plans/${discarded.id}/discard`, "POST", {});
  // An active lease: the review step of the finished part's chain is claimed and still running at the upgrade.
  clock.t += 1000;
  const active = await claim();
  assert.ok(active, "a step is in progress at the upgrade");
  host.close();
  return { active };
}

it("upgrading a populated 0026 database with duplicate plan links keeps every row, survives a failure part-way, and guards new links", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "upgrade-"));
  const clock = { t: T0 };
  let db: DatabaseSync | null = null;
  try {
    const { active } = await populate(dataDir, clock);
    // Back to the 0026 schema, as a database written by the release before this one.
    const conn = new DatabaseSync(join(dataDir, "mission.sqlite"));
    db = conn;
    conn.exec("pragma foreign_keys = ON");
    conn.exec(`drop trigger ws_plan_steps_execution_insert; drop trigger ws_plan_steps_execution_update; drop index ws_plan_steps_execution;
      drop table ws_creative; alter table ws_executions drop column creative; drop table ws_hops; drop table ws_handoffs; drop table ws_project_sessions; drop table ws_manual; drop table ozo_notices; drop table ozo_briefings; drop table ozo_briefing_settings; drop table agent_budget_holds; alter table ws_plan_steps drop column approved; alter table worker_leases drop column started_at;
      delete from schema_migrations where name in ('0027_plan_dispatch.sql', '0030_start_check_and_holds.sql', '0036_ozo_hops.sql', '0037_ozo_projects.sql', '0038_ozo_updates.sql', '0039_ozo_resume.sql', '0042_ozo_creative.sql');`);
    // Sys's incidents (0029) were not in that release either: their tables and the worker_logs index go too.
    conn.exec("pragma foreign_keys = OFF");
    for (const { name } of conn.prepare("select name from sqlite_schema where type = 'table' and name like 'sys\\_%' escape '\\'").all() as { name: string }[]) conn.exec(`drop table "${name}"`);
    conn.exec("drop index if exists worker_logs_at; delete from schema_migrations where name = '0029_sys_incidents.sql'; pragma foreign_keys = ON");
    // Viewer devices (0031) were not either.
    conn.exec("drop table viewer_devices; delete from schema_migrations where name = '0031_viewer_devices.sql'");
    // Nor were companion credentials and the host identity (0045).
    // 0046 added the work scope to them, so its tables go first.
    conn.exec("drop index ws_executions_ozo_proposal; alter table ws_executions drop column ozo_proposal; drop table ws_ozo_clarifications; drop table ws_ozo_tasks; drop table ws_ozo_proposals; delete from schema_migrations where name = '0047_ozo_approvals.sql'");
    conn.exec("drop table companion_work_executions; drop table companion_work_proposals; delete from schema_migrations where name = '0046_companion_work.sql'");
    conn.exec("drop table companion_credentials; drop table host_identity; delete from schema_migrations where name = '0045_companion_credentials.sql'");
    // The timeline indexes (0048) sit on tables that are dropped and rebuilt above, so they run again too.
    conn.exec("delete from schema_migrations where name = '0048_timeline_indexes.sql'");
    // Nor were Ozo Ask's tables (0049).
    // Nor were the Universe chat's tables (0050), which point at Ozo Ask's, so they go first.
    conn.exec("drop table ozo_talk_turns; drop table ozo_talk_messages; drop table ozo_talks; delete from schema_migrations where name = '0050_ozo_talk.sql'");
    conn.exec("drop table ozo_ask_items; drop table ozo_asks; delete from schema_migrations where name = '0049_ozo_ask.sql'");
    // Duplicate links: a legacy plan whose two parts point at the execution the approved plan's first part has, and a
    // part of another legacy plan pointing at it as well.
    const linked = conn.prepare("select execution_id from ws_plan_steps where execution_id is not null limit 1").get() as { execution_id: string };
    const owner = String((conn.prepare("select owner from ws_plans limit 1").get() as { owner: string }).owner);
    const chat = String((conn.prepare("select chat_id from ws_plans limit 1").get() as { chat_id: string }).chat_id);
    for (const id of ["legacy-a", "legacy-b"]) {
      conn.prepare("insert into ws_plans (id, owner, chat_id, objective, state, max_parallel, digest, notes, approved_by, approved_at, created_at, updated_at) values (?, ?, ?, 'FIXTURE legacy plan', 'finished', 1, 'legacy', '[]', 'operator@localhost', ?, ?, ?)").run(id, owner, chat, T0, T0, T0);
    }
    const step = conn.prepare("insert into ws_plan_steps (plan_id, idx, objective, author, reviewer, profile, repo, after, reasons, state, execution_id, outcome) values (?, ?, 'FIXTURE legacy part', 'claude_code', 'codex', 'read_only', 'exec-test', '[]', '[]', 'done', ?, 'accepted')");
    step.run("legacy-a", 0, linked.execution_id);
    step.run("legacy-a", 1, linked.execution_id);
    step.run("legacy-b", 0, linked.execution_id);
    const duplicates = () => Number((conn.prepare("select count(*) as n from ws_plan_steps where execution_id = ?").get(linked.execution_id) as { n: number }).n);
    assert.equal(duplicates(), 4);
    // The old 0027 refused to build over this (the RC3 review reproduced it):
    assert.throws(() => conn.exec("create unique index probe on ws_plan_steps (execution_id) where execution_id is not null"), /UNIQUE/);

    const before = snapshot(conn);
    const counts = Object.fromEntries([...before].map(([t, v]) => [t, v.rows.length]));
    for (const t of ["agent_tasks", "agent_reviews", "agent_budgets", "audit_log", "ws_chats", "ws_messages", "ws_memories", "ws_executions", "ws_plans", "ws_plan_steps", "worker_leases", "workers"]) {
      assert.ok((counts[t] ?? 0) > 0, `the fixture has rows in ${t}`);
    }

    // A failure part-way: 0027 applies, then 0030 meets a table in its way. The whole upgrade is one transaction, so the
    // database is left exactly at 0026.
    conn.exec("create table agent_budget_holds (blocker integer)");
    assert.throws(() => applyMigrations(conn), /already exists/);
    assert.deepEqual(reread(conn, before), new Map([...before].map(([t, v]) => [t, v.rows])), "nothing lost or changed");
    assert.deepEqual(conn.prepare("select name from schema_migrations where name >= '0027' order by name").all(), []);
    assert.equal(conn.prepare("select 1 from sqlite_schema where name like 'ws_plan_steps_execution%'").get(), undefined, "no trace of 0027 either");
    conn.exec("drop table agent_budget_holds");

    // The real upgrade.
    assert.deepEqual(applyMigrations(conn), UPGRADE);
    const after = reread(conn, before);
    const migrations = after.get("schema_migrations")!;
    after.delete("schema_migrations");
    assert.deepEqual(after, new Map([...before].filter(([t]) => t !== "schema_migrations").map(([t, v]) => [t, v.rows])), "every row and every value kept");
    assert.deepEqual(migrations.slice(0, before.get("schema_migrations")!.rows.length), before.get("schema_migrations")!.rows, "only the new migrations are recorded");
    assert.deepEqual(migrations.slice(before.get("schema_migrations")!.rows.length).map((r) => (r as { name: string }).name), UPGRADE);
    assert.equal(duplicates(), 4, "legacy duplicate links are kept as they were");
    // 0047 is additive: the executions that existed before it are all still there and none carries an approval link; the new tables start empty.
    assert.ok(Number((conn.prepare("select count(*) n from ws_executions").get() as { n: number }).n) > 0);
    assert.equal(Number((conn.prepare("select count(*) n from ws_executions where ozo_proposal is not null").get() as { n: number }).n), 0, "no earlier execution gains a link");
    for (const t of ["ws_ozo_proposals", "ws_ozo_tasks", "ws_ozo_clarifications"]) assert.equal(Number((conn.prepare(`select count(*) n from ${t}`).get() as { n: number }).n), 0, t);
    // New or changed links are guarded.
    assert.throws(() => step.run("legacy-b", 1, linked.execution_id), /UNIQUE constraint failed: ws_plan_steps.execution_id/);
    const other = conn.prepare("select plan_id, idx from ws_plan_steps where execution_id is null limit 1").get() as { plan_id: string; idx: number };
    assert.throws(() => conn.prepare("update ws_plan_steps set execution_id = ? where plan_id = ? and idx = ?").run(linked.execution_id, other.plan_id, other.idx), /UNIQUE constraint failed/);
    conn.prepare("update ws_plan_steps set outcome = outcome where execution_id = ?").run(linked.execution_id); // unrelated updates still work
    // The lease in progress at the upgrade counts as started, so it can finish; no other lease does.
    assert.deepEqual(conn.prepare("select lease_id, started_at = created_at as same from worker_leases where state = 'active'").all().map((r) => ({ ...r })), [{ lease_id: active.leaseId, same: 1 }]);
    assert.equal(Number((conn.prepare("select count(*) as n from worker_leases where state <> 'active' and started_at is not null").get() as { n: number }).n), 0);
    conn.close();

    // The host starts on the upgraded file and still shows the legacy plans.
    const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, now: () => clock.t, agentsLive: true, agentsWorkerLive: true, companionClearance: liftedForTests, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }] });
    try {
      assert.equal(Number((host.db.prepare("select count(*) as n from ws_plans where id like 'legacy-%'").get() as { n: number }).n), 2);
      assert.deepEqual(applyMigrations(host.db), [], "nothing left to apply");
    } finally {
      host.close();
    }
  } finally {
    if (db?.isOpen) db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
