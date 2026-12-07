import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, it } from "node:test";
import { applyMigrations } from "./db.ts";
import { createMissionHost } from "./router.ts";
import { companionActor, companionKeyFile, companionLimits, createCompanionCredentials } from "./companion-credentials.ts";
import { hashPassword } from "./crypto.ts";
import { createViewerDevices } from "./viewer-devices.ts";
import { everyRoute } from "./route-probes.testkit.ts";
import type { OzoProvider } from "./ozo-provider.ts";

/**
 * Interactive companion credentials: chat, the prompt and approvals for a named device, bound to this host, expiring,
 * rotatable and revocable, all audited; separate from the read-only viewer token, which nothing upgrades.
 */
const T0 = Date.UTC(2026, 11, 7, 12);
const DAY = 86_400_000;
const PASSWORD = ["isolated", "companion", "credential", "pw"].join("-");
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const fake = (c: string) => c.repeat(43);
const TOKEN = /^mcc1\.([0-9a-f]{16})\.(cc-[0-9a-f]{16})\.([A-Za-z0-9_-]{43})$/;

function memory(clock: { t: number }) {
  const db = new DatabaseSync(":memory:");
  applyMigrations(db);
  db.prepare("insert into users (id, email, password_hash, role, created_at) values ('u1', 'operator@localhost', 'x', 'operator', 0)").run();
  db.prepare("insert into users (id, email, password_hash, role, created_at) values ('u2', 'second@localhost', 'x', 'operator', 0)").run();
  const audits: { actor: string; action: string; detail: string }[] = [];
  const dataDir = mkdtempSync(join(tmpdir(), "companion-unit-"));
  dirs.push(dataDir);
  const store = createCompanionCredentials(db, { dataDir, clock: () => clock.t, audit: (actor, action, detail) => audits.push({ actor, action, detail }) });
  return { db, store, audits, dataDir, user: { id: "u1", email: "operator@localhost" }, second: { id: "u2", email: "second@localhost" } };
}

it("issues a host-bound, expiring credential, stores only a salted digest, and refuses another host's token", () => {
  const clock = { t: T0 };
  const { db, store, audits, user, dataDir } = memory(clock);
  const made = store.create({ name: "Desk PC" }, user);
  assert.ok(!("error" in made));
  const m = TOKEN.exec(made.token)!;
  assert.ok(m, made.token);
  assert.equal(m[1], store.hostId(), "the token carries this host's identity");
  assert.equal(made.credential.expiresAt, T0 + 90 * DAY, "90 days by default");
  assert.equal(made.credential.state, "active");
  assert.ok(made.token.length <= 256 && /^[A-Za-z0-9._-]+$/.test(made.token), "the companion's token check accepts it");
  const row = db.prepare("select * from companion_credentials").get() as Record<string, string>;
  const key = readFileSync(join(dataDir, companionKeyFile), "utf8").trim();
  assert.match(key, /^[0-9a-f]{64}$/, "a deployment-local key, outside the database");
  assert.equal(JSON.stringify(db.prepare("select * from host_identity").all()).includes(key), false);
  assert.equal(row.secret_hash, createHmac("sha256", key).update(`${row.salt}:${m[3]}`).digest("hex"), "keyed with the local key");
  assert.equal(JSON.stringify(row).includes(m[3]!), false);
  assert.equal(JSON.stringify(store.list()).includes(row.secret_hash!), false);
  assert.equal(JSON.stringify(audits).includes(m[3]!), false);

  const ok = store.authenticate(`Bearer ${made.token}`);
  assert.ok(ok.ok && ok.user.id === "u1" && ok.credential.id === m[2]);
  const elsewhere = made.token.replace(m[1]!, m[1] === "0".repeat(16) ? "1".repeat(16) : "0".repeat(16));
  assert.deepEqual(store.authenticate(`Bearer ${elsewhere}`), { ok: false, status: 401 }, "a token naming another host is refused");
  assert.ok(audits.some((a) => a.detail === "Credential issued by another Mission Control"));
  for (const h of [null, "Bearer x", `Bearer mcc1.${m[1]}.${m[2]}.${fake("x")}`, `Bearer ${m[2]}.${m[3]}`, `Bearer vd-0123456789abcdef.${m[3]}`]) assert.deepEqual(store.authenticate(h), { ok: false, status: 401 }, String(h));

  for (const days of [0, 366, 1.5, -3]) assert.deepEqual(store.create({ name: "x", expiresInDays: days }, user), { error: "invalid_expiry" });
  assert.deepEqual(store.create({ name: " ", expiresInDays: 30 }, user), { error: "invalid_name" });
  const week = store.create({ name: "Tablet", expiresInDays: 7 }, user) as { credential: { expiresAt: number } };
  assert.equal(week.credential.expiresAt, T0 + 7 * DAY, "the owner chooses the expiry");
});

