import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { RequestSpec, Result } from "../business/live/types.ts";
import { createMissionHost } from "./router.ts";

const NOW = Date.parse("2026-12-11T09:00:00.000Z");
const MIN = 60_000;

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "timeline-host-"));
  const spy = { home: 0, n8n: 0, global: 0 };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => { spy.global += 1; throw new Error("external call attempted"); }) as typeof fetch;
  const homeFetcher = async (_: RequestSpec): Promise<Result> => { spy.home += 1; return { ok: false, status: 0, ms: 1, error: "spy" } as never; };
  const n8nFetcher = async (_: RequestSpec): Promise<Result> => { spy.n8n += 1; return { ok: false, status: 0, ms: 1, error: "spy" } as never; };
  const password = "isolated-timeline-test-pw";
  const host = createMissionHost({ dataDir: dir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 86_400_000, now: () => NOW, homeFetcher, n8nFetcher } as never);
  const login = await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "operator@localhost", password }) }));
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", withCookie: string | null = cookie) => host.handle(new Request(`http://localhost${path}`, { method, headers: withCookie ? { cookie: withCookie, "x-mc-request": "1" } : {}, ...(method === "GET" ? {} : { body: "{}" }) }));
  const viewerCookie = async () => {
    const created = await host.handle(new Request("http://localhost/api/v1/admin/viewers", { method: "POST", headers: { cookie, "x-mc-request": "1" }, body: JSON.stringify({ email: "viewer@localhost", password: "isolated-viewer-test-pw" }) }));
    assert.equal(created.status, 200);
    const vl = await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "viewer@localhost", password: "isolated-viewer-test-pw" }) }));
    return vl.headers.get("set-cookie")!.split(";")[0]!;
  };
  const db = (host as unknown as { db: import("node:sqlite").DatabaseSync }).db;
  const counts = (): Record<string, number> => Object.fromEntries((db.prepare("select name from sqlite_schema where type = 'table' and name not like 'sqlite_%' order by name").all() as { name: string }[]).map(({ name }) => [name, Number((db.prepare(`select count(*) as n from "${name}"`).get() as { n: number }).n)]));
  return { host, db, call, viewerCookie, counts, spy, close: () => { globalThis.fetch = originalFetch; host.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const seed = (db: import("node:sqlite").DatabaseSync) => {
  const t = NOW - 600 * MIN;
  db.prepare("insert into agents (id, template_id, name, status, policy, created_at, created_by) values ('claude','t','Claude','active','{}',0,'o')").run();
  db.prepare("insert into agent_tasks (id, agent_id, title, input, kind, priority, state, max_attempts, base_delay_ms, timeout_ms, run_after, budget_id, budget_request, route, started_at, finished_at, created_at, created_by) values ('t1','claude','Overnight job','in','k',5,'failed',1,1,1,0,'b','{}','r',?,?,?,'o')").run(t + MIN, t + 5 * MIN, t);
  db.prepare("insert into agent_approvals (id, task_id, action, digest, state, created_at, expires_at, decided_by, decided_at) values ('a1','t1','deploy','d','granted',?,?,'owner@localhost',?)").run(t + 2 * MIN, t + 60 * MIN, t + 3 * MIN);
  db.prepare("insert into audit_log (at, actor, action, detail) values (?, 'operator@localhost', 'Signed in', 'x')").run(t + 4 * MIN);
};

describe("GET /api/v1/timeline and /api/v1/mission-log", () => {
  it("serves the default last-night range, labelled as replay, with the failure and the approval in the log", async () => {
    const f = await setup();
    try {
      seed(f.db);
      const body = (await (await f.call("/api/v1/timeline")).json()) as any;
      assert.equal(body.replay, true);
      assert.equal(new Date(body.from).toISOString(), "2026-12-10T18:00:00.000Z");
      assert.equal(new Date(body.to).toISOString(), "2026-12-11T08:00:00.000Z");
      assert.ok(body.events.some((e: any) => e.kind === "task.finished" && e.outcome === "failed" && e.confidence === "recorded"));
      const log = ((await (await f.call(`/api/v1/mission-log?from=${NOW - 14 * 60 * MIN}&to=${NOW}`)).json()) as any).log;
      assert.equal(log.failures.length, 1);
      assert.equal(log.approvals.given.length, 1);
      assert.equal(log.nothingNotable, false);
      const iso = (await (await f.call("/api/v1/timeline?from=2026-12-10T18:00:00Z&to=2026-12-11T08:00:00Z&kinds=task.finished&actors=claude")).json()) as any;
      assert.deepEqual(iso.events.map((e: any) => e.kind), ["task.finished"]);
    } finally { f.close(); }
  });
  it("is operator only (404 for a viewer and for no session), GET only, and validates its query", async () => {
    const f = await setup();
    try {
      const viewer = await f.viewerCookie();
      assert.equal((await f.call("/api/v1/timeline", "GET", viewer)).status, 404);
      assert.equal((await f.call("/api/v1/mission-log", "GET", viewer)).status, 404);
      assert.equal((await f.call("/api/v1/timeline", "GET", null)).status, 404);
      for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
        assert.equal((await f.call("/api/v1/timeline", m)).status, 405, m);
        assert.equal((await f.call("/api/v1/mission-log", m)).status, 405, m);
      }
      assert.equal((await f.call("/api/v1/timeline?limit=5001")).status, 400);
      assert.equal((await f.call("/api/v1/timeline?from=abc")).status, 400);
      assert.equal((await f.call("/api/v1/timeline?bogus=1")).status, 400);
      assert.equal((await f.call("/api/v1/timeline?from=10&to=5")).status, 400);
      assert.equal((await f.call(`/api/v1/timeline?from=0&to=${40 * 86_400_000}`)).status, 400);
    } finally { f.close(); }
  });
  it("RUNTIME REGRESSION: reading and replaying create zero executions, approvals, jobs, notifications, audit rows or external calls", async () => {
    const f = await setup();
    try {
      seed(f.db);
      const before = f.counts();
      for (const path of ["/api/v1/timeline", "/api/v1/mission-log", `/api/v1/timeline?from=${NOW - 86_400_000}&to=${NOW}&limit=5`, `/api/v1/mission-log?from=${NOW - 86_400_000}&to=${NOW}`]) assert.equal((await f.call(path)).status, 200, path);
      // Playback is a cursor over these answers, so replaying is reading again, as many times as the page likes.
      for (let i = 0; i < 20; i++) await f.call(`/api/v1/timeline?from=${NOW - 86_400_000}&to=${NOW}`);
      for (const m of ["POST", "PUT", "PATCH", "DELETE"]) { await f.call("/api/v1/timeline", m); await f.call("/api/v1/mission-log", m); }
      assert.deepEqual(f.counts(), before, "no table gained or lost a row");
      for (const table of ["agent_tasks", "agent_approvals", "platform_approvals", "worker_leases", "ws_executions", "ws_ozo_proposals", "platform_notifications", "agent_runs", "audit_log"]) assert.equal(f.counts()[table], before[table], table);
      assert.deepEqual(f.spy, { home: 0, n8n: 0, global: 0 }, "no external call");
    } finally { f.close(); }
  });
});
