/**
 * Acceptance: Time Machine scrubbing and replay are read-only.
 * The page loads the timeline and the Mission Log with GET, then moves a cursor.
 * Replay calls no handler, changes no row count, and leaves task and proposal states as they were.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { RequestSpec, Result } from "../business/live/types.ts";
import { initialPlayback, pause, play, scrub, setSpeed, tick } from "../timeline/playback.ts";
import { replayFrame } from "../timeline/replay.ts";
import type { TimelineEvent } from "../timeline/types.ts";
import { createMissionHost } from "./router.ts";

const NOW = Date.parse("2026-12-11T09:00:00.000Z");
const MIN = 60_000;
const read = (url: URL) => readFileSync(url, "utf8").replace(/\r\n/g, "\n");

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "replay-host-"));
  const spy = { home: 0, n8n: 0, global: 0 };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => { spy.global += 1; throw new Error("external call attempted"); }) as typeof fetch;
  const homeFetcher = async (_: RequestSpec): Promise<Result> => { spy.home += 1; return { ok: false, status: 0, ms: 1, error: "spy" } as never; };
  const n8nFetcher = async (_: RequestSpec): Promise<Result> => { spy.n8n += 1; return { ok: false, status: 0, ms: 1, error: "spy" } as never; };
  const password = "isolated-replay-test-pw";
  const host = createMissionHost({ dataDir: dir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 86_400_000, now: () => NOW, homeFetcher, n8nFetcher } as never);
  const calls: { phase: string; method: string; path: string }[] = [];
  let phase = "setup";
  const inner = host.handle.bind(host);
  host.handle = ((request: Request) => {
    calls.push({ phase, method: request.method, path: new URL(request.url).pathname });
    return inner(request);
  }) as typeof host.handle;
  const login = await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "operator@localhost", password }) }));
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET") => host.handle(new Request(`http://localhost${path}`, { method, headers: { cookie, "x-mc-request": "1" }, ...(method === "GET" ? {} : { body: "{}" }) }));
  const db = (host as unknown as { db: import("node:sqlite").DatabaseSync }).db;
  const counts = (): Record<string, number> => Object.fromEntries((db.prepare("select name from sqlite_schema where type = 'table' and name not like 'sqlite_%' order by name").all() as { name: string }[]).map(({ name }) => [name, Number((db.prepare(`select count(*) as n from "${name}"`).get() as { n: number }).n)]));
  const states = () => ({
    tasks: db.prepare("select id, state, started_at, finished_at from agent_tasks order by id").all(),
    approvals: db.prepare("select id, state, decided_at from agent_approvals order by id").all(),
    proposals: db.prepare("select id, state, claimed_at, execution_id, finished_at from ws_ozo_proposals order by id").all(),
  });
  return {
    host, db, call, counts, states, spy, calls,
    setPhase: (next: string) => { phase = next; },
    close: () => { globalThis.fetch = originalFetch; host.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

function seed(db: import("node:sqlite").DatabaseSync) {
  const t = NOW - 600 * MIN;
  db.prepare("insert into agents (id, template_id, name, status, policy, created_at, created_by) values ('claude','t','Claude','active','{}',0,'o')").run();
  db.prepare("insert into agent_tasks (id, agent_id, title, input, kind, priority, state, max_attempts, base_delay_ms, timeout_ms, run_after, budget_id, budget_request, route, started_at, finished_at, created_at, created_by) values ('t1','claude','Overnight job','in','k',5,'failed',1,1,1,0,'b','{}','r',?,?,?,'o')").run(t + MIN, t + 5 * MIN, t);
  db.prepare("insert into agent_tasks (id, agent_id, title, input, kind, priority, state, max_attempts, base_delay_ms, timeout_ms, run_after, budget_id, budget_request, route, started_at, finished_at, created_at, created_by) values ('t-run','claude','Still running','in','k',5,'running',1,1,1,0,'b','{}','r',?,null,?,'o')").run(t + 2 * MIN, t);
  db.prepare("insert into agent_approvals (id, task_id, action, digest, state, created_at, expires_at, decided_by, decided_at) values ('a1','t1','deploy','d','granted',?,?,'owner@localhost',?)").run(t + 2 * MIN, t + 60 * MIN, t + 3 * MIN);
  const owner = (db.prepare("select id from users where email = ?").get("operator@localhost") as { id: string }).id;
  db.prepare("insert into ws_chats (id, owner, title, created_at, updated_at) values ('c-replay', ?, 'Replay', ?, ?)").run(owner, NOW, NOW);
  db.prepare("insert into ws_ozo_proposals (id, owner, chat_id, project_id, project_name, repo, profile, creative_only, operation, source, executor, work_kind, action, text_sent, forwarded_execution_id, forwarded_content, original, forced, context_reply_id, context_project, context_tool, context_work_kind, policy_version, issued_at, expires_at, integrity, state) values ('prop-replay', ?, 'c-replay', null, 'Tolra', null, 'read_only', 0, 'note', 'form', null, null, 'create_task', 'a note', null, null, 'original note', null, null, null, null, null, 'v', ?, ?, 'fixture-integrity', 'open')").run(owner, NOW, NOW + 86_400_000);
}

describe("Time Machine replay is read-only", () => {
  it("scrubs and replays a loaded timeline without a further request or a changed row", async () => {
    const f = await setup();
    try {
      seed(f.db);
      const before = { counts: f.counts(), states: f.states() };
      assert.equal((before.states.tasks as { id: string; state: string }[]).find((t) => t.id === "t1")!.state, "failed");
      assert.equal((before.states.tasks as { id: string; state: string }[]).find((t) => t.id === "t-run")!.state, "running");
      assert.equal((before.states.proposals as { id: string; state: string; claimed_at: number | null; execution_id: string | null }[])[0]!.state, "open");
      assert.equal((before.states.proposals as { claimed_at: number | null }[])[0]!.claimed_at, null);
      assert.equal((before.states.proposals as { execution_id: string | null }[])[0]!.execution_id, null);

      f.setPhase("read");
      const timeline = await f.call("/api/v1/timeline");
      const log = await f.call(`/api/v1/mission-log?from=${NOW - 14 * 60 * MIN}&to=${NOW}`);
      assert.equal(timeline.status, 200);
      assert.equal(log.status, 200);
      const body = await timeline.json() as { replay: boolean; from: number; to: number; events: TimelineEvent[]; boundary: TimelineEvent[] };
      assert.equal(body.replay, true);
      const readCalls = f.calls.filter((c) => c.phase === "read");
      assert.deepEqual(readCalls.map((c) => c.method), ["GET", "GET"]);
      assert.deepEqual(readCalls.map((c) => c.path), ["/api/v1/timeline", "/api/v1/mission-log"]);

      f.setPhase("replay");
      const events = [...body.boundary, ...body.events];
      const started = events.find((e) => e.kind === "task.started" && e.source.id === "t1");
      const finished = events.find((e) => e.kind === "task.finished" && e.source.id === "t1");
      assert.ok(started && finished, "the seeded task is in the loaded timeline");
      let cursor = initialPlayback(body.from, body.to);
      cursor = play(cursor);
      for (let i = 0; i < 40; i++) cursor = tick(cursor, 100);
      cursor = scrub(cursor, started!.at + 1);
      cursor = setSpeed(cursor, 3600);
      cursor = play(cursor);
      cursor = tick(cursor, 1000);
      cursor = pause(cursor);
      cursor = scrub(cursor, body.from - 1000);
      assert.equal(cursor.cursor, body.from);
      assert.equal(cursor.playing, false);
      cursor = scrub(cursor, body.to + 1000);
      assert.equal(cursor.cursor, body.to);
      const frame = replayFrame(events, started!.at + 1);
      const open = frame.agents.flatMap((a) => a.open);
      const known = new Set(events.map((e) => `${e.source.table}:${e.source.id}`));
      assert.ok(open.some((item) => item.sourceTable === "agent_tasks" && item.sourceId === "t1"));
      for (const item of open) assert.ok(known.has(`${item.sourceTable}:${item.sourceId}`), `${item.sourceTable}:${item.sourceId}`);
      for (const item of frame.unknownStart) assert.ok(known.has(`${item.kind}:${item.subjectId}`) || events.some((e) => e.subject.id === item.subjectId));

      assert.deepEqual(f.calls.filter((c) => c.phase === "replay"), []);
      assert.deepEqual(f.spy, { home: 0, n8n: 0, global: 0 });
      assert.deepEqual(f.counts(), before.counts);
      assert.deepEqual(f.states(), before.states);
      for (const table of ["agent_tasks", "agent_approvals", "ws_ozo_proposals", "ws_executions", "worker_leases", "agent_runs"]) {
        assert.equal(f.counts()[table], before.counts[table], table);
      }
    } finally { f.close(); }
  });

  it("keeps playback, scrub and replay off the network in the page source", () => {
    const page = read(new URL("../../../components/mission/timeline-page.tsx", import.meta.url));
    const playback = read(new URL("../timeline/playback.ts", import.meta.url));
    const replay = read(new URL("../timeline/replay.ts", import.meta.url));
    const effect = page.slice(page.indexOf("// Playback:"), page.indexOf("const ready"));
    assert.match(effect, /setInterval\(\(\) => setPlaybackState\(\(s\) => tick\(s, 100\)\), 100\)/);
    assert.equal(effect.includes("fetch"), false);
    assert.match(page, /onScrub=\{\(ms\) => setPlayback\(\(s\) => scrub\(s, ms\)\)\}/);
    assert.match(page, /replayFrame\(\[\.\.\.data\.boundary, \.\.\.data\.events\], cursor\)/);
    assert.equal((page.match(/fetch\(/g) ?? []).length, 2);
    assert.match(page, /get\(`\/api\/v1\/timeline\?/);
    assert.match(page, /fetch\(`\/api\/v1\/mission-log\?/);
    for (const [name, src] of [["page", page], ["playback", playback], ["replay", replay]] as const) {
      assert.equal(/\bPOST\b|\bPUT\b|\bPATCH\b|\bDELETE\b/.test(src), false, name);
    }
    for (const src of [playback, replay]) assert.equal(/\bfetch\s*\(|XMLHttpRequest/.test(src), false);
  });
});
