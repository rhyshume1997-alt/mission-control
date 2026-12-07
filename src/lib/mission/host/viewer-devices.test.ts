import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, it } from "node:test";
import { applyMigrations, MIGRATIONS } from "./db.ts";
import { hashPassword } from "./crypto.ts";
import { createMissionHost } from "./router.ts";
import type { HostConfig } from "./config.ts";
import { createViewerDevices, viewerDeviceLimits } from "./viewer-devices.ts";

/**
 * Viewer devices: a read-only credential for the desktop companion. The store on its own, then the real host: creation
 * only by a signed-in operator with the request header, the companion route and what it leaves out, refusal on every
 * other route, revocation, auditing, rate limiting, and the upgrade of an existing database.
 */
const T0 = Date.UTC(2026, 11, 7, 12);
const GIB = 1024 ** 3;
const PASSWORD = ["isolated", "viewer", "device", "pw"].join("-");
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tempDir = () => { const d = mkdtempSync(join(tmpdir(), "viewer-devices-")); dirs.push(d); return d; };
const fakeSecret = (c: string) => c.repeat(43);

function memoryStore(clock: { t: number }) {
  const db = new DatabaseSync(":memory:");
  applyMigrations(db);
  const audits: { actor: string; action: string; detail: string }[] = [];
  const store = createViewerDevices(db, { clock: () => clock.t, audit: (actor, action, detail) => audits.push({ actor, action, detail }) });
  return { db, store, audits };
}

it("stores only a salted hash, shows the token once, and accepts it only while it is not revoked", () => {
  const clock = { t: T0 };
  const { db, store, audits } = memoryStore(clock);
  const made = store.create("  Desktop\u0007 companion ", "operator@localhost");
  assert.ok(!("error" in made));
  assert.match(made.token, /^vd-[0-9a-f]{16}\.[A-Za-z0-9_-]{43}$/);
  assert.equal(made.device.name, "Desktop companion");
  assert.equal(made.device.scope, "office_companion");
  const secret = made.token.split(".")[1]!;
  const row = db.prepare("select * from viewer_devices").get() as Record<string, unknown>;
  assert.equal(JSON.stringify(row).includes(secret), false, "the secret is never stored");
  assert.match(String(row.secret_hash), /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(store.list()).includes(String(row.secret_hash)), false, "hashes and salts are never listed");
  assert.deepEqual(Object.keys(store.list()[0]!).sort(), ["createdAt", "createdBy", "id", "lastUsedAt", "name", "revokedAt", "scope"]);
  assert.equal(JSON.stringify(audits).includes(secret), false, "the audit log never holds the secret");

  const ok = store.authenticate(`Bearer ${made.token}`);
  assert.ok(ok.ok);
  assert.equal(store.list()[0]!.lastUsedAt, T0);
  assert.equal(audits.filter((a) => a.action === "Viewer device first used").length, 1);
  clock.t += 5_000;
  store.authenticate(`Bearer ${made.token}`);
  assert.equal(store.list()[0]!.lastUsedAt, T0, "last-used is written at most every 30 seconds");
  clock.t += viewerDeviceLimits.touchMs;
  store.authenticate(`Bearer ${made.token}`);
  assert.equal(store.list()[0]!.lastUsedAt, clock.t);
  assert.equal(audits.filter((a) => a.action === "Viewer device first used").length, 1, "first use is audited once");

  const id = made.device.id;
  for (const header of [null, "", `Bearer ${id}.${fakeSecret("x")}`, `Bearer vd-0000000000000000.${secret}`, `Bearer ${secret}`, `bearer ${made.token}`, `Bearer ${made.token} `, `Basic ${made.token}`]) {
    const res = store.authenticate(header);
    assert.deepEqual(res, { ok: false, status: 401 }, String(header).slice(0, 30));
  }
  clock.t += viewerDeviceLimits.windowMs; // a fresh window, so the refusals below are audited individually again
  assert.equal(store.revoke(id, "operator@localhost"), true);
  assert.equal(store.revoke(id, "operator@localhost"), false, "already revoked");
  assert.equal(store.revoke("../x", "operator@localhost"), false);
  assert.deepEqual(store.authenticate(`Bearer ${made.token}`), { ok: false, status: 401 }, "refused at once after revocation");
  assert.ok(audits.some((a) => a.action === "Viewer device created" && a.actor === "operator@localhost"));
  assert.ok(audits.some((a) => a.action === "Viewer device revoked" && a.detail === id));
  assert.ok(audits.some((a) => a.action === "Viewer device refused" && a.detail === `${id} wrong secret`));
  assert.ok(audits.some((a) => a.action === "Viewer device refused" && a.detail === `${id} revoked`));
});