it("rotates only for its creator and only while active (old secret stops at once), revokes for any operator, expires; all audited", () => {
  const clock = { t: T0 };
  const { db, store, audits, user, second } = memory(clock);
  const made = store.create({ name: "Desk PC", expiresInDays: 10 }, user) as { token: string; credential: { id: string } };
  const id = made.credential.id;
  assert.equal(store.list(user.id)[0]!.createdByYou, true);
  assert.equal(store.list(second.id)[0]!.createdByYou, false);
  assert.deepEqual(store.rotate(id, second), { error: "not_creator" }, "another operator cannot take it over");
  assert.ok(store.authenticate(`Bearer ${made.token}`).ok, "and the refused rotation changed nothing");
  clock.t += 3 * DAY;
  const rotated = store.rotate(id, user) as { token: string; credential: { expiresAt: number } };
  assert.ok(!("error" in rotated));
  assert.equal(rotated.credential.expiresAt, clock.t + 10 * DAY, "rotation starts the expiry again");
  assert.deepEqual(store.authenticate(`Bearer ${made.token}`), { ok: false, status: 401 }, "the old secret stops at once");
  assert.ok(store.authenticate(`Bearer ${rotated.token}`).ok);
  db.prepare("update users set role = 'viewer' where id = 'u1'").run();
  assert.deepEqual(store.authenticate(`Bearer ${rotated.token}`), { ok: false, status: 401 }, "only an operator's credential works");
  db.prepare("update users set role = 'operator' where id = 'u1'").run();
  clock.t += 10 * DAY;
  assert.deepEqual(store.authenticate(`Bearer ${rotated.token}`), { ok: false, status: 401 }, "expired");
  assert.equal(store.list()[0]!.state, "expired");
  assert.deepEqual(store.rotate(id, user), { error: "expired" }, "an expired credential is not brought back, so the cap holds");
  assert.equal(store.revoke(id, second.email), true, "any operator may revoke");
  assert.equal(store.revoke(id, user.email), false);
  assert.deepEqual(store.rotate(id, user), { error: "not_found" }, "a revoked credential cannot be brought back by rotation");
  const actions = audits.map((a) => a.action);
  for (const a of ["Companion credential created", "Companion credential first used", "Companion credential rotated", "Companion credential revoked", "Companion credential refused"]) assert.ok(actions.includes(a), a);
  // At most four active; expired and revoked ones free a place, and none of them comes back.
  const more = Array.from({ length: companionLimits.maxActive }, (_, i) => store.create({ name: `D${i}` }, user));
  assert.ok(more.every((x) => !("error" in x)));
  assert.deepEqual(store.create({ name: "Fifth" }, user), { error: "capacity" });
  assert.equal(store.list().filter((c) => c.state === "active").length, companionLimits.maxActive);
});

