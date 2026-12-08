import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { applyMigrations } from "./db.ts";
import { createOzoUpdates, OzoUpdatesRefused, type OzoUpdatesDeps } from "./ozo-updates.ts";
import { createPlatform } from "./platform-router.ts";
import { createMissionHost } from "./router.ts";
import type { SessionUser } from "./auth.ts";
import type { ChainView } from "./workspace-executions.ts";

/** Records only: executions, chains and proposals are rows and plain objects here. No worker, tool or model runs. */
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 8, 6, 0); // 06:00 London in winter, before the default 07:30.

function setup(opts: Partial<OzoUpdatesDeps> = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("pragma foreign_keys = ON");
  applyMigrations(db);
  db.prepare("insert into users (id, email, password_hash, role, created_at) values ('u1', 'owner@localhost', 'x', 'operator', 0)").run();
  db.prepare("insert into ws_projects (id, owner, name, created_at, updated_at) values ('p1', 'u1', 'Website redesign', 0, 0)").run();
  db.prepare("insert into ws_chats (id, owner, title, project_id, created_at, updated_at) values ('c1', 'u1', 'A chat', 'p1', 0, 0)").run();
  db.prepare("insert into ws_chats (id, owner, title, created_at, updated_at) values ('c2', 'u1', 'Loose chat', 0, 0)").run();
  const clock = { t: T0 };
  const posts: { subject: string; severity: string; title: string; message: string }[] = [];
  const chains = new Map<string, ChainView>();
  const control = { fail: false, off: false };
  const deps: OzoUpdatesDeps = {
    clock: () => clock.t,
    chain: (root) => chains.get(root) ?? null,
    post: (n) => { if (control.fail) throw new Error("inbox full"); if (control.off) return false; posts.push(n); return true; },
    incidents: () => null,
    services: () => null,
    ...opts,
  };
  const updates = createOzoUpdates(db, deps);
  const execution = (id: string, over: { chat?: string; author?: string; state?: string; created?: number; updated?: number } = {}) =>
    db.prepare("insert into ws_executions (id, owner, chat_id, root_task_id, objective, project, repo, profile, author, reviewer, state, created_at, updated_at) values (?, 'u1', ?, ?, 'obj', 'general', null, 'read_only', ?, 'none', ?, ?, ?)")
      .run(id, over.chat ?? "c1", `root-${id}`, over.author ?? "codex", over.state ?? "running", over.created ?? clock.t, over.updated ?? clock.t);
  const deliver = (id: string, review: { state: string; note?: string }, steps: string[]) => {
    chains.set(`root-${id}`, { review: { id: "r", state: review.state, phase: "review", revisions: 0, note: review.note ?? "", verdict: null, history: [] }, steps: steps.map((state, i) => ({ taskId: `t${i}`, title: "x", providerId: "worker-codex", state, note: "", createdAt: 0, startedAt: null, finishedAt: null, output: null, tokens: null, costBasis: null })) });
    db.prepare("update ws_executions set state = 'delivered', updated_at = ? where id = ?").run(clock.t, id);
  };
  return { db, clock, posts, chains, control, updates, execution, deliver };
}
const operator = { id: "u1", email: "owner@localhost", role: "operator", sessionId: "s", expiresAt: 0, preview: false } as SessionUser;

it("a job that finishes is announced once, naming the tool, the project and the outcome, with a link to the conversation", () => {
  const s = setup();
  s.updates.sync(); // starts watching at T0
  s.execution("e1");
  s.clock.t += 2 * MIN;
  s.updates.sync();
  assert.equal(s.posts.length, 0, "still running, and under ten minutes");
  s.deliver("e1", { state: "accepted" }, ["succeeded", "succeeded"]);
  s.updates.sync();
  s.updates.sync();
  s.clock.t += 5 * MIN;
  s.updates.sync();
  assert.equal(s.posts.length, 1, "one state change, one update");
  assert.equal(s.posts[0]!.subject, "ozo-done-e1");
  assert.equal(s.posts[0]!.message, "Codex finished its job for Website redesign. Open the conversation to read the reply.");
  assert.equal(s.db.prepare("select link from ozo_notices where subject = 'ozo-done-e1'").get()!.link, "/c/c1");
});