it("refuses an empty name and more than eight active devices", () => {
  const { store } = memoryStore({ t: T0 });
  assert.deepEqual(store.create(" \u0001 ", "op"), { error: "invalid_name" });
  const made = Array.from({ length: viewerDeviceLimits.maxActive }, (_, i) => store.create(`Display ${i}`, "op"));
  assert.ok(made.every((m) => !("error" in m)));
  assert.deepEqual(store.create("One too many", "op"), { error: "capacity" });
  const first = made[0] as { device: { id: string } };
  store.revoke(first.device.id, "op");
  assert.ok(!("error" in store.create("Replacement", "op")), "a revoked device frees a place");
});

it("limits failed attempts: past the limit everything is refused until the window ends, and the audit log cannot be flooded", () => {
  const clock = { t: T0 };
  const { store, audits } = memoryStore(clock);
  const made = store.create("Desktop", "op") as { token: string; device: { id: string } };
  for (let i = 0; i < viewerDeviceLimits.failuresPerWindow; i++) assert.equal((store.authenticate(`Bearer ${made.device.id}.${fakeSecret("y")}`) as { status: number }).status, 401);
  assert.deepEqual(store.authenticate(`Bearer ${made.token}`), { ok: false, status: 429 }, "even the right token waits");
  for (let i = 0; i < 200; i++) store.authenticate("Bearer nonsense");
  const refused = audits.filter((a) => a.action === "Viewer device refused").length;
  assert.equal(refused, viewerDeviceLimits.auditedFailuresPerWindow);
  assert.equal(audits.filter((a) => a.action === "Viewer device attempts paused").length, 1);
  clock.t += viewerDeviceLimits.windowMs;
  assert.ok(store.authenticate(`Bearer ${made.token}`).ok, "allowed again in the next window");

  // A working token is limited per device too.
  clock.t += viewerDeviceLimits.windowMs;
  let last: unknown = null;
  for (let i = 0; i <= viewerDeviceLimits.requestsPerMinute; i++) last = store.authenticate(`Bearer ${made.token}`);
  assert.deepEqual(last, { ok: false, status: 429 });
  clock.t += 60_000;
  assert.ok(store.authenticate(`Bearer ${made.token}`).ok);
});

// ---- Through the real host ----

function boot(dataDir: string, clock: { t: number }, patch: Partial<HostConfig> = {}) {
  return createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: PASSWORD, previewSession: false, sessionMs: 3_600_000, now: () => clock.t, agentsLive: true, agentsWorkerLive: true, ...patch });
}
type Host = ReturnType<typeof createMissionHost>;
const raw = (host: Host, path: string, method = "GET", headers: Record<string, string> = {}, body?: string) =>
  host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: method === "GET" || method === "HEAD" ? undefined : body ?? "{}" }));
async function login(host: Host, email = "operator@localhost", password = PASSWORD) {
  return (await raw(host, "auth/login", "POST", { "x-mc-request": "1" }, JSON.stringify({ email, password }))).headers.get("set-cookie")!.split(";")[0]!;
}
const resources = (t: number) => ({ ramFreeBytes: 20 * GIB, ramTotalBytes: 32 * GIB, vramFreeBytes: 14 * GIB, vramTotalBytes: 16 * GIB, gpuUtil: 3, mode: "Dev", at: t });