it("keeps the device id in the recorded name, however long the operator's address", () => {
  const long = `${"a".repeat(110)}@example.invalid`.slice(0, 120);
  const actor = companionActor(long, "cc-0123456789abcdef");
  assert.ok(actor.length <= 120, String(actor.length));
  assert.ok(actor.endsWith(" (companion cc-0123456789abcdef)"), actor);
  assert.equal(companionActor("operator@localhost", "cc-0123456789abcdef"), "operator@localhost (companion cc-0123456789abcdef)");
});

it("never locks out a valid credential and keeps its limiter bounded through churn", () => {
  const clock = { t: T0 };
  const { store, user } = memory(clock);
  const made = store.create({ name: "Desk PC" }, user) as { token: string };
  for (let i = 0; i < companionLimits.failuresGlobal + 50; i++) store.authenticate(i % 2 ? null : "Bearer junk");
  assert.ok(store.authenticate(`Bearer ${made.token}`).ok);
  for (let i = 0; i < 300; i++) {
    const c = store.create({ name: `Churn ${i}` }, user) as { token: string; credential: { id: string } };
    store.authenticate(`Bearer ${c.token}`);
    const r = store.rotate(c.credential.id, user) as { token: string };
    store.authenticate(`Bearer ${c.token}`);
    store.revoke(c.credential.id, "op");
    store.authenticate(`Bearer ${r.token}`);
    clock.t += 1_000;
  }
  const state = store.limiterState();
  assert.ok(state.devices <= companionLimits.maxDeviceEntries && state.failureBuckets <= companionLimits.maxFailureBuckets, JSON.stringify(state));
});

it("the viewer token and the interactive credential never stand in for each other", () => {
  const { db, store, user } = memory({ t: T0 });
  const viewers = createViewerDevices(db, { clock: () => T0, audit: () => {} });
  const viewer = viewers.create("Display", "op") as { token: string };
  const interactive = store.create({ name: "Desk PC" }, user) as { token: string };
  assert.equal(store.authenticate(`Bearer ${viewer.token}`).ok, false);
  assert.equal(viewers.authenticate(`Bearer ${interactive.token}`).ok, false);
});

// ---- Through the real host ----

function provider(calls = { n: 0 }): OzoProvider {
  const model = { name: "fixture:local", digest: "a".repeat(64) };
  return { models: async () => [model], chat: async (_m, _messages, hooks) => { calls.n += 1; hooks.started(); hooks.delta("Fixture answer"); hooks.terminated(); } };
}

async function host(clock: { t: number }, options: { dataDir?: string; calls?: { n: number } } = {}) {
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), "companion-cred-"));
  if (!options.dataDir) dirs.push(dataDir);
  const h = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: PASSWORD, previewSession: false, sessionMs: 3_600_000, now: () => clock.t, agentsLive: true, agentsWorkerLive: true }, { provider: provider(options.calls) });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: unknown) =>
    h.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: PASSWORD })).headers.get("set-cookie")!.split(";")[0]!;
  const op = { "x-mc-request": "1", cookie };
  const admin = { ...op, "sec-fetch-site": "same-origin" };
  const signIn = async (email: string) => {
    const c = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email, password: PASSWORD })).headers.get("set-cookie")!.split(";")[0]!;
    return { "x-mc-request": "1", cookie: c, "sec-fetch-site": "same-origin" };
  };
  const addOperator = (email: string) => h.db.prepare("insert into users (id, email, password_hash, role, created_at) values (?, ?, ?, 'operator', ?)").run(crypto.randomUUID(), email, hashPassword(PASSWORD), clock.t);
  return { h, raw, cookie, op, admin, signIn, addOperator, dataDir, close: () => h.close() };
}