it("a failed job and a job that needs a decision each get one line, and a job with no project says General", () => {
  const s = setup();
  s.updates.sync();
  s.execution("e1", { chat: "c2", author: "grok" });
  s.execution("e2", { author: "gemini" });
  s.clock.t += MIN;
  s.deliver("e1", { state: "awaiting_owner", note: "A step did not finish." }, ["failed"]);
  s.deliver("e2", { state: "awaiting_owner", note: "The reviewers disagreed." }, ["succeeded", "succeeded"]);
  s.updates.sync();
  s.updates.sync();
  assert.deepEqual(s.posts.map((p) => p.message), [
    "Grok Build did not finish its job for General: a step failed. The job record has the detail.",
    "Gemini (Antigravity)'s job for Website redesign needs your decision. Open the conversation to see why.",
  ]);
});

it("a stopped job, and a job that finished before updates were watched, are not announced", () => {
  const s = setup();
  s.execution("old", { created: T0 - 3 * 3_600_000, updated: T0 - 60 * MIN, state: "delivered" });
  s.chains.set("root-old", { review: { id: "r", state: "accepted", phase: "review", revisions: 0, note: "", verdict: null, history: [] }, steps: [{ taskId: "t", title: "x", providerId: "worker-codex", state: "succeeded", note: "", createdAt: 0, startedAt: null, finishedAt: null, output: null, tokens: null, costBasis: null }] });
  s.updates.sync();
  s.execution("stopped", { state: "stopped" });
  s.clock.t += MIN;
  s.updates.sync();
  assert.equal(s.posts.length, 0);
});

it("a proposal waiting for the owner is announced once, and a superseded one is not", () => {
  const s = setup();
  s.execution("e1", { state: "delivered", updated: T0 - 10 * MIN });
  const hop = (id: string, to: string, state: string, n: number) => s.db.prepare("insert into ws_hops (id, owner, chat_id, source_execution, origin, hop_no, to_tool, brief, digest, state, execution_id, created_at, decided_at) values (?, 'u1', 'c1', 'e1', 'e1', ?, ?, 'b', 'd', ?, null, ?, null)").run(id, n, to, state, T0);
  hop("h1", "claude_code", "proposed", 1);
  s.updates.sync();
  s.updates.sync();
  assert.deepEqual(s.posts.map((p) => [p.subject, p.message]), [["ozo-waiting-h1", "Ozo suggests passing Codex's reply to Claude Code (Website redesign). Nothing is sent until you approve it."]]);
  s.db.prepare("update ws_hops set state = 'superseded' where id = 'h1'").run();
  hop("h2", "gemini", "proposed", 1);
  s.updates.sync();
  assert.equal(s.posts.length, 2, "the new proposal is announced; the old one is not announced again");
  assert.equal(s.posts[1]!.subject, "ozo-waiting-h2");
});

it("'still running' is posted once after about ten minutes and never repeated", () => {
  const s = setup();
  s.updates.sync();
  s.execution("e1");
  s.chains.set("root-e1", { review: { id: "r", state: "in_progress", phase: "author", revisions: 0, note: "", verdict: null, history: [] }, steps: [{ taskId: "t", title: "x", providerId: "worker-codex", state: "running", note: "", createdAt: 0, startedAt: null, finishedAt: null, output: null, tokens: null, costBasis: null }] });
  s.clock.t += 9 * MIN;
  s.updates.sync();
  assert.equal(s.posts.length, 0, "nine minutes is not yet ten");
  s.clock.t += 2 * MIN;
  s.updates.sync();
  assert.equal(s.posts.length, 1);
  assert.equal(s.posts[0]!.message, "Codex is still running its job for Website redesign, 11 minutes in. No result yet.");
  for (let i = 0; i < 5; i++) { s.clock.t += 7 * MIN; s.updates.sync(); }
  assert.equal(s.posts.length, 1, "no second 'still running', however long it goes on");
  s.deliver("e1", { state: "accepted" }, ["succeeded"]);
  s.updates.sync();
  assert.deepEqual(s.posts.map((p) => p.subject), ["ozo-long-e1", "ozo-done-e1"], "finishing is its own, single state change");
});