/** The desktop companion's own parser (desktop-companion/src/Core/Json.cs, FeedParser.Parse), restated. */
function parseLikeCompanion(text: string) {
  const root = JSON.parse(text);
  assert.ok(root && typeof root === "object" && !Array.isArray(root), "a JSON object");
  assert.ok(Array.isArray(root.statuses), "statuses");
  assert.ok(typeof root.approvalsPending === "number" && root.approvalsPending >= 0, "approvalsPending");
  assert.equal(typeof root.at, "number");
  const known = ["ozo", "claude", "chatgpt", "gemini", "qwen", "meta", "grok", "sys"];
  for (const s of root.statuses) {
    assert.ok(s && typeof s === "object");
    assert.ok(known.includes(s.id), s.id);
    assert.ok(["live", "available", "disconnected", "not_connected"].includes(s.presence), `presence for ${s.id}`);
    assert.equal(typeof s.state, "string");
    assert.equal(typeof s.reason, "string");
    assert.ok(s.oneShot === null || typeof s.oneShot.state === "string");
    for (const k of ["running", "waiting", "queued"]) assert.equal(typeof s.counts[k], "number");
  }
  return root as { at: number; approvalsPending: number; statuses: { id: string; presence: string; state: string; reason: string; place: string; taskId: null; oneShot: unknown; counts: Record<string, number> }[] };
}