it("through the host: the operator manages credentials behind the same guard, and a credential reaches chat, the prompt and approvals only", async () => {
  const clock = { t: T0 };
  const f = await host(clock);
  try {
    const json = async (r: Response) => (await r.json()) as any;
    // Management guard.
    assert.equal((await f.raw("companion-credentials", "POST", f.op, { name: "Desk PC" })).status, 403, "no proof of origin");
    assert.equal((await f.raw("companion-credentials", "GET", { cookie: f.cookie, "sec-fetch-site": "same-origin" })).status, 403, "no request header");
    assert.equal((await f.raw("companion-credentials", "GET", { "x-mc-request": "1", "sec-fetch-site": "same-origin" })).status, 404, "anonymous");
    assert.equal((await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC", expiresInDays: "90" })).status, 400);
    const res = await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC", expiresInDays: 30 });
    assert.equal(res.status, 201);
    const made = await json(res);
    const listed = await json(await f.raw("companion-credentials", "GET", f.admin));
    assert.match(listed.hostId, /^[0-9a-f]{16}$/);
    assert.equal(listed.credentials[0].expiresAt, T0 + 30 * DAY);
    assert.equal(JSON.stringify(listed).includes(made.token.split(".")[3]), false);

    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    const session = await json(await f.raw("companion/session", "GET", bearer));
    assert.deepEqual(session.scopes, ["chat", "approvals"]);
    assert.equal(session.hostId, listed.hostId);

    // Approvals: list the pending one and decide it; the decision records the device.
    await f.raw("agents/gates", "PUT", f.op, { register: true, schedule: true, execute: true });
    await f.raw("agents/agents", "POST", f.op, { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await f.raw("agents/budgets", "PUT", f.op, { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const task = await json(await f.raw("agents/tasks", "POST", f.op, { agentId: "builder", title: "Send the welcome note", input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, review: { reviewer: "owner" } }));
    const ap = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: task.id, action: "send_message" }));
    const pending = await json(await f.raw("companion/approvals", "GET", bearer));
    assert.deepEqual(pending.approvals.map((a: any) => [a.id, a.action, a.task.title, a.task.agentId, a.task.input, a.task.attempt]), [[ap.id, "send_message", "Send the welcome note", "builder", "x", 0]]);
    const version = pending.approvals[0].version;
    assert.match(version, /^[0-9a-f]{64}$/);
    assert.equal((await f.raw(`companion/approvals/${ap.id}/decide`, "POST", { authorization: bearer.authorization }, { grant: true, version })).status, 403, "a write needs the request header");
    assert.equal((await f.raw(`companion/approvals/${ap.id}/decide`, "POST", bearer, { grant: true })).status, 400, "the version is required");
    assert.equal((await f.raw(`companion/approvals/${ap.id}/decide`, "POST", bearer, { grant: true, version: "0".repeat(64) })).status, 409, "a version that does not match is refused");
    assert.equal((await f.raw(`companion/approvals/${ap.id}/decide`, "POST", bearer, { grant: true, version })).status, 200);
    assert.equal((await f.raw(`companion/approvals/${ap.id}/decide`, "POST", bearer, { grant: true, version })).status, 409, "single use");
    assert.equal((await json(await f.raw("agents/state", "GET", { cookie: f.cookie }))).tasks.find((t: any) => t.id === task.id).state, "queued", "released exactly as a decision on the Agents page");
    const decided = f.h.db.prepare("select decided_by from agent_approvals where id = ?").get(ap.id) as { decided_by: string };
    assert.equal(decided.decided_by, `operator@localhost (companion ${made.credential.id})`);
    assert.ok(f.h.db.prepare("select 1 from audit_log where action = 'Agent approval granted' and actor like '%companion cc-%'").get(), "audited with the device");
    assert.equal((await json(await f.raw("companion/approvals", "GET", bearer))).approvals.length, 0);

    // Chat and the prompt, through Ozo.
    assert.equal((await f.raw("platform/modules/assistant", "PUT", f.op, { enabled: true, viewerRead: false })).status, 200);
    assert.equal((await f.raw("companion/ozo/status", "GET", bearer)).status, 200);
    const chat = await f.raw("companion/ozo/conversations", "POST", bearer, { title: "From the desk", model: "fixture:local", personality: "classic", detail: "standard", useMemory: false });
    assert.equal(chat.status, 201, await chat.clone().text());
    const chatId = (await json(chat)).id;
    const reply = await f.raw(`companion/ozo/conversations/${chatId}/generate`, "POST", bearer, { requestKey: crypto.randomUUID(), prompt: "Hello from the companion", critical: false, memories: [] });
    assert.equal(reply.status, 200);
    assert.match(await reply.text(), /"type":"completed"/);
    const history = await json(await f.raw(`companion/ozo/conversations/${chatId}`, "GET", bearer));
    assert.equal(history.rows[0].prompt, "Hello from the companion");
    assert.equal((await json(await f.raw("ozo/conversations", "GET", { cookie: f.cookie }))).rows[0].id, chatId, "the operator sees the same conversation");
    // Outside the scope: memory, settings, deleting, renaming, and everything else.
    for (const [method, path] of [["GET", "companion/ozo/memories"], ["PUT", "companion/ozo/memory-settings"], ["DELETE", `companion/ozo/conversations/${chatId}`], ["PUT", `companion/ozo/conversations/${chatId}`], ["GET", "companion/agents/state"], ["POST", "companion/approvals"], ["GET", "companion/office"]] as const)
      assert.equal((await f.raw(path, method, bearer, {})).status, 404, `${method} ${path}`);

    // Rotation and revocation through the routes.
    f.addOperator("second@localhost");
    const second = await f.signIn("second@localhost");
    const theirs = await f.raw(`companion-credentials/${made.credential.id}/rotate`, "POST", second);
    assert.deepEqual([theirs.status, await theirs.json()], [403, { error: "not_creator" }], "another operator cannot rotate it and act as its creator");
    assert.equal((await json(await f.raw("companion-credentials", "GET", second))).credentials[0].createdByYou, false);
    assert.equal((await f.raw("companion/session", "GET", bearer)).status, 200, "the refused rotation changed nothing");
    const rotated = await json(await f.raw(`companion-credentials/${made.credential.id}/rotate`, "POST", f.admin));
    assert.equal((await f.raw("companion/session", "GET", bearer)).status, 401, "the old secret stops at once");
    const fresh = { authorization: `Bearer ${rotated.token}`, "x-mc-request": "1" };
    assert.equal((await f.raw("companion/session", "GET", fresh)).status, 200);
    assert.equal((await f.raw(`companion-credentials/${made.credential.id}/revoke`, "POST", second)).status, 200, "any operator may revoke");
    assert.equal((await f.raw("companion/session", "GET", fresh)).status, 401);
    const actions = (f.h.db.prepare("select action from audit_log").all() as { action: string }[]).map((a) => a.action);
    for (const a of ["Companion credential created", "Companion credential first used", "Companion credential rotated", "Companion credential revoked", "Companion credential refused"]) assert.ok(actions.includes(a), a);
  } finally { f.close(); }
});

it("through the host: expiry is enforced, and other credentials (session, viewer, collector, worker) are refused on the companion routes", async () => {
  const clock = { t: T0 };
  const f = await host(clock);
  try {
    const json = async (r: Response) => (await r.json()) as any;
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC", expiresInDays: 1 }));
    const viewer = await json(await f.raw("viewer-devices", "POST", f.admin, { name: "Display" }));
    const collector = await json(await f.raw("collectors", "POST", f.op, { name: "Lenovo", platform: "ubuntu" }));
    const { token: enrolment } = await json(await f.raw("workers/enrolment", "POST", f.op, {}));
    const worker = await json(await f.raw("workers/enrol", "POST", { "content-type": "application/json" }, { token: enrolment, name: "Desktop" }));
    assert.match(worker.workerId, /^wk-/);
    const workerAuth = `Bearer ${worker.workerId}.${worker.secret}`;
    assert.equal((await f.raw("workers/heartbeat", "POST", { authorization: workerAuth, "content-type": "application/json" }, { resources: { ramFreeBytes: 1, ramTotalBytes: 2, vramFreeBytes: 1, vramTotalBytes: 2, gpuUtil: 0, mode: "Dev", at: clock.t }, executors: [], running: [] })).status, 200, "a real, working worker credential");
    for (const [what, headers] of [["session", { cookie: f.cookie }], ["viewer token", { authorization: `Bearer ${viewer.token}` }], ["collector", { authorization: `Bearer ${collector.token}` }], ["worker", { authorization: workerAuth }], ["nothing", {}]] as const) {
      assert.equal((await f.raw("companion/session", "GET", headers)).status, 401, what);
      assert.equal((await f.raw("companion/approvals", "GET", headers)).status, 401, what);
      assert.equal((await f.raw("companion/ozo/conversations", "POST", { ...headers, "x-mc-request": "1" }, { title: "x", model: "fixture:local", personality: "classic", detail: "standard", useMemory: false })).status, 401, what);
    }
    assert.equal((await f.raw("office/companion", "GET", { authorization: `Bearer ${made.token}` })).status, 401, "not a viewer token either");
    assert.equal((await f.raw("companion/session", "GET", { authorization: `Bearer ${made.token}` })).status, 200);
    clock.t += DAY;
    assert.equal((await f.raw("companion/session", "GET", { authorization: `Bearer ${made.token}` })).status, 401, "expired after the chosen day");
  } finally { f.close(); }
});

it("through the host: an interactive credential opens nothing outside /api/v1/companion/: elsewhere it gets exactly what an anonymous caller gets", async () => {
  const f = await host({ t: T0 });
  try {
    const made = (await (await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" })).json()) as { token: string };
    const headersOf = (r: Response) => JSON.stringify([...r.headers].sort());
    let probes = 0;
    for (const [method, path] of everyRoute.filter(([, p]) => !p.startsWith("companion/"))) {
      for (const header of [{}, { "x-mc-request": "1" }] as Record<string, string>[]) {
        const anonymous = await f.raw(path, method, header);
        const withToken = await f.raw(path, method, { ...header, authorization: `Bearer ${made.token}` });
        probes += 1;
        assert.equal(withToken.status, anonymous.status, `${method} ${path}`);
        assert.equal(headersOf(withToken), headersOf(anonymous), `${method} ${path} headers`);
        assert.equal(await withToken.text(), await anonymous.text(), `${method} ${path} body`);
      }
    }
    assert.ok(probes > 200, String(probes));
  } finally { f.close(); }
});

it("through the host: the companion never reads saved memory, and a conversation it creates never uses memory", async () => {
  const calls = { n: 0 };
  const f = await host({ t: T0 }, { calls });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    assert.equal((await f.raw("platform/modules/assistant", "PUT", f.op, { enabled: true, viewerRead: false })).status, 200);
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" }));
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    // The operator, in the browser, has memory on, a saved memory and a conversation that uses memory.
    assert.equal((await f.raw("ozo/memory-settings", "PUT", f.op, { enabled: true })).status, 200);
    const saved = await json(await f.raw("ozo/memories", "POST", f.op, { text: "A private saved memory", category: "fact", confirmed: true }));
    assert.ok(saved.id && saved.version, JSON.stringify(saved));
    const mine = await json(await f.raw("ozo/conversations", "POST", f.op, { title: "Mine", model: "fixture:local", personality: "classic", detail: "standard", useMemory: true }));
    const turns = () => (f.h.db.prepare("select count(*) as n from ozo_turns").get() as { n: number }).n;
    const before = turns();
    for (const memories of [[{ id: saved.id, version: saved.version }], [{ id: "x", version: 1 }], "all", {}] as unknown[]) {
      const refused = await f.raw(`companion/ozo/conversations/${mine.id}/generate`, "POST", bearer, { requestKey: crypto.randomUUID(), prompt: "What do you remember?", critical: false, memories });
      assert.deepEqual([refused.status, await refused.json()], [400, { error: "memory_not_allowed" }], JSON.stringify(memories));
    }
    assert.equal(calls.n, 0, "the provider was never called");
    assert.equal(turns(), before, "nothing was recorded");
    // A conversation the companion creates has memory off, whatever it asks for.
    const created = await json(await f.raw("companion/ozo/conversations", "POST", bearer, { title: "From the desk", model: "fixture:local", personality: "classic", detail: "standard", useMemory: true }));
    assert.equal((f.h.db.prepare("select use_memory from ozo_chats where id = ?").get(created.id) as { use_memory: number }).use_memory, 0);
    // With no memory, generation works and the saved memory is not in what it sent.
    const reply = await f.raw(`companion/ozo/conversations/${created.id}/generate`, "POST", bearer, { requestKey: crypto.randomUUID(), prompt: "Hello", critical: false, memories: [] });
    assert.match(await reply.text(), /"type":"completed"/);
    assert.equal(calls.n, 1);
  } finally { f.close(); }
});

it("through the host: an approval whose task was cancelled after the list was read is refused, and nothing is recorded as granted", async () => {
  const f = await host({ t: T0 });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" }));
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    await f.raw("agents/gates", "PUT", f.op, { register: true, schedule: true, execute: true });
    await f.raw("agents/agents", "POST", f.op, { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await f.raw("agents/budgets", "PUT", f.op, { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const newTask = async (title: string) => json(await f.raw("agents/tasks", "POST", f.op, { agentId: "builder", title, input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, review: { reviewer: "owner" } }));
    const task = await newTask("Send the welcome note");
    const ap = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: task.id, action: "send_message" }));
    const listed = (await json(await f.raw("companion/approvals", "GET", bearer))).approvals[0];
    assert.equal(listed.id, ap.id);
    assert.equal((await f.raw(`agents/tasks/${task.id}/cancel`, "POST", f.op, {})).status, 200);
    const refused = await f.raw(`companion/approvals/${ap.id}/decide`, "POST", bearer, { grant: true, version: listed.version });
    assert.deepEqual([refused.status, await refused.json()], [409, { error: "task_not_active" }]);
    const row = f.h.db.prepare("select state, decided_by from agent_approvals where id = ?").get(ap.id) as { state: string; decided_by: string | null };
    assert.notEqual(row.state, "granted");
    assert.equal(row.decided_by, null);
    assert.equal(f.h.db.prepare("select 1 from audit_log where action = 'Agent approval granted'").get(), undefined, "nothing audited as granted");
    assert.equal((await json(await f.raw("companion/approvals", "GET", bearer))).approvals.length, 0, "no longer offered");

    // A task changed after the list was read (a different attempt) is refused as stale too.
    const other = await newTask("Publish the page");
    const ap2 = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: other.id, action: "publish" }));
    const v2 = (await json(await f.raw("companion/approvals", "GET", bearer))).approvals[0].version;
    f.h.db.prepare("update agent_tasks set title = 'Publish a different page' where id = ?").run(other.id);
    assert.deepEqual(await (await f.raw(`companion/approvals/${ap2.id}/decide`, "POST", bearer, { grant: true, version: v2 })).json(), { error: "stale" });
    assert.equal((f.h.db.prepare("select state from agent_approvals where id = ?").get(ap2.id) as { state: string }).state, "pending");
    // Refusing with the current version records the denial and cancels the task, as the Agents page would.
    const v3 = (await json(await f.raw("companion/approvals", "GET", bearer))).approvals[0].version;
    assert.equal((await f.raw(`companion/approvals/${ap2.id}/decide`, "POST", bearer, { grant: false, version: v3 })).status, 200);
    assert.equal((await json(await f.raw("agents/state", "GET", { cookie: f.cookie }))).tasks.find((t: any) => t.id === other.id).state, "cancelled");
    assert.ok(f.h.db.prepare("select 1 from audit_log where action = 'Agent approval denied' and detail like ?").get(`%(companion ${made.credential.id})`));
  } finally { f.close(); }
});

it("through the host: the companion cannot generate in or cancel another operator's conversation", async () => {
  const calls = { n: 0 };
  const f = await host({ t: T0 }, { calls });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    assert.equal((await f.raw("platform/modules/assistant", "PUT", f.op, { enabled: true, viewerRead: false })).status, 200);
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" }));
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    f.addOperator("second@localhost");
    const second = await f.signIn("second@localhost");
    const theirs = await json(await f.raw("ozo/conversations", "POST", second, { title: "Theirs", model: "fixture:local", personality: "classic", detail: "standard", useMemory: false }));
    const snapshot = () => JSON.stringify([f.h.db.prepare("select * from ozo_chats where id = ?").get(theirs.id), f.h.db.prepare("select * from ozo_turns where chat_id = ?").all(theirs.id)]);
    const before = snapshot();
    const gen = await f.raw(`companion/ozo/conversations/${theirs.id}/generate`, "POST", bearer, { requestKey: crypto.randomUUID(), prompt: "Hello", critical: false, memories: [] });
    assert.equal(gen.status, 404);
    assert.equal((await f.raw(`companion/ozo/conversations/${theirs.id}/cancel`, "POST", bearer, {})).status, 404);
    assert.equal((await f.raw(`companion/ozo/conversations/${theirs.id}`, "GET", bearer)).status, 404);
    assert.equal(calls.n, 0, "the provider was never called");
    assert.equal(snapshot(), before, "their conversation is unchanged");
  } finally { f.close(); }
});