it("an update that could not be posted is tried again, and one the switched-off inbox refused is not lost or doubled", () => {
  const s = setup();
  s.updates.sync();
  s.execution("e1");
  s.deliver("e1", { state: "accepted" }, ["succeeded"]);
  s.control.fail = true;
  s.updates.sync();
  assert.equal(s.posts.length, 0);
  assert.equal(s.db.prepare("select count(*) as n from ozo_notices").get()!.n, 0, "the claim was released");
  s.control.fail = false;
  s.control.off = true;
  s.updates.sync();
  assert.equal(s.posts.length, 0);
  s.control.off = false;
  s.updates.sync();
  s.updates.sync();
  assert.equal(s.posts.length, 1);
});

it("the morning briefing is made once a day at the chosen time, from the records, with unconnected sources unavailable", () => {
  const s = setup();
  s.updates.sync();
  s.execution("e1");
  s.execution("e2", { chat: "c2", author: "claude_code" });
  s.clock.t += MIN;
  s.deliver("e1", { state: "accepted" }, ["succeeded"]);
  s.deliver("e2", { state: "awaiting_owner", note: "x" }, ["failed"]);
  assert.equal(s.updates.maybeBriefing(), null, "06:01 is before 07:30");
  assert.equal(s.updates.latest(), null);
  s.clock.t = Date.UTC(2026, 11, 8, 7, 30);
  const made = s.updates.maybeBriefing()!;
  assert.ok(made);
  assert.equal(made.day, "2026-12-08");
  const section = (id: string) => made.briefing.sections.find((x) => x.id === id)!;
  assert.deepEqual(section("completed").current.map((i) => i.title), ["Website redesign: 1 job finished"]);
  assert.deepEqual(section("failedAutomations").current.map((i) => i.title), ["General: 1 job did not finish"]);
  assert.equal(section("infrastructure").state, "unavailable", "Sys and Kuma are not connected here");
  assert.equal(section("opportunities").state, "unavailable");
  assert.equal(section("deadlines").state, "unavailable");
  assert.ok(made.briefing.sections.flatMap((x) => x.current).every((i) => i.origin === "evidence"));
  assert.match(s.updates.latest()!.text, /Not connected, so not reported: Systems and services, Business opportunities, Project deadlines\./);
  const notice = s.posts.filter((p) => p.subject === "ozo-briefing-2026-12-08");
  assert.equal(notice.length, 1);
  assert.equal(notice[0]!.title, "Your morning briefing is ready");
  s.clock.t += 3 * 3_600_000;
  assert.equal(s.updates.maybeBriefing(), null, "never twice in one day");
  s.clock.t = Date.UTC(2026, 11, 9, 7, 31);
  const next = s.updates.maybeBriefing()!;
  assert.equal(next.since, made.generatedAt, "the next briefing starts where the last one ended");
  assert.deepEqual(next.briefing.sections.find((x) => x.id === "completed")!.current, [], "yesterday's jobs are not repeated");
  assert.equal(s.posts.filter((p) => p.title === "Your morning briefing is ready").length, 2);
});