it("through the host: only a signed-in operator with the request header creates, lists and revokes, and the companion route serves presence words only", async () => {
  const dataDir = tempDir();
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const cookie = await login(host);
    const op = { "x-mc-request": "1", cookie };
    const json = async (r: Response) => (await r.json()) as any;
    const create = (headers: Record<string, string>, name = "Desktop companion") => raw(host, "viewer-devices", "POST", headers, JSON.stringify({ name }));

    // Creation: session and request header, as every operator write.
    assert.equal((await create({ "x-mc-request": "1" })).status, 404, "anonymous");
    assert.equal((await create({ cookie })).status, 403, "no request header");
    assert.equal((await create({ cookie, "x-mc-request": "1", origin: "https://elsewhere.example" })).status, 403, "another origin");
    assert.equal((await raw(host, "admin/viewers", "POST", op, JSON.stringify({ email: "viewer@localhost", password: "viewer-password-123" }))).status, 200);
    const viewerCookie = await login(host, "viewer@localhost", "viewer-password-123");
    assert.equal((await create({ cookie: viewerCookie, "x-mc-request": "1" })).status, 404, "a viewer account cannot");
    assert.equal((await raw(host, "viewer-devices", "GET", { cookie: viewerCookie })).status, 404);
    const res = await create(op);
    assert.equal(res.status, 201);
    const made = await json(res);
    const token: string = made.token;
    assert.match(token, /^vd-[0-9a-f]{16}\.[A-Za-z0-9_-]{43}$/);
    assert.equal(token.length >= 20 && token.length <= 256, true, "the companion's TokenLooksValid accepts it");
    const listed = await json(await raw(host, "viewer-devices", "GET", op));
    assert.equal(listed.devices.length, 1);
    assert.equal(JSON.stringify(listed).includes(token.split(".")[1]!), false, "listing never shows the token again");
    assert.equal(listed.devices[0].lastUsedAt, null);

    // Real office activity with private markers: a running task, a queued task awaiting approval, a worker.
    const marker = (what: string) => ["private", what, String(T0)].join("-");
    const call = (path: string, method = "GET", body?: object) => raw(host, path, method, op, body ? JSON.stringify(body) : undefined);
    await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await call("agents/agents", "POST", { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await call("agents/budgets", "PUT", { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const { token: enrolment } = await json(await call("workers/enrolment", "POST", {}));
    const enrolled = await json(await raw(host, "workers/enrol", "POST", { "content-type": "application/json" }, JSON.stringify({ token: enrolment, name: marker("workername") })));
    const worker = (path: string, body: object) => raw(host, `workers/${path}`, "POST", { authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}`, "content-type": "application/json" }, JSON.stringify(body));
    const running = await call("agents/tasks", "POST", { agentId: "builder", title: marker("title"), input: `Do this: ${marker("brief")}`, budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-claude_code", modelId: "default" }, params: { repo: marker("repo") }, review: { reviewer: "owner" } });
    assert.equal(running.status, 201);
    await worker("heartbeat", { resources: resources(clock.t), executors: [{ id: "claude_code", version: "test", verified: true, models: [] }], running: [] });
    const job = (await json(await worker("claim", { resources: resources(clock.t), admissible: [{ executor: "claude_code", model: null }] }))).job;
    assert.ok(job, "the task is running on the worker");
    const waiting = await json(await call("agents/tasks", "POST", { agentId: "builder", title: marker("othertitle"), input: marker("otherbrief"), budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, review: { reviewer: "owner" } }));
    const approval = await call("agents/approvals", "POST", { taskId: waiting.id, action: "send_message" });
    assert.ok(approval.status < 300, `${approval.status} ${await approval.clone().text()} ${JSON.stringify(waiting)}`);
    const officeText = await (await call("office/state")).text();
    assert.ok(officeText.includes(marker("title")), "the operator's own office view has the title, so the check below means something");

    // The companion route.
    const companion = (headers: Record<string, string> = {}, method = "GET") => raw(host, "office/companion", method, headers);
    const bearer = { authorization: `Bearer ${token}`, "x-mc-request": "1" };
    const ok = await companion(bearer);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store");
    for (const [name] of ok.headers) assert.equal(name.toLowerCase().startsWith("access-control-"), false, `no CORS header (${name})`);
    const text = await ok.text();
    const feed = parseLikeCompanion(text);
    assert.deepEqual(Object.keys(feed).sort(), ["approvalsPending", "at", "statuses"]);
    assert.equal(feed.at, T0);
    assert.equal(feed.approvalsPending, 1);
    assert.equal(feed.statuses.length, 8);
    const claude = feed.statuses.find((s) => s.id === "claude")!;
    assert.equal(claude.presence, "live");
    assert.match(claude.reason, /^Working on (a|a coding|a research) task\.$/);
    assert.equal(claude.taskId, null);
    const chatgpt = feed.statuses.find((s) => s.id === "chatgpt")!;
    assert.equal(chatgpt.reason, "Waiting for your approval.");
    for (const what of ["title", "othertitle", "brief", "otherbrief", "repo", "workername"]) assert.equal(text.includes(marker(what)), false, `no ${what} in the companion reply`);
    for (const word of ["operator@localhost", "Builder", "builder", enrolled.workerId, "apiUsd", "tokens", "prompt", "memory", "runs", "workers", "capabilities", "monitoring", "windowsSecurity", "ozo\":{"]) {
      assert.equal(text.includes(word), false, `the companion reply does not contain ${word}`);
    }
    assert.equal(/"t-[a-z0-9-]+"/.test(text), false, "no task ids");
    assert.equal((await json(await raw(host, "viewer-devices", "GET", op))).devices[0].lastUsedAt, T0, "last used is recorded");

    // Refusals on the companion route.
    assert.equal((await companion({})).status, 401, "no credential");
    assert.equal((await companion({ cookie })).status, 401, "a session cookie is not accepted here");
    assert.equal((await companion({ authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}` })).status, 401, "a worker credential is not accepted here");
    assert.equal((await companion(bearer, "POST")).status, 405);
    assert.equal((await companion({ authorization: `Bearer ${token}` }, "POST")).status, 403, "a write without the header fails CSRF first");
    assert.equal((await companion(bearer, "OPTIONS")).status, 405, "no CORS preflight");
    assert.equal((await companion(bearer, "HEAD")).status, 405);

    // AI Agents off: as the office, nothing.
    assert.equal((await raw(host, "platform/modules/agents", "PUT", op, JSON.stringify({ enabled: false, viewerRead: false }))).status, 200);
    assert.equal((await companion(bearer)).status, 404);
    assert.equal((await raw(host, "platform/modules/agents", "PUT", op, JSON.stringify({ enabled: true, viewerRead: false }))).status, 200);
    assert.equal((await companion(bearer)).status, 200);

    // Revocation is immediate.
    assert.equal((await raw(host, `viewer-devices/${made.device.id}/revoke`, "POST", { cookie })).status, 403, "revoking needs the request header");
    assert.equal((await raw(host, `viewer-devices/${made.device.id}/revoke`, "POST", { "x-mc-request": "1", cookie: viewerCookie })).status, 404);
    assert.equal((await raw(host, `viewer-devices/${made.device.id}/revoke`, "POST", op)).status, 200);
    assert.equal((await raw(host, `viewer-devices/${made.device.id}/revoke`, "POST", op)).status, 404);
    assert.equal((await companion(bearer)).status, 401);
    assert.ok((await json(await raw(host, "viewer-devices", "GET", op))).devices[0].revokedAt);

    // Every step is in the host's own audit log, and the token is not.
    const audit = host.db.prepare("select actor, action, detail from audit_log order by id").all() as { actor: string; action: string; detail: string }[];
    const actions = audit.map((a) => a.action);
    for (const a of ["Viewer device created", "Viewer device first used", "Viewer device refused", "Viewer device revoked"]) assert.ok(actions.includes(a), a);
    assert.equal(JSON.stringify(audit).includes(token.split(".")[1]!), false);
    assert.equal(JSON.stringify(host.db.prepare("select * from viewer_devices").all()).includes(token.split(".")[1]!), false);
  } finally { host.close(); }
});

