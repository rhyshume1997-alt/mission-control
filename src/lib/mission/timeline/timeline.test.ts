import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { applyMigrations } from "../host/db.ts";
import { CLASSIFICATIONS } from "../sys/rules.ts";
import { formatLondon } from "./display.ts";
import { buildMissionLog, readMissionLog } from "./mission-log.ts";
import { initialPlayback, pause, play, scrub, setSpeed, tick } from "./playback.ts";
import { lastNightRange } from "./range.ts";
import { readTimeline } from "./reader.ts";
import { replayFrame } from "./replay.ts";
import { BOUNDARY_PROBES, PROBES, boundaryParams } from "./sources.ts";
import { KIND_GROUPS } from "./kinds.ts";
import type { ReadDb, TimelineEvent, TimelineQuery } from "./types.ts";

const T = Date.parse("2026-12-10T20:00:00Z");
const MIN = 60_000;
function freshDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  applyMigrations(db);
  return db;
}
const task = (db: DatabaseSync, id: string, agent: string, state: string, created: number, started: number | null, finished: number | null) =>
  db.prepare("insert into agent_tasks (id, agent_id, title, input, kind, priority, state, max_attempts, base_delay_ms, timeout_ms, run_after, budget_id, budget_request, route, started_at, finished_at, created_at, created_by) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, agent, `Title ${id}`, "SECRET INPUT", "k", 5, state, 1, 1, 1, 0, "b", "{}", "r", started, finished, created, "owner@example.test");
const audit = (db: DatabaseSync, at: number, actor = "owner@example.test") => db.prepare("insert into audit_log (at, actor, action, detail) values (?,?,?,?)").run(at, actor, "Did a thing", "detail");
const q = (over: Partial<TimelineQuery> = {}): TimelineQuery => ({ from: T - 10 * 60 * MIN, to: T + 10 * 60 * MIN, role: "operator", now: T, ...over });

describe("normaliser", () => {
  it("emits start and end for a task with both, and nothing in between", () => {
    const db = freshDb();
    task(db, "t1", "claude", "succeeded", T - 30 * MIN, T - 20 * MIN, T - 10 * MIN);
    const events = readTimeline(db, q()).events.filter((e) => e.source.id === "t1");
    assert.deepEqual(events.map((e) => e.kind), ["task.created", "task.started", "task.finished"]);
    const [, s, f] = events as [TimelineEvent, TimelineEvent, TimelineEvent];
    assert.deepEqual(s.span, { role: "start", other: "recorded", otherAt: T - 10 * MIN });
    assert.deepEqual(f.span, { role: "end", other: "recorded", otherAt: T - 20 * MIN });
    assert.equal(f.confidence, "recorded");
    assert.deepEqual(f.actor, { type: "agent", id: "claude" });
    assert.deepEqual(f.source, { table: "agent_tasks", id: "t1" });
    assert.ok(!JSON.stringify(events).includes("SECRET INPUT"), "task input never leaves the database");
  });
  it("never fills a gap: a start with no end stays one event marked unknown", () => {
    const db = freshDb();
    task(db, "run", "claude", "running", T - 30 * MIN, T - 20 * MIN, null);
    task(db, "lost", "codex", "failed", T - 30 * MIN, null, T - 5 * MIN);
    task(db, "cx", "codex", "cancelled", T - 30 * MIN, null, T - 4 * MIN);
    const ev = readTimeline(db, q()).events;
    const run = ev.filter((e) => e.source.id === "run");
    assert.deepEqual(run.map((e) => e.kind), ["task.created", "task.started"]);
    assert.deepEqual(run[1]!.span, { role: "start", other: "unknown", otherAt: null });
    const lost = ev.filter((e) => e.source.id === "lost" && e.kind === "task.finished");
    assert.deepEqual(lost[0]!.span, { role: "end", other: "unknown", otherAt: null });
    assert.equal(ev.filter((e) => e.source.id === "lost" && e.kind === "task.started").length, 0, "no start is invented");
    assert.equal(ev.find((e) => e.source.id === "cx" && e.kind === "task.finished")!.span.other, "none", "a task cancelled before it started has no missing start");
  });
  it("keeps when it happened apart from when Mission Control recorded it", () => {
    const db = freshDb();
    db.prepare("insert into platform_events (id, workspace, type, source, severity, observed_at, received_at, correlation_id, dedup_key, payload_version, payload) values ('p1','home','sensor.lost','ha','warning',?,?,'c','d',1,'{}')").run(T - 40 * MIN, T - 10 * MIN);
    audit(db, T - 5 * MIN);
    const ev = readTimeline(db, q()).events;
    const p = ev.find((e) => e.kind === "platform.event")!;
    assert.equal(p.occurredAt, T - 40 * MIN);
    assert.equal(p.at, p.occurredAt);
    assert.equal(p.recordedAt, T - 10 * MIN);
    assert.equal(ev.find((e) => e.kind === "audit.action")!.recordedAt, null, "a source with one timestamp does not pretend to have two");
  });
  it("reads every kind of source and links each event to its record", () => {
    const db = freshDb();
    task(db, "t1", "claude", "succeeded", T - 30 * MIN, T - 29 * MIN, T - 28 * MIN);
    db.prepare("insert into agent_approvals (id, task_id, action, digest, state, created_at, expires_at, decided_by, decided_at) values ('a1','t1','deploy','d','denied',?,?,?,?)").run(T - 27 * MIN, T, "owner@example.test", T - 26 * MIN);
    db.prepare("insert into agent_reviews (id, root_task_id, current_task_id, phase, max_revisions, author_route, brief, state, created_by, created_at, updated_at) values ('r1','t1','t1','review',1,'claude','b','owner_rejected','o',?,?)").run(T - 25 * MIN, T - 24 * MIN);
    db.prepare("insert into workers (id, name, salt, secret_hash, created_at, created_by) values ('w1','Desktop','s','h',0,'o')").run();
    db.prepare("insert into worker_leases (lease_id, task_id, attempt, worker_id, token_hash, executor, state, expires_at, deadline, created_at, ended_at, end_reason, max_log_bytes) values ('l1','t1',1,'w1','t','codex','expired',0,0,?,?,'timeout',100)").run(T - 23 * MIN, T - 22 * MIN);
    db.prepare("insert into network_outages (source, target, kind, started, ended) values ('lenovo','1.1.1.1','ping',?,?)").run(T - 21 * MIN, null);
    db.prepare("insert into resilience_backups (id, at, bytes, sha256, encrypted, file, created_by, verified_at, verify_ok) values ('b1',?,10,'x',1,'f','o@x.test',?,0)").run(T - 20 * MIN, T - 19 * MIN);
    db.prepare("insert into sys_incidents (id, fingerprint, rule_id, rule_version, ruleset, severity, classification, title, subject, summary, evidence, action, state, occurrences, first_seen, last_seen, active, updated_at) values ('s1','f','r',1,'1','high',?,'Odd port','x','s','e','a','open',1,?,?,1,?)").run(CLASSIFICATIONS[1], T - 18 * MIN, T - 18 * MIN, T - 18 * MIN);
    db.prepare("insert into commissioning_events (at, kind, detail) values (?, 'stop_drill', '{}')").run(T - 17 * MIN);
    db.prepare("insert into hardware_events (collector, at, kind, resource, until, epoch) values ('c1',?,'gap','gpu0',0,1)").run(T - 16 * MIN);
    const r = readTimeline(db, q());
    const kinds = new Set(r.events.map((e) => e.kind));
    for (const k of ["approval.decided", "review.concluded", "lease.ended", "network.outage_started", "backup.verified", "security.incident_opened", "commissioning.event", "hardware.event"]) assert.ok(kinds.has(k), k);
    assert.equal(r.events.find((e) => e.kind === "approval.decided")!.outcome, "failed");
    assert.equal(r.events.find((e) => e.kind === "network.outage_started")!.span.other, "unknown");
    assert.ok(r.events.every((e) => e.source.table && e.source.id));
    assert.ok(r.sources.every((s) => s.state === "read"));
    const log = buildMissionLog(r);
    assert.equal(log.approvals.refused.length, 1);
    assert.equal(log.backups.failed.length, 1);
    assert.equal(log.security.length, 1);
    assert.equal(log.failures.some((i) => i.kind === "lease.ended"), true);
    assert.equal(log.completedTasks.count, 1);
    assert.equal(log.nothingNotable, false);
  });
  it("filters by kind and actor, and sorts by time", () => {
    const db = freshDb();
    task(db, "t1", "claude", "succeeded", T - 30 * MIN, T - 29 * MIN, T - 28 * MIN);
    task(db, "t2", "codex", "failed", T - 27 * MIN, T - 26 * MIN, T - 25 * MIN);
    audit(db, T - 24 * MIN);
    const all = readTimeline(db, q()).events;
    assert.deepEqual(all.map((e) => e.at), [...all.map((e) => e.at)].sort((a, b) => a - b));
    assert.deepEqual(readTimeline(db, q({ kinds: ["task.finished"] })).events.map((e) => e.source.id), ["t1", "t2"]);
    assert.deepEqual(readTimeline(db, q({ actors: ["codex"] })).events.every((e) => e.actor.id === "codex"), true);
    assert.deepEqual(readTimeline(db, q({ actors: ["owner:owner@example.test"] })).events.map((e) => e.kind), ["audit.action"]);
  });
});

describe("limit", () => {
  it("returns the earliest events up to the limit and says it was cut", () => {
    const db = freshDb();
    for (let i = 0; i < 30; i++) audit(db, T - 100 * MIN + i * MIN);
    const r = readTimeline(db, q({ limit: 10 }));
    assert.equal(r.events.length, 10);
    assert.equal(r.truncated, true);
    assert.equal(r.truncatedAfter, r.events[9]!.at);
    assert.equal(readTimeline(db, q({ limit: 30 })).truncated, false);
    assert.equal(readTimeline(db, q({ limit: 99_999 })).limit, 5000, "never above 5000");
  });
});

describe("actor filter and the limit", () => {
  it("finds the requested actor even when more than the limit of other rows come first", () => {
    const db = freshDb();
    for (let i = 0; i < 30; i++) audit(db, T - 100 * MIN + i * MIN, "busy@example.test");
    audit(db, T - 10 * MIN, "late@example.test");
    const r = readTimeline(db, q({ actors: ["late@example.test"], limit: 5 }));
    assert.deepEqual(r.events.map((e) => e.actor.id), ["late@example.test"]);
    assert.equal(r.truncated, false);
    const many = readTimeline(db, q({ actors: ["busy@example.test"], limit: 5 }));
    assert.equal(many.events.length, 5);
    assert.equal(many.truncated, true, "truncated reflects the matching rows");
  });
});

describe("access", () => {
  it("withholds every source from a viewer, names them, and says nothing happened only to an operator who could read", () => {
    const db = freshDb();
    audit(db, T);
    const viewer = readTimeline(db, q({ role: "viewer" }));
    assert.equal(viewer.events.length, 0);
    assert.ok(viewer.sources.every((s) => s.state === "withheld"));
    assert.equal(buildMissionLog(viewer).nothingNotable, false);
    assert.equal(readTimeline(db, q()).events.length, 1);
  });
});

describe("nothing notable", () => {
  it("is said only when every source was readable for the whole range", () => {
    const db = freshDb();
    task(db, "t1", "claude", "succeeded", T - 30 * MIN, T - 29 * MIN, T - 28 * MIN);
    const clean = readMissionLog(db, q());
    assert.equal(clean.nothingNotable, true);
    assert.match(clean.headline, /^Nothing notable/);
    assert.equal(clean.completedTasks.count, 1, "routine successes are counted, not listed");
    db.exec("drop table sys_incidents");
    const blind = readMissionLog(db, q());
    assert.equal(blind.nothingNotable, false);
    assert.deepEqual(blind.unreadable.map((u) => u.id), ["security"]);
    assert.doesNotMatch(blind.headline, /^Nothing notable\./);
  });
  it("is not said when the limit cut the range or the host has already trimmed a source", () => {
    const db = freshDb();
    for (let i = 0; i < 5; i++) audit(db, T - 50 * MIN + i);
    const cut = buildMissionLog(readTimeline(db, q({ limit: 2 })));
    assert.equal(cut.nothingNotable, false);
    assert.equal(cut.truncated, true);
    const old = readMissionLog(db, q({ from: T - 60 * 86_400_000, to: T }));
    assert.deepEqual(old.partial.map((p) => p.id), ["platform"], "platform events are kept for 30 days only");
    assert.equal(old.nothingNotable, false);
  });
});

describe("retention is never a false clean bill", () => {
  const DAY = 86_400_000;
  const old = (days: number) => q({ from: T - days * DAY, to: T });
  it("network outages and hardware events: a range older than the kept window is partial; inside it is read", () => {
    const db = freshDb();
    for (const days of [100, 200]) {
      const r = readTimeline(db, old(days));
      for (const id of ["network", "hardware"]) assert.equal(r.sources.find((s) => s.id === id)!.state, "partial", id + days);
      assert.equal(buildMissionLog(r).nothingNotable, false);
    }
    const ok = readTimeline(db, old(80));
    for (const id of ["network", "hardware"]) assert.equal(ok.sources.find((s) => s.id === id)!.state, "read", id);
    // The window follows the owner's network policy and the host's hardware limits.
    db.prepare("insert into network_policy (singleton, settings) values (1, ?)").run(JSON.stringify({ summaryDays: 7 }));
    assert.equal(readTimeline(db, old(10)).sources.find((s) => s.id === "network")!.state, "partial");
    assert.equal(readTimeline(db, { ...old(10), retention: { hardwareRetentionMs: 3 * DAY } }).sources.find((s) => s.id === "hardware")!.state, "partial");
  });
  it("a full outage or hardware-event table has lost its oldest rows, so a range before the oldest row is partial", () => {
    const db = freshDb();
    for (let i = 0; i < 1000; i++) db.prepare("insert into network_outages (source, target, kind, started, ended) values ('s','t','k',?,?)").run(T - 5 * DAY + i, T - 5 * DAY + i + 1);
    assert.equal(readTimeline(db, old(30)).sources.find((s) => s.id === "network")!.state, "partial");
    assert.equal(readTimeline(db, q({ from: T - 4 * DAY, to: T })).sources.find((s) => s.id === "network")!.state, "read");
  });
  it("Sys incidents: partial only once the resolved-incident cap has been reached, and only before the oldest one kept", () => {
    const db = freshDb();
    const add = db.prepare("insert into sys_incidents (id, fingerprint, rule_id, rule_version, ruleset, severity, classification, title, subject, summary, evidence, action, state, occurrences, first_seen, last_seen, active, updated_at) values (?,?,?,1,'1','low',?,'t','x','s','e','a','resolved',1,?,?,0,?)");
    for (let i = 0; i < 1999; i++) add.run("s" + i, "f" + i, "r", CLASSIFICATIONS[1], T - 5 * DAY + i, T - 5 * DAY + i, T);
    assert.equal(readTimeline(db, old(30)).sources.find((s) => s.id === "security")!.state, "read", "below the cap nothing has been deleted");
    add.run("s2000", "f2000", "r", CLASSIFICATIONS[1], T - 5 * DAY + 2000, T - 5 * DAY + 2000, T);
    const full = readTimeline(db, old(30));
    assert.equal(full.sources.find((s) => s.id === "security")!.state, "partial");
    assert.equal(buildMissionLog(full).nothingNotable, false);
    assert.equal(readTimeline(db, q({ from: T - 4 * DAY, to: T })).sources.find((s) => s.id === "security")!.state, "read");
  });
});

describe("filters are shown honestly", () => {
  it("a source the kind filter leaves out is Excluded by filter, not read", () => {
    const db = freshDb();
    const r = readTimeline(db, q({ kinds: ["task.finished"] }));
    assert.equal(r.sources.find((s) => s.id === "tasks")!.state, "read");
    const audit = r.sources.find((s) => s.id === "audit")!;
    assert.equal(audit.state, "excluded");
    assert.equal(audit.reason, "Excluded by filter.");
  });
});

describe("mission log routine count", () => {
  it("counts only the events that were collapsed, not the listed ones", () => {
    const db = freshDb();
    task(db, "ok1", "claude", "succeeded", T - 30 * MIN, T - 29 * MIN, T - 28 * MIN);
    task(db, "bad", "claude", "failed", T - 27 * MIN, T - 26 * MIN, T - 25 * MIN);
    const r = readTimeline(db, q());
    const log = buildMissionLog(r);
    assert.equal(r.events.length, 6);
    assert.equal(log.failures.length, 1);
    assert.equal(log.routine.events, 5, "six events, one of them listed as a failure");
  });
});

describe("read only and privacy", () => {
  it("runs select statements only, never touches Ozo's approvals or questions, and never selects free text", () => {
    const db = freshDb();
    task(db, "t1", "claude", "succeeded", T - 30 * MIN, T - 29 * MIN, T - 28 * MIN);
    const seen: string[] = [];
    const spy: ReadDb = { prepare: (sql) => { seen.push(sql); assert.match(sql.trim(), /^select /i, sql); return db.prepare(sql) as never; } };
    readTimeline(spy, q());
    readMissionLog(spy, q());
    assert.ok(seen.length > 20);
    const joined = seen.join("\n");
    assert.doesNotMatch(joined, /ws_ozo|original|forwarded_content|\binput\b|\boutput\b|payload|objective/);
  });
  it("every probe is a bounded range read on an index, never a table scan", () => {
    const db = freshDb();
    for (const p of PROBES) {
      const plan = db.prepare(`explain query plan ${p.sql}`).all(0, 1, 5, 0) as { detail: string }[];
      const scans = plan.filter((r) => /^SCAN /.test(r.detail) && !/USING (COVERING )?INDEX/.test(r.detail));
      assert.deepEqual(scans, [], `${p.kind}: ${plan.map((r) => r.detail).join(" | ")}`);
      assert.match(p.sql, /limit \? offset \?/);
    }
    for (const [i, p] of BOUNDARY_PROBES.entries()) {
      const plan = db.prepare(`explain query plan ${p.sql}`).all(...boundaryParams(100, 5)[i]!) as { detail: string }[];
      assert.deepEqual(plan.filter((r) => /^SCAN /.test(r.detail) && !/USING (COVERING )?INDEX/.test(r.detail)), [], `boundary ${i}: ${plan.map((r) => r.detail).join(" | ")}`);
    }
  });
});

describe("Europe/London and the clock changes", () => {
  it("spring: the night of 28 to 29 March 2026 is 13 hours, 18:00 GMT to 08:00 BST", () => {
    const r = lastNightRange(Date.parse("2026-03-29T12:00:00Z"));
    assert.equal(new Date(r.from).toISOString(), "2026-03-28T18:00:00.000Z");
    assert.equal(new Date(r.to).toISOString(), "2026-03-29T07:00:00.000Z");
    assert.equal((r.to - r.from) / 3_600_000, 13);
  });
  it("autumn: the night of 24 to 25 October 2026 is 15 hours, 18:00 BST to 08:00 GMT", () => {
    const r = lastNightRange(Date.parse("2026-10-25T12:00:00Z"));
    assert.equal(new Date(r.from).toISOString(), "2026-10-24T17:00:00.000Z");
    assert.equal(new Date(r.to).toISOString(), "2026-10-25T08:00:00.000Z");
    assert.equal((r.to - r.from) / 3_600_000, 15);
  });
  it("ordinary winter and summer nights, and before 08:00 the previous night is used", () => {
    const w = lastNightRange(Date.parse("2026-12-11T09:00:00Z"));
    assert.deepEqual([new Date(w.from).toISOString(), new Date(w.to).toISOString()], ["2026-12-10T18:00:00.000Z", "2026-12-11T08:00:00.000Z"]);
    const s = lastNightRange(Date.parse("2026-07-01T05:00:00Z")); // 06:00 BST, before 08:00
    assert.deepEqual([new Date(s.from).toISOString(), new Date(s.to).toISOString()], ["2026-06-29T17:00:00.000Z", "2026-06-30T07:00:00.000Z"]);
  });
  it("the repeated hour in October: two records at 01:30 London are two moments, in order, told apart on screen", () => {
    const db = freshDb();
    const bst = Date.parse("2026-10-25T00:30:00Z"); // 01:30 BST
    const gmt = Date.parse("2026-10-25T01:30:00Z"); // 01:30 GMT, an hour later
    audit(db, gmt, "second@example.test");
    audit(db, bst, "first@example.test");
    const ev = readTimeline(db, { from: bst - 3_600_000, to: gmt + 3_600_000, role: "operator", now: gmt }).events;
    assert.deepEqual(ev.map((e) => e.actor.id), ["first@example.test", "second@example.test"]);
    assert.equal(ev[1]!.at - ev[0]!.at, 3_600_000);
    assert.match(formatLondon(bst), /01:30:00 BST/);
    assert.match(formatLondon(gmt), /01:30:00 GMT/);
    assert.notEqual(formatLondon(bst), formatLondon(gmt));
  });
  it("the skipped hour in March: the range is compared in UTC, so nothing is lost or doubled across 01:00 GMT", () => {
    const db = freshDb();
    const before = Date.parse("2026-03-29T00:59:59Z");
    const after = Date.parse("2026-03-29T01:00:00Z"); // 02:00 BST
    audit(db, before);
    audit(db, after);
    const ev = readTimeline(db, { from: before, to: after, role: "operator", now: after }).events;
    assert.equal(ev.length, 2);
    assert.match(formatLondon(before), /00:59:59 GMT/);
    assert.match(formatLondon(after), /02:00:00 BST/);
  });
});

describe("replayFrame", () => {
  const events = (db: DatabaseSync) => readTimeline(db, q()).events;
  it("reports which agents had an open task, lease or review at t, and marks unknown ends", () => {
    const db = freshDb();
    task(db, "t1", "claude", "succeeded", T - 90 * MIN, T - 60 * MIN, T - 30 * MIN);
    task(db, "t2", "codex", "running", T - 90 * MIN, T - 50 * MIN, null);
    db.prepare("insert into agent_reviews (id, root_task_id, current_task_id, phase, max_revisions, author_route, brief, state, created_by, created_at, updated_at) values ('r1','t1','t1','review',1,'claude','b','accepted','o',?,?)").run(T - 45 * MIN, T - 40 * MIN);
    const ev = events(db);
    const at = (m: number) => replayFrame(ev, T - m * MIN);
    assert.deepEqual(at(70).agents, [], "nothing had started 70 minutes before");
    const f = at(55);
    assert.deepEqual(f.agents.map((a) => [a.agentId, a.open.map((o) => o.kind)]), [["claude", ["task"]]]);
    const g = at(42);
    assert.deepEqual(g.agents.map((a) => [a.agentId, a.open.map((o) => o.kind).sort()]), [["claude", ["review", "task"]], ["codex", ["task"]]]);
    assert.equal(g.agents[1]!.open[0]!.endKnown, false);
    assert.deepEqual(at(35).agents.map((a) => [a.agentId, a.open.map((o) => o.kind)]), [["claude", ["task"]], ["codex", ["task"]]]);
    assert.deepEqual(at(20).agents.map((a) => [a.agentId, a.open[0]!.endKnown]), [["codex", false]]);
  });
  it("works when the window cut off the start, using the end event's recorded other half, and never invents an unrecorded start", () => {
    const db = freshDb();
    task(db, "t1", "claude", "succeeded", T - 300 * MIN, T - 200 * MIN, T - 30 * MIN);
    task(db, "lost", "codex", "failed", T - 300 * MIN, null, T - 30 * MIN);
    const ev = readTimeline(db, q({ kinds: ["task.finished"] })).events;
    assert.deepEqual(replayFrame(ev, T - 100 * MIN).agents.map((a) => a.agentId), ["claude"]);
    const f = replayFrame(ev, T - 100 * MIN);
    assert.deepEqual(f.unknownStart.map((u) => u.agentId), ["codex"]);
    assert.equal(f.agents.some((a) => a.agentId === "codex"), false);
    task(db, "cx", "codex", "cancelled", T - 300 * MIN, null, T - 30 * MIN);
    const g = replayFrame(readTimeline(db, q({ kinds: ["task.finished"] })).events, T - 100 * MIN);
    assert.equal(g.unknownStart.length, 1, "a task cancelled before it began is not an unknown start");
  });
});

describe("filter groups", () => {
  it("cover every kind a probe can produce exactly once", () => {
    const grouped = KIND_GROUPS.flatMap((g) => g.kinds).sort();
    assert.deepEqual(grouped, [...new Set(PROBES.map((p) => p.kind))].sort());
  });
});

describe("replay at the range boundary", () => {
  it("shows activities that began before the range and were open at its start, from real rows, without adding range events", () => {
    const db = freshDb();
    db.prepare("insert into workers (id, name, salt, secret_hash, created_at, created_by) values ('w1','Desktop','s','h',0,'o')").run();
    task(db, "span", "claude", "succeeded", T - 500 * MIN, T - 400 * MIN, T + 400 * MIN); // starts before, ends after the range
    task(db, "open", "codex", "running", T - 500 * MIN, T - 300 * MIN, null); // never ended
    db.prepare("insert into worker_leases (lease_id, task_id, attempt, worker_id, token_hash, executor, state, expires_at, deadline, created_at, max_log_bytes) values ('l1','open',1,'w1','t','codex','active',0,0,?,100)").run(T - 300 * MIN);
    const r = readTimeline(db, q({ from: T - 10 * MIN, to: T + 10 * MIN }));
    assert.equal(r.events.filter((e) => e.source.id === "span").length, 0, "nothing of it happened inside the range");
    assert.deepEqual(r.boundary.map((e) => e.id).sort(), ["agent_tasks:open:started_at", "agent_tasks:span:started_at", "worker_leases:l1:created_at"]);
    assert.ok(r.boundary.every((e) => e.at < r.from && e.confidence === "recorded" && e.source.id));
    const frame = replayFrame([...r.boundary, ...r.events], T);
    assert.deepEqual(frame.agents.map((a) => [a.agentId, a.open.map((o) => [o.kind, o.endKnown])]), [["claude", [["task", true]]], ["codex", [["task", false], ["lease", false]]]]);
    assert.deepEqual(replayFrame(r.events, T).agents, [], "without the boundary they would have vanished");
  });
});

describe("playback", () => {
  it("only moves a cursor", () => {
    let s = initialPlayback(0, 3_600_000_000);
    assert.equal(s.playing, false);
    s = tick(s, 1000);
    assert.equal(s.cursor, 0, "a paused cursor does not move");
    s = play(s);
    s = tick(s, 1000);
    assert.equal(s.cursor, 300_000);
    s = setSpeed(s, 3600);
    s = tick(s, 1000);
    assert.equal(s.cursor, 300_000 + 3_600_000);
    s = pause(s);
    const frozen = s.cursor;
    assert.equal(tick(s, 5000).cursor, frozen);
    s = scrub(s, -5);
    assert.equal(s.cursor, 0);
    s = scrub(s, 9e12);
    assert.equal(s.cursor, 3_600_000_000);
    s = play(s);
    assert.equal(s.cursor, 0, "playing from the end starts again");
  });
});