it("the briefing reads Sys, Kuma, hop proposals and agent approvals when they are connected", () => {
  const s = setup({
    incidents: () => [{ id: "si-1", title: "Unknown listening port", severity: "high", state: "open", classification: "needs_review", lastSeen: Date.UTC(2026, 11, 8, 3, 0) }],
    services: () => ({ status: "current", reason: "", total: 4, notOnline: [{ name: "Jellyfin", state: "offline" }], allOnline: false, at: Date.UTC(2026, 11, 8, 7, 29) }),
  });
  s.execution("e1", { state: "delivered", updated: T0 });
  s.db.prepare("insert into ws_hops (id, owner, chat_id, source_execution, origin, hop_no, to_tool, brief, digest, state, execution_id, created_at, decided_at) values ('h1', 'u1', 'c1', 'e1', 'e1', 1, 'gemini', 'b', 'd', 'proposed', null, ?, null)").run(Date.UTC(2026, 11, 8, 5, 0));
  s.clock.t = Date.UTC(2026, 11, 8, 7, 30);
  const b = s.updates.maybeBriefing()!.briefing;
  const infra = b.sections.find((x) => x.id === "infrastructure")!;
  assert.deepEqual(infra.current.map((i) => i.title).sort(), ["1 of 4 services not online", "Sys: Unknown listening port"]);
  assert.deepEqual(b.sections.find((x) => x.id === "decisions")!.current.map((i) => i.title), ["Approve passing Codex's reply to Gemini (Antigravity)?"]);
});

it("only the owner changes the briefing time, and a bad time or zone is refused", () => {
  const s = setup();
  assert.deepEqual(s.updates.settings(), { time: "07:30", timezone: "Europe/London", enabled: true, next: "today at 07:30" });
  const viewer = { ...operator, role: "viewer" } as SessionUser;
  assert.throws(() => s.updates.setSettings(viewer, { time: "08:00", enabled: true }), OzoUpdatesRefused);
  assert.throws(() => s.updates.setSettings({ ...operator, preview: true }, { time: "08:00", enabled: true }), OzoUpdatesRefused);
  assert.throws(() => s.updates.setSettings(operator, { time: "8am", enabled: true }), OzoUpdatesRefused);
  assert.throws(() => s.updates.setSettings(operator, { time: "08:00", timezone: "Nowhere/Land", enabled: true }), OzoUpdatesRefused);
  s.updates.setSettings(operator, { time: "08:15", enabled: true });
  assert.equal(s.updates.settings().time, "08:15");
  s.clock.t = Date.UTC(2026, 11, 8, 7, 30);
  assert.equal(s.updates.maybeBriefing(), null, "07:30 is before the new 08:15");
  s.updates.setSettings(operator, { time: "08:15", enabled: false });
  s.clock.t = Date.UTC(2026, 11, 8, 9, 0);
  assert.equal(s.updates.maybeBriefing(), null, "switched off");
  assert.equal(s.updates.settings().next, "switched off");
});