/** Every route Mission Control serves, with each method that matters. Sub-routers get representative paths. */
const everyRoute: [string, string][] = [
  ...["health", "auth/session", "state", "fleet", "hardware", "hardware/history?device=x", "hardware-policy", "office/state", "admin/backup", "viewer-devices", "workers", "workers/jobs/t-abc/logs"].map((p): [string, string] => ["GET", p]),
  ["PUT", "state"], ["POST", "auth/login"], ["POST", "auth/logout"], ["POST", "auth/preview"], ["POST", "collectors"], ["POST", "collectors/revoke"], ["POST", "telemetry"], ["POST", "heartbeat"],
  ["POST", "admin/restore"], ["POST", "admin/viewers"], ["POST", "viewer-devices"], ["POST", "viewer-devices/vd-0123456789abcdef/revoke"], ["PUT", "office/state"], ["POST", "office/state"],
  ["POST", "workers/enrolment"], ["POST", "workers/wk-abcdef/revoke"], ["POST", "workers/heartbeat"], ["POST", "workers/claim"], ["POST", "workers/jobs/log"], ["POST", "workers/jobs/checkpoint"], ["POST", "workers/jobs/complete"], ["POST", "workers/jobs/fail"], ["POST", "workers/enrol"],
  ["GET", "ai/state"], ["PUT", "ai/gates"], ["POST", "ai/actions"], ["PUT", "ai/runtimes/workstation"],
  ["GET", "agents/state"], ["PUT", "agents/gates"], ["PUT", "agents/stop"], ["PUT", "agents/mode"], ["POST", "agents/agents"], ["POST", "agents/tasks"], ["POST", "agents/dispatch"], ["POST", "agents/schedule/tick"], ["POST", "agents/handover"], ["POST", "agents/briefing"], ["PUT", "agents/actions/ac-aaaaaaaaaaaa"], ["POST", "agents/approvals"], ["POST", "agents/approvals/ap-aaaaaaaaaaaa/decide"], ["PUT", "agents/budgets"], ["POST", "agents/stop/drill"],
  ["GET", "business/state"], ["GET", "business/workspaces/rdh/data"], ["PUT", "business/workspaces/rdh/integrations/github"], ["POST", "business/workspaces/rdh/actions"], ["POST", "business/transfer"],
  ["GET", "commissioning/state"], ["POST", "commissioning/steps/install/signoff"], ["POST", "commissioning/measurements"], ["POST", "commissioning/env"],
  ["GET", "release/state"], ["POST", "release/commissioning/hardware/approve"],
  ["GET", "resilience/state"], ["POST", "resilience/backups"], ["POST", "resilience/maintenance"], ["PUT", "resilience/wake/gate"], ["POST", "resilience/rotation/operator_password"],
  ["GET", "network/snapshot"], ["GET", "network/settings"], ["PUT", "network/settings"], ["POST", "network/reports"], ["POST", "network/speed-admission"], ["GET", "network/collector-policy"], ["GET", "network/demo"],
  ["GET", "platform/modules"], ["PUT", "platform/modules/agents"], ["GET", "platform/notifications"], ["GET", "platform/approvals"], ["POST", "platform/approvals"], ["GET", "platform/integrations"], ["GET", "platform/resources"], ["POST", "platform/measure"], ["POST", "platform/fixture"],
  ["GET", "ozo/status"], ["GET", "ozo/conversations"], ["POST", "ozo/conversations"], ["POST", "ozo/generate"], ["POST", "ozo/cancel"], ["GET", "ozo/memories"], ["PUT", "ozo/memory-settings"], ["GET", "ozo/models"],
  ["GET", "workspace/chats"], ["POST", "workspace/chats"], ["GET", "workspace/projects"], ["POST", "workspace/projects"], ["GET", "workspace/memories"], ["POST", "workspace/memories"], ["GET", "workspace/missions"], ["POST", "workspace/missions"], ["GET", "workspace/executions"], ["POST", "workspace/executions"], ["GET", "workspace/connections"], ["PUT", "workspace/connections/anthropic/key"], ["POST", "workspace/imports"], ["GET", "workspace/artefacts"], ["GET", "workspace/models"], ["GET", "workspace/handoffs"],
  ["DELETE", "workspace/chats/c-aaaaaaaa"], ["DELETE", "viewer-devices/vd-0123456789abcdef"], ["PATCH", "state"],
];