it("a copy of the database started as a second host refuses the original tokens; restored onto the same host they keep working", async () => {
  const clock = { t: T0 };
  const first = await host(clock);
  const made = (await (await first.raw("companion-credentials", "POST", first.admin, { name: "Desk PC" })).json()) as { token: string };
  const bearer = { authorization: `Bearer ${made.token}` };
  assert.equal((await first.raw("companion/session", "GET", bearer)).status, 200);
  const hostId = ((await (await first.raw("companion/session", "GET", bearer)).json()) as { hostId: string }).hostId;
  first.close();
  const db = join(first.dataDir, "mission.sqlite");
  const backup = mkdtempSync(join(tmpdir(), "companion-backup-"));
  dirs.push(backup);
  for (const suffix of ["", "-wal", "-shm"]) if (existsSync(db + suffix)) copyFileSync(db + suffix, join(backup, `mission.sqlite${suffix}`));
  assert.equal(existsSync(join(backup, companionKeyFile)), false, "the key is not part of the database copy");

  // A second machine started from the copy: its own key, so a different identity, and the original tokens fail.
  const elsewhere = mkdtempSync(join(tmpdir(), "companion-second-"));
  dirs.push(elsewhere);
  for (const suffix of ["", "-wal", "-shm"]) if (existsSync(join(backup, `mission.sqlite${suffix}`))) copyFileSync(join(backup, `mission.sqlite${suffix}`), join(elsewhere, `mission.sqlite${suffix}`));
  const second = await host(clock, { dataDir: elsewhere });
  try {
    assert.equal((await second.raw("companion/session", "GET", bearer)).status, 401, "refused by a second host started from a copy");
    const listed = (await (await second.raw("companion-credentials", "GET", second.admin)).json()) as { hostId: string; credentials: unknown[] };
    assert.notEqual(listed.hostId, hostId);
    assert.equal(listed.credentials.length, 1, "the record came across; it simply does not work here and must be issued again");
  } finally { second.close(); }

  // The same machine restored from the copy: the key file is still in its data directory, so the tokens keep working.
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(db + suffix, { force: true });
    if (existsSync(join(backup, `mission.sqlite${suffix}`))) copyFileSync(join(backup, `mission.sqlite${suffix}`), db + suffix);
  }
  const restored = await host(clock, { dataDir: first.dataDir });
  try {
    assert.equal((await restored.raw("companion/session", "GET", bearer)).status, 200, "restored onto the same host");
  } finally { restored.close(); }
});