it("through the real inbox: one item per state change, a link to the conversation, and 'Your morning briefing is ready'", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ozo-updates-"));
  const base = Date.now() - 3 * 3_600_000;
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-updates-test-pw", previewSession: false, sessionMs: 3_600_000 });
  try {
    const login = await host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: JSON.stringify({ email: "operator@localhost", password: "isolated-updates-test-pw" }) }));
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    // The inbox is the Notifications module, which is off until the owner turns it on; while it is off nothing is posted and nothing is lost.
    const platform = createPlatform(host.db, dataDir, false);
    const s = { t: base };
    const post = (n: Parameters<typeof platform.notifyOzo>[0]) => platform.notifyOzo(n);
    const updates = createOzoUpdates(host.db, { clock: () => s.t, chain: () => ({ review: { id: "r", state: "accepted", phase: "review", revisions: 0, note: "", verdict: null, history: [] }, steps: [{ taskId: "t", title: "x", providerId: "worker-codex", state: "succeeded", note: "", createdAt: 0, startedAt: null, finishedAt: null, output: null, tokens: null, costBasis: null }] }), post, incidents: () => null, services: () => null });
    const owner = host.db.prepare("select id from users where role = 'operator'").get()!.id as string;
    host.db.prepare("insert into ws_chats (id, owner, title, created_at, updated_at) values ('chat-x', ?, 't', 0, 0)").run(owner);
    updates.sync();
    s.t += MIN;
    host.db.prepare("insert into ws_executions (id, owner, chat_id, root_task_id, objective, project, repo, profile, author, reviewer, state, created_at, updated_at) values ('ex-real', ?, 'chat-x', 'root-real', 'o', 'general', null, 'read_only', 'codex', 'none', 'delivered', ?, ?)").run(owner, s.t, s.t);
    updates.sync();
    assert.equal(host.db.prepare("select count(*) as n from platform_notifications where source = 'ozo'").get()!.n, 0, "the Notifications module is off");
    const on = await host.handle(new Request("http://localhost/api/v1/platform/modules/notifications", { method: "PUT", headers: { "x-mc-request": "1", "content-type": "application/json", cookie }, body: JSON.stringify({ enabled: true, viewerRead: false }) }));
    assert.equal(on.status, 200);
    updates.sync();
    updates.sync();
    assert.equal(host.db.prepare("select count(*) as n from platform_notifications where source = 'ozo'").get()!.n, 1);
    const inbox = (await (await host.handle(new Request("http://localhost/api/v1/platform/notifications", { headers: { cookie } }))).json()) as { rows: { source: string; title: string; message: string; link: string | null }[] };
    const row = inbox.rows.find((r) => r.source === "ozo")!;
    assert.equal(row.title, "Codex finished");
    assert.equal(row.message, "Codex finished its job for General. Open the conversation to read the reply.");
    assert.equal(row.link, "/c/chat-x");
    s.t = Date.now() - 1000;
    s.t = Math.max(s.t, base);
    updates.setSettings({ id: owner, email: "operator@localhost", role: "operator", sessionId: "s", expiresAt: 0, preview: false } as SessionUser, { time: "00:00", enabled: true });
    assert.ok(updates.maybeBriefing());
    const after = (await (await host.handle(new Request("http://localhost/api/v1/platform/notifications", { headers: { cookie } }))).json()) as { rows: { title: string; link: string | null }[] };
    assert.ok(after.rows.some((r) => r.title === "Your morning briefing is ready" && r.link === "/"));
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it("the briefing routes: any signed-in user reads it, only the owner sets the time, and reading never makes one", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ozo-briefing-routes-"));
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-updates-test-pw", previewSession: false, sessionMs: 3_600_000 });
  try {
    const call = (path: string, method = "GET", cookie = "", body?: object) => host.handle(new Request(`http://localhost/api/v1/${path}`, { method, headers: { "x-mc-request": "1", "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }));
    const login = async (email: string, password: string) => (await call("auth/login", "POST", "", { email, password })).headers.get("set-cookie")!.split(";")[0]!;
    const owner = await login("operator@localhost", "isolated-updates-test-pw");
    assert.equal((await call("admin/viewers", "POST", owner, { email: "viewer@localhost", password: "isolated-updates-test-pw" })).status, 200);
    const viewer = await login("viewer@localhost", "isolated-updates-test-pw");
    assert.equal((await call("briefing")).status, 401);
    const seen = (await (await call("briefing", "GET", viewer)).json()) as { latest: unknown; canChange: boolean; settings: { time: string } };
    assert.equal(seen.latest, null, "reading does not generate a briefing");
    assert.equal(seen.canChange, false);
    assert.equal(seen.settings.time, "07:30");
    assert.equal((await call("briefing/settings", "PUT", viewer, { time: "06:00", enabled: true })).status, 403);
    assert.equal((await call("briefing/settings", "PUT", owner, { time: "bad", enabled: true })).status, 400);
    assert.equal((await call("briefing/settings", "PUT", owner, { time: "06:45", enabled: true })).status, 200);
    assert.equal(((await (await call("briefing", "GET", viewer)).json()) as { settings: { time: string } }).settings.time, "06:45");
    assert.equal(host.db.prepare("select count(*) as n from ozo_briefings").get()!.n, 0);
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