it("through the host: a viewer-device token opens nothing but the companion route: on every other route it gets exactly what an anonymous caller gets", async () => {
  const dataDir = tempDir();
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const cookie = await login(host);
    const made = (await (await raw(host, "viewer-devices", "POST", { "x-mc-request": "1", cookie }, JSON.stringify({ name: "Desktop" }))).json()) as { token: string };
    let probes = 0;
    for (const [method, path] of everyRoute) {
      for (const header of [{}, { "x-mc-request": "1" }] as Record<string, string>[]) {
        const anonymous = await raw(host, path, method, header);
        const withToken = await raw(host, path, method, { ...header, authorization: `Bearer ${made.token}` });
        probes += 1;
        assert.equal(withToken.status, anonymous.status, `${method} ${path}: token ${withToken.status}, anonymous ${anonymous.status}`);
        assert.equal(withToken.headers.get("set-cookie"), anonymous.headers.get("set-cookie"), `${method} ${path} sets no cookie an anonymous caller would not get`);
        if (withToken.status < 300) {
          // Public answers anyone gets: health, "not signed in", and a sign-out that clears nothing.
          assert.ok(["health", "auth/session", "auth/logout"].includes(path), `${method} ${path} answered ${withToken.status} to a viewer token`);
          assert.equal(await withToken.text(), await anonymous.text(), `${method} ${path}: the same as anonymous`);
        }
      }
    }
    assert.ok(probes >= 2 * everyRoute.length && probes > 200, `${probes} probes`);
    // Nothing above changed any state on the token's behalf; the office route in particular stays the operator's.
    assert.equal((await raw(host, "office/state", "GET", { authorization: `Bearer ${made.token}` })).status, 404);
    assert.equal((await raw(host, "office/companion", "GET", { authorization: `Bearer ${made.token}` })).status, 200, "and it still works where it should");
  } finally { host.close(); }
});

it("through the host: failed attempts are rate limited and audited without flooding the audit log", async () => {
  const dataDir = tempDir();
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const cookie = await login(host);
    const made = (await (await raw(host, "viewer-devices", "POST", { "x-mc-request": "1", cookie }, JSON.stringify({ name: "Desktop" }))).json()) as { token: string; device: { id: string } };
    const guess = { authorization: `Bearer ${made.device.id}.${fakeSecret("z")}` };
    for (let i = 0; i < viewerDeviceLimits.failuresPerWindow; i++) assert.equal((await raw(host, "office/companion", "GET", guess)).status, 401);
    const limited = await raw(host, "office/companion", "GET", { authorization: `Bearer ${made.token}` });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "60");
    for (let i = 0; i < 100; i++) await raw(host, "office/companion", "GET", guess);
    const audited = host.db.prepare("select action from audit_log where action like 'Viewer device%'").all() as { action: string }[];
    assert.equal(audited.filter((a) => a.action === "Viewer device refused").length, viewerDeviceLimits.auditedFailuresPerWindow);
    assert.equal(audited.filter((a) => a.action === "Viewer device attempts paused").length, 1);
    clock.t += viewerDeviceLimits.windowMs;
    assert.equal((await raw(host, "office/companion", "GET", { authorization: `Bearer ${made.token}` })).status, 200);
  } finally { host.close(); }
});

it("upgrades an existing database: the new table is added, everything already there is kept, and tokens work at once", async () => {
  const dataDir = tempDir();
  // A database as the current release leaves it: every migration up to 0024, an operator, a collector, a session and audit history.
  const file = join(dataDir, "mission.sqlite");
  const old = new DatabaseSync(file);
  old.exec("create table schema_migrations (name text primary key, applied_at integer not null)");
  for (const m of MIGRATIONS.filter((x) => x.name !== "0027_viewer_devices.sql")) {
    old.exec(m.sql);
    old.prepare("insert into schema_migrations (name, applied_at) values (?, ?)").run(m.name, 1);
  }
  old.prepare("insert into users (id, email, password_hash, role, created_at) values ('u1', 'operator@localhost', ?, 'operator', 1)").run(hashPassword(PASSWORD));
  old.prepare("insert into collectors (id, name, platform, inventory_id, token_hash, interval_sec, created_at, created_by) values ('c1', 'Lenovo', 'ubuntu', '', 'h', 30, 1, 'operator@localhost')").run();
  old.prepare("insert into audit_log (at, actor, action, detail) values (1, 'operator@localhost', 'Sign-in', 'operator')").run();
  assert.equal(old.prepare("select name from sqlite_schema where name = 'viewer_devices'").get(), undefined);
  old.close();

  const clock = { t: T0 };
  const host = boot(dataDir, clock, { operatorPassword: undefined });
  try {
    const applied = host.db.prepare("select name, applied_at from schema_migrations where applied_at <> 1").all() as { name: string }[];
    assert.deepEqual(applied.map((r) => r.name), ["0027_viewer_devices.sql"], "only the new migration runs");
    assert.equal((host.db.prepare("select count(*) as n from collectors").get() as { n: number }).n, 1);
    assert.ok(host.db.prepare("select 1 from audit_log where action = 'Sign-in' and at = 1").get(), "old audit history kept");
    const cookie = await login(host);
    const made = (await (await raw(host, "viewer-devices", "POST", { "x-mc-request": "1", cookie }, JSON.stringify({ name: "Desktop" }))).json()) as { token: string };
    assert.equal((await raw(host, "office/companion", "GET", { authorization: `Bearer ${made.token}` })).status, 200);
    // The table refuses rows outside its shape.
    assert.throws(() => host.db.prepare("insert into viewer_devices (id, name, scope, salt, secret_hash, created_at, created_by) values ('vd-0123456789abcdef', 'x', 'everything', 's', 'h', 1, 'x')").run());
  } finally { host.close(); }
  // Opening it again applies nothing new.
  const again = boot(dataDir, clock, { operatorPassword: undefined });
  try {
    assert.equal((again.db.prepare("select count(*) as n from schema_migrations where name = '0027_viewer_devices.sql'").get() as { n: number }).n, 1);
  } finally { again.close(); }
});
