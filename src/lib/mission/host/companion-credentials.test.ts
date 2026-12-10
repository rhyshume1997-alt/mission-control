import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, it } from "node:test";
import { applyMigrations } from "./db.ts";
import { createMissionHost } from "./router.ts";
import { companionActor, companionKeyFile, companionLimits, companionRevokedFile, createCompanionCredentials } from "./companion-credentials.ts";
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

/** A provider that keeps streaming until it is stopped, and records that it was. */
function slowProvider(state: { n: number; aborted: number }): OzoProvider {
  const model = { name: "fixture:local", digest: "a".repeat(64) };
  return {
    models: async () => [model],
    chat: async (_m, _messages, hooks) => {
      state.n += 1;
      hooks.signal.addEventListener("abort", () => { state.aborted += 1; }, { once: true });
      hooks.started();
      for (let i = 0; i < 400; i++) {
        hooks.signal.throwIfAborted();
        hooks.delta(".");
        await new Promise((r) => setTimeout(r, 25));
      }
      hooks.terminated();
    },
  };
}

async function host(clock: { t: number }, options: { dataDir?: string; calls?: { n: number }; provider?: OzoProvider } = {}) {
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), "companion-cred-"));
  if (!options.dataDir) dirs.push(dataDir);
  const h = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: PASSWORD, previewSession: false, sessionMs: 3_600_000, now: () => clock.t, agentsLive: true, agentsWorkerLive: true }, { provider: options.provider ?? provider(options.calls) });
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

// ---- Second review (ChatGPT, 10 December 2026): denial, binding, memory inside Ozo, revocation mid-reply ----

it("through the host: only a task waiting for approval is offered or decided; a queued or running task's approval is refused and nothing changes", async () => {
  const f = await host({ t: T0 });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" }));
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    await f.raw("agents/gates", "PUT", f.op, { register: true, schedule: true, execute: true });
    await f.raw("agents/agents", "POST", f.op, { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await f.raw("agents/budgets", "PUT", f.op, { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const newTask = async (title: string) => json(await f.raw("agents/tasks", "POST", f.op, { agentId: "builder", title, input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, review: { reviewer: "owner" } }));
    const state = (id: string) => (f.h.db.prepare("select state from agent_tasks where id = ?").get(id) as { state: string }).state;
    const approval = (id: string) => ({ ...(f.h.db.prepare("select state, decided_by from agent_approvals where id = ?").get(id) as { state: string; decided_by: string | null }) });
    const audited = () => Number((f.h.db.prepare("select count(*) as n from audit_log where action like 'Agent approval %'").get() as { n: number }).n);

    const task = await newTask("Send the welcome note");
    const ap = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: task.id, action: "send_message" }));
    const listed = (await json(await f.raw("companion/approvals", "GET", bearer))).approvals[0];
    assert.equal(listed.task.state, "awaiting_approval");
    assert.equal(listed.task.route, "worker-codex / default", "the model route is shown");
    assert.equal(typeof listed.task.params, "string");

    // The task moves on (picked up, or released elsewhere) after the list was read: a decision is refused for queued and
    // running alike, nothing is recorded, the task is not touched, and it is no longer offered.
    for (const moved of ["running", "queued"]) {
      f.h.db.prepare("update agent_tasks set state = ? where id = ?").run(moved, task.id);
      assert.equal((await json(await f.raw("companion/approvals", "GET", bearer))).approvals.length, 0, `${moved}: not offered`);
      const before = audited();
      for (const grant of [false, true]) {
        const r = await f.raw(`companion/approvals/${ap.id}/decide`, "POST", bearer, { grant, version: listed.version });
        assert.deepEqual([r.status, await r.json()], [409, { error: "task_not_active" }], `${moved}, grant ${grant}`);
      }
      assert.deepEqual(approval(ap.id), { state: "pending", decided_by: null }, `${moved}: the approval is untouched`);
      assert.equal(state(task.id), moved, `${moved}: the task is untouched`);
      assert.equal(audited(), before, `${moved}: nothing audited`);
    }

    // Race with the Agents page: the operator grants there first; the companion's later denial is refused, not applied.
    f.h.db.prepare("update agent_tasks set state = 'awaiting_approval' where id = ?").run(task.id);
    const v = (await json(await f.raw("companion/approvals", "GET", bearer))).approvals[0].version;
    assert.equal((await f.raw(`agents/approvals/${ap.id}/decide`, "POST", f.op, { grant: true })).status, 200);
    const late = await f.raw(`companion/approvals/${ap.id}/decide`, "POST", bearer, { grant: false, version: v });
    assert.deepEqual([late.status, await late.json()], [409, { error: "already_decided" }]);
    assert.equal(state(task.id), "queued", "the first decision stands");

    // And the other way round: the companion denies first, the task is cancelled and cannot run.
    const second = await newTask("Publish the page");
    const ap2 = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: second.id, action: "publish" }));
    const v2 = (await json(await f.raw("companion/approvals", "GET", bearer))).approvals[0].version;
    assert.equal((await f.raw(`companion/approvals/${ap2.id}/decide`, "POST", bearer, { grant: false, version: v2 })).status, 200);
    assert.equal(state(second.id), "cancelled");
    assert.equal((await f.raw(`agents/approvals/${ap2.id}/decide`, "POST", f.op, { grant: true })).status, 409, "a later grant on the Agents page is refused");
    assert.equal(state(second.id), "cancelled");
  } finally { f.close(); }
});

it("through the host: the approval version covers what runs, not only what is shown (route, parameters, budget, limits)", async () => {
  const f = await host({ t: T0 });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" }));
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    await f.raw("agents/gates", "PUT", f.op, { register: true, schedule: true, execute: true });
    await f.raw("agents/agents", "POST", f.op, { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await f.raw("agents/budgets", "PUT", f.op, { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const changes: [string, string][] = [
      ["route", `'{"providerId":"worker-claude","modelId":"default"}'`],
      ["params", `'{"project":"another"}'`],
      ["budget_request", `'{"tokens":90000}'`],
      ["timeout_ms", "timeout_ms + 1"],
      ["max_attempts", "max_attempts + 1"],
      ["kind", "kind || 'x'"],
      ["input", "input || ' and delete everything'"],
    ];
    for (const [column, value] of changes) {
      const task = await json(await f.raw("agents/tasks", "POST", f.op, { agentId: "builder", title: `Task ${column}`, input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, review: { reviewer: "owner" } }));
      const ap = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: task.id, action: "publish" }));
      const listed = (await json(await f.raw("companion/approvals", "GET", bearer))).approvals.find((a: any) => a.id === ap.id);
      f.h.db.prepare(`update agent_tasks set ${column} = ${value} where id = ?`).run(task.id);
      const r = await f.raw(`companion/approvals/${ap.id}/decide`, "POST", bearer, { grant: true, version: listed.version });
      assert.deepEqual([r.status, await r.json()], [409, { error: "stale" }], column);
      assert.equal((f.h.db.prepare("select state from agent_approvals where id = ?").get(ap.id) as { state: string }).state, "pending", column);
      f.h.db.prepare("update agent_tasks set state = 'cancelled' where id = ?").run(task.id);
    }
  } finally { f.close(); }
});

it("through the host: inside Ozo, a device never sees a conversation that uses memory, never creates one, and cannot ask for memory or agent activity", async () => {
  const calls = { n: 0 };
  const f = await host({ t: T0 }, { calls });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    assert.equal((await f.raw("platform/modules/assistant", "PUT", f.op, { enabled: true, viewerRead: false })).status, 200);
    assert.equal((await f.raw("ozo/memory-settings", "PUT", f.op, { enabled: true })).status, 200);
    const withMemory = await json(await f.raw("ozo/conversations", "POST", f.op, { title: "Remembers", model: "fixture:local", personality: "classic", detail: "standard", useMemory: true }));
    assert.equal((f.h.db.prepare("select use_memory from ozo_chats where id = ?").get(withMemory.id) as { use_memory: number }).use_memory, 1);
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" }));
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };

    const listed = await json(await f.raw("companion/ozo/conversations", "GET", bearer));
    assert.equal(listed.rows.some((c: any) => c.id === withMemory.id), false, "not listed");
    assert.equal((await json(await f.raw("ozo/conversations", "GET", f.op))).rows.some((c: any) => c.id === withMemory.id), true, "the browser still lists it");
    assert.equal((await f.raw(`companion/ozo/conversations/${withMemory.id}`, "GET", bearer)).status, 404);
    assert.equal((await f.raw(`companion/ozo/conversations/${withMemory.id}/generate`, "POST", bearer, { requestKey: crypto.randomUUID(), prompt: "What do you remember?", critical: false, memories: [] })).status, 404);
    assert.equal((await f.raw(`companion/ozo/conversations/${withMemory.id}/cancel`, "POST", bearer, {})).status, 404);

    const created = await json(await f.raw("companion/ozo/conversations", "POST", bearer, { title: "From the desk", model: "fixture:local", personality: "classic", detail: "standard", useMemory: true }));
    assert.equal((f.h.db.prepare("select use_memory from ozo_chats where id = ?").get(created.id) as { use_memory: number }).use_memory, 0, "created without memory whatever was asked");
    const activity = await f.raw(`companion/ozo/conversations/${created.id}/generate`, "POST", bearer, { requestKey: crypto.randomUUID(), prompt: "What are the agents doing?", critical: false, memories: [], agentActivity: true });
    assert.deepEqual([activity.status, await activity.json()], [400, { error: "memory_not_allowed" }], "no agent-activity digest from a device");
    for (const [path, method] of [["companion/ozo/memories", "GET"], ["companion/ozo/memory-settings", "PUT"], [`companion/ozo/conversations/${created.id}`, "PUT"], [`companion/ozo/conversations/${created.id}`, "DELETE"]] as const)
      assert.equal((await f.raw(path, method, bearer, {})).status, 404, `${method} ${path}`);
    assert.equal(calls.n, 0, "the model was never called");
  } finally { f.close(); }
});

it("through the host: revoking the credential stops a reply already streaming, and cancelling another conversation leaves it running", async () => {
  const state = { n: 0, aborted: 0 };
  const f = await host({ t: T0 }, { provider: slowProvider(state) });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    assert.equal((await f.raw("platform/modules/assistant", "PUT", f.op, { enabled: true, viewerRead: false })).status, 200);
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" }));
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    const chat = async (title: string) => json(await f.raw("companion/ozo/conversations", "POST", bearer, { title, model: "fixture:local", personality: "classic", detail: "standard", useMemory: false }));
    const a = await chat("A");
    const b = await chat("B");
    const read = async (res: Response, until: (text: string) => boolean, ms = 5000) => {
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      const stop = Date.now() + ms;
      while (Date.now() < stop && !until(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
      return { text, reader };
    };

    const res = await f.raw(`companion/ozo/conversations/${a.id}/generate`, "POST", bearer, { requestKey: crypto.randomUUID(), prompt: "Count", critical: false, memories: [] });
    assert.equal(res.status, 200);
    const first = await read(res, (t) => (t.match(/"delta"/g) ?? []).length >= 3);
    assert.ok((first.text.match(/"delta"/g) ?? []).length >= 3, "streaming");

    // Cancelling a different conversation does not touch this one.
    assert.equal((await f.raw(`companion/ozo/conversations/${b.id}/cancel`, "POST", bearer, {})).status, 200);
    let more = "";
    const decoder = new TextDecoder();
    for (let i = 0; i < 3; i++) more += decoder.decode((await first.reader.read()).value);
    assert.match(more, /"delta"/, "still streaming after another conversation was cancelled");
    assert.equal(state.aborted, 0);

    // Revoked on the host while the reply streams: the reply stops within the recheck, and the model is stopped.
    assert.equal((await f.raw(`companion-credentials/${made.credential.id}/revoke`, "POST", f.admin, {})).status, 200);
    let rest = "";
    const stop = Date.now() + 5000;
    while (Date.now() < stop) {
      const { value, done } = await first.reader.read();
      if (done) break;
      rest += decoder.decode(value);
    }
    assert.ok(Date.now() < stop, "the stream ended");
    assert.match(rest, /"type":"cancelled"/);
    assert.equal(state.aborted, 1, "the model call was aborted");
    assert.equal((await f.raw("companion/session", "GET", bearer)).status, 401, "and nothing more is accepted");
  } finally { f.close(); }
});

it("rollback: a database from before 0045 restored on the same machine (key file still there) and upgraded again holds no credentials, and earlier tokens are refused", async () => {
  const clock = { t: T0 };
  const first = await host(clock);
  const made = (await (await first.raw("companion-credentials", "POST", first.admin, { name: "Desk PC" })).json()) as { token: string };
  const bearer = { authorization: `Bearer ${made.token}` };
  assert.equal((await first.raw("companion/session", "GET", bearer)).status, 200);
  first.close();
  // What the pre-upgrade backup holds: the same database without 0045's tables or its record.
  const conn = new DatabaseSync(join(first.dataDir, "mission.sqlite"));
  conn.exec("drop table companion_credentials; drop table host_identity; delete from schema_migrations where name = '0045_companion_credentials.sql'");
  conn.close();
  assert.equal(existsSync(join(first.dataDir, companionKeyFile)), true, "the key file is still on this machine");
  const again = await host(clock, { dataDir: first.dataDir });
  try {
    assert.equal((await again.raw("companion/session", "GET", bearer)).status, 401, "a new host identity: the old token is refused");
    const listed = (await (await again.raw("companion-credentials", "GET", again.admin)).json()) as { credentials: unknown[] };
    assert.deepEqual(listed.credentials, [], "no misleading active records");
  } finally { again.close(); }
});

// ---- Independent review (Codex, 10 December 2026) ----

it("through the host: a conversation that ever used saved memory stays hidden from a device after memory is switched off", async () => {
  const calls = { n: 0 };
  const f = await host({ t: T0 }, { calls });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    assert.equal((await f.raw("platform/modules/assistant", "PUT", f.op, { enabled: true, viewerRead: false })).status, 200);
    assert.equal((await f.raw("ozo/memory-settings", "PUT", f.op, { enabled: true })).status, 200);
    const memory = await json(await f.raw("ozo/memories", "POST", f.op, { text: "FIXTURE: a private fact", category: "fact", confirmed: true }));
    const conv = await json(await f.raw("ozo/conversations", "POST", f.op, { title: "Remembers", model: "fixture:local", personality: "classic", detail: "standard", useMemory: true }));
    const gen = await f.raw(`ozo/conversations/${conv.id}/generate`, "POST", f.op, { requestKey: crypto.randomUUID(), prompt: "Use it", critical: false, memories: [{ id: memory.id, version: memory.version }] });
    assert.equal(gen.status, 200);
    await gen.text();
    assert.equal(calls.n, 1);
    assert.equal((await f.raw(`ozo/conversations/${conv.id}`, "PUT", f.op, { title: "Remembers", model: "fixture:local", personality: "classic", detail: "standard", useMemory: false })).status, 200);
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" }));
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    assert.equal((await json(await f.raw("companion/ozo/conversations", "GET", bearer))).rows.some((c: any) => c.id === conv.id), false, "not listed");
    assert.equal((await f.raw(`companion/ozo/conversations/${conv.id}`, "GET", bearer)).status, 404, "its replies cannot be read");
    assert.equal((await f.raw(`companion/ozo/conversations/${conv.id}/generate`, "POST", bearer, { requestKey: crypto.randomUUID(), prompt: "Repeat it", critical: false, memories: [] })).status, 404);
    assert.equal(calls.n, 1, "no reply built on it");
  } finally { f.close(); }
});

it("through the host: memory switched on while a device's reply is being prepared stops it before the turn begins", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const model = { name: "fixture:local", digest: "a".repeat(64) };
  let chats = 0;
  let waiting = false;
  const gated: OzoProvider = { models: async () => { if (waiting) await gate; return [model]; }, chat: async (_m, _x, hooks) => { chats += 1; hooks.started(); hooks.delta("x"); hooks.terminated(); } };
  const f = await host({ t: T0 }, { provider: gated });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    assert.equal((await f.raw("platform/modules/assistant", "PUT", f.op, { enabled: true, viewerRead: false })).status, 200);
    assert.equal((await f.raw("ozo/memory-settings", "PUT", f.op, { enabled: true })).status, 200);
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" }));
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    const conv = await json(await f.raw("companion/ozo/conversations", "POST", bearer, { title: "Desk", model: "fixture:local", personality: "classic", detail: "standard", useMemory: false }));
    waiting = true;
    const pending = f.raw(`companion/ozo/conversations/${conv.id}/generate`, "POST", bearer, { requestKey: crypto.randomUUID(), prompt: "Hello", critical: false, memories: [] });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((await f.raw(`ozo/conversations/${conv.id}`, "PUT", f.op, { title: "Desk", model: "fixture:local", personality: "classic", detail: "standard", useMemory: true })).status, 200);
    release();
    const res = await pending;
    assert.equal(res.status, 404);
    assert.equal(chats, 0, "the model was never called");
    assert.equal((f.h.db.prepare("select count(*) as n from ozo_turns where chat_id = ?").get(conv.id) as { n: number }).n, 0, "no turn was begun");
  } finally { f.close(); }
});

it("through the host: a task waiting for two approvals is released only by the last grant, and old records never hide one that counts", async () => {
  const f = await host({ t: T0 });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" }));
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    await f.raw("agents/gates", "PUT", f.op, { register: true, schedule: true, execute: true });
    await f.raw("agents/agents", "POST", f.op, { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await f.raw("agents/budgets", "PUT", f.op, { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const newTask = async (title: string) => json(await f.raw("agents/tasks", "POST", f.op, { agentId: "builder", title, input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, review: { reviewer: "owner" } }));
    const state = (id: string) => (f.h.db.prepare("select state from agent_tasks where id = ?").get(id) as { state: string }).state;
    const list = async () => (await json(await f.raw("companion/approvals", "GET", bearer))).approvals as any[];

    const task = await newTask("Send and publish");
    const send = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: task.id, action: "send_message" }));
    const publish = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: task.id, action: "publish" }));
    const first = (await list()).find((a) => a.id === send.id);
    assert.equal((await f.raw(`companion/approvals/${send.id}/decide`, "POST", bearer, { grant: true, version: first.version })).status, 200);
    assert.equal(state(task.id), "awaiting_approval", "still waiting for the second approval");
    const second = (await list()).find((a) => a.id === publish.id);
    assert.ok(second, "the second is still offered");
    assert.equal((await f.raw(`companion/approvals/${publish.id}/decide`, "POST", bearer, { grant: true, version: second.version })).status, 200);
    assert.equal(state(task.id), "queued", "released by the last grant");

    // Sixty stale records (a running task's, older) do not push a real one out of the list.
    const running = await newTask("Already running");
    f.h.db.prepare("update agent_tasks set state = 'running' where id = ?").run(running.id);
    const insert = f.h.db.prepare("insert into agent_approvals values (?,?,?,?,?,?,?,null,null)");
    for (let i = 0; i < 60; i++) insert.run(`ap-old${String(i).padStart(4, "0")}`, running.id, "publish", "0".repeat(64), "pending", T0 - 1000 + i, T0 + 3_600_000);
    const waiting = await newTask("Waiting");
    const ap = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: waiting.id, action: "publish" }));
    assert.deepEqual((await list()).map((a) => a.id), [ap.id]);
  } finally { f.close(); }
});

it("a database restored on the same machine from before a revocation or a rotation does not bring the old secret back", async () => {
  const clock = { t: T0 };
  const first = await host(clock);
  const json = async (r: Response) => (await r.json()) as any;
  const a = await json(await first.raw("companion-credentials", "POST", first.admin, { name: "Revoked later" }));
  const b = await json(await first.raw("companion-credentials", "POST", first.admin, { name: "Rotated later" }));
  first.close();
  const db = join(first.dataDir, "mission.sqlite");
  const snapshot = mkdtempSync(join(tmpdir(), "companion-snap-"));
  dirs.push(snapshot);
  for (const s of ["", "-wal", "-shm"]) if (existsSync(db + s)) copyFileSync(db + s, join(snapshot, `mission.sqlite${s}`));
  const second = await host(clock, { dataDir: first.dataDir });
  assert.equal((await second.raw(`companion-credentials/${a.credential.id}/revoke`, "POST", second.admin, {})).status, 200);
  assert.equal((await second.raw(`companion-credentials/${b.credential.id}/rotate`, "POST", second.admin, {})).status, 200);
  second.close();
  for (const s of ["", "-wal", "-shm"]) {
    rmSync(db + s, { force: true });
    if (existsSync(join(snapshot, `mission.sqlite${s}`))) copyFileSync(join(snapshot, `mission.sqlite${s}`), db + s);
  }
  const third = await host(clock, { dataDir: first.dataDir });
  try {
    const listed = await json(await third.raw("companion-credentials", "GET", third.admin));
    assert.equal(listed.credentials.filter((c: any) => c.state === "active").length, 2, "the restored rows say active");
    assert.equal((await third.raw("companion/session", "GET", { authorization: `Bearer ${a.token}` })).status, 401, "the revoked secret stays revoked");
    assert.equal((await third.raw("companion/session", "GET", { authorization: `Bearer ${b.token}` })).status, 401, "the secret replaced by the rotation stays replaced");
  } finally { third.close(); }
});

it("a key without its revocation list is not used: nothing is issued or accepted until both are restored", async () => {
  const clock = { t: T0 };
  const first = await host(clock);
  const made = (await (await first.raw("companion-credentials", "POST", first.admin, { name: "Desk PC" })).json()) as { token: string };
  first.close();
  rmSync(join(first.dataDir, companionRevokedFile));
  const second = await host(clock, { dataDir: first.dataDir });
  try {
    assert.equal((await second.raw("companion/session", "GET", { authorization: `Bearer ${made.token}` })).status, 401);
    assert.equal((await second.raw("companion-credentials", "POST", second.admin, { name: "New" })).status, 503);
    assert.equal(existsSync(join(first.dataDir, companionRevokedFile)), false, "not silently recreated empty");
  } finally { second.close(); }
});

// ---- Independent review, second pass (Codex, 10 December 2026) ----

it("through the host: an approval that expired unanswered keeps the task waiting, one from an earlier attempt does not, and the Agents page follows the same rule", async () => {
  const clock = { t: T0 };
  const f = await host(clock);
  try {
    const json = async (r: Response) => (await r.json()) as any;
    const made = await json(await f.raw("companion-credentials", "POST", f.admin, { name: "Desk PC" }));
    const bearer = { authorization: `Bearer ${made.token}`, "x-mc-request": "1" };
    await f.raw("agents/gates", "PUT", f.op, { register: true, schedule: true, execute: true });
    await f.raw("agents/agents", "POST", f.op, { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await f.raw("agents/budgets", "PUT", f.op, { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const newTask = async (title: string) => json(await f.raw("agents/tasks", "POST", f.op, { agentId: "builder", title, input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, review: { reviewer: "owner" } }));
    const state = (id: string) => (f.h.db.prepare("select state from agent_tasks where id = ?").get(id) as { state: string }).state;
    const listed = async (id: string) => (await json(await f.raw("companion/approvals", "GET", bearer))).approvals.find((a: any) => a.id === id);

    // Expired unanswered: running out the clock is not consent.
    const a = await newTask("Two approvals, one lapses");
    const keep = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: a.id, action: "send_message" }));
    const lapse = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: a.id, action: "publish" }));
    f.h.db.prepare("update agent_approvals set expires_at = ? where id = ?").run(clock.t - 1, lapse.id);
    assert.equal((await f.raw(`companion/approvals/${keep.id}/decide`, "POST", bearer, { grant: true, version: (await listed(keep.id)).version })).status, 200);
    assert.equal(state(a.id), "awaiting_approval");

    // A pending record from an earlier attempt does not strand a current grant.
    const b = await newTask("Old record");
    const current = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: b.id, action: "publish" }));
    f.h.db.prepare("insert into agent_approvals values (?,?,?,?,?,?,?,null,null)").run("ap-oldattempt01", b.id, "send_message", createHash("sha256").update(`${b.id}|send_message|7`).digest("hex"), "pending", clock.t - 10, clock.t + 3_600_000);
    assert.equal((await f.raw(`companion/approvals/${current.id}/decide`, "POST", bearer, { grant: true, version: (await listed(current.id)).version })).status, 200);
    assert.equal(state(b.id), "queued");

    // The Agents page: a grant with another approval still pending leaves the task waiting; the last grant releases it.
    const c = await newTask("Web, two approvals");
    const one = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: c.id, action: "send_message" }));
    const two = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: c.id, action: "publish" }));
    assert.equal((await f.raw(`agents/approvals/${one.id}/decide`, "POST", f.op, { grant: true })).status, 200);
    assert.equal(state(c.id), "awaiting_approval");
    assert.equal((await f.raw(`agents/approvals/${two.id}/decide`, "POST", f.op, { grant: true })).status, 200);
    assert.equal(state(c.id), "queued");
  } finally { f.close(); }
});

it("a key found without its list stays unused even when the database holds no credentials (it may be an older snapshot)", async () => {
  const clock = { t: T0 };
  const first = await host(clock);
  first.close();
  rmSync(join(first.dataDir, companionRevokedFile));
  const second = await host(clock, { dataDir: first.dataDir });
  try {
    assert.equal((await second.raw("companion-credentials", "POST", second.admin, { name: "Desk PC" })).status, 503);
    assert.equal(existsSync(join(first.dataDir, companionRevokedFile)), false, "never paired with a new empty list");
  } finally { second.close(); }
});

it("a revocation is never refused: if the list cannot be written, it is recorded, nothing is accepted, and the next start puts it on the list", async () => {
  const clock = { t: T0 };
  const first = await host(clock);
  const json = async (r: Response) => (await r.json()) as any;
  const a = await json(await first.raw("companion-credentials", "POST", first.admin, { name: "Revoked" }));
  const b = await json(await first.raw("companion-credentials", "POST", first.admin, { name: "Kept" }));
  assert.equal((await first.raw("companion/session", "GET", { authorization: `Bearer ${b.token}` })).status, 200);
  const list = join(first.dataDir, companionRevokedFile);
  const saved = readFileSync(list, "utf8");
  rmSync(list);
  mkdirSync(list); // the list can no longer be written
  try {
    assert.equal((await first.raw(`companion-credentials/${a.credential.id}/revoke`, "POST", first.admin, {})).status, 200);
    const audit = first.h.db.prepare("select detail from audit_log where action = 'Companion credential revoked' order by id desc limit 1").get() as { detail: string };
    assert.match(audit.detail, /revocation list could not be written/);
    assert.equal((await first.raw("companion/session", "GET", { authorization: `Bearer ${a.token}` })).status, 401);
    assert.equal((await first.raw("companion/session", "GET", { authorization: `Bearer ${b.token}` })).status, 401, "nothing accepted until the list can be written");
  } finally { first.close(); }
  rmSync(list, { recursive: true });
  writeFileSync(list, saved);
  const second = await host(clock, { dataDir: first.dataDir });
  try {
    const hash = (second.h.db.prepare("select secret_hash from companion_credentials where id = ?").get(a.credential.id) as { secret_hash: string }).secret_hash;
    assert.ok(readFileSync(list, "utf8").includes(hash), "the next start put the revocation on the list");
    assert.equal((await second.raw("companion/session", "GET", { authorization: `Bearer ${b.token}` })).status, 200, "the other credential works again");
    assert.equal((await second.raw("companion/session", "GET", { authorization: `Bearer ${a.token}` })).status, 401);
  } finally { second.close(); }
});

it("a rotation that cannot list the old secret changes nothing, and the credential keeps working", async () => {
  const clock = { t: T0 };
  const first = await host(clock);
  try {
    const made = (await (await first.raw("companion-credentials", "POST", first.admin, { name: "Desk PC" })).json()) as { token: string; credential: { id: string } };
    const list = join(first.dataDir, companionRevokedFile);
    rmSync(list);
    mkdirSync(list);
    assert.equal((await first.raw(`companion-credentials/${made.credential.id}/rotate`, "POST", first.admin, {})).status, 503);
    assert.equal((await first.raw("companion/session", "GET", { authorization: `Bearer ${made.token}` })).status, 200);
  } finally { first.close(); }
});

it("through the host: a fresh request replaces an approval that expired unanswered", async () => {
  const clock = { t: T0 };
  const f = await host(clock);
  try {
    const json = async (r: Response) => (await r.json()) as any;
    await f.raw("agents/gates", "PUT", f.op, { register: true, schedule: true, execute: true });
    await f.raw("agents/agents", "POST", f.op, { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await f.raw("agents/budgets", "PUT", f.op, { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const task = await json(await f.raw("agents/tasks", "POST", f.op, { agentId: "builder", title: "Two", input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, review: { reviewer: "owner" } }));
    const keep = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: task.id, action: "send_message" }));
    const lapse = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: task.id, action: "publish" }));
    f.h.db.prepare("update agent_approvals set expires_at = ? where id = ?").run(clock.t - 1, lapse.id);
    assert.equal((await f.raw(`agents/approvals/${keep.id}/decide`, "POST", f.op, { grant: true })).status, 200);
    const state = () => (f.h.db.prepare("select state from agent_tasks where id = ?").get(task.id) as { state: string }).state;
    assert.equal(state(), "awaiting_approval");
    const again = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: task.id, action: "publish" }));
    assert.equal((await f.raw(`agents/approvals/${again.id}/decide`, "POST", f.op, { grant: true })).status, 200);
    assert.equal(state(), "queued", "the replacement grant releases it");
  } finally { f.close(); }
});

it("through the host: two live requests for the same action are each decided before the task is released", async () => {
  const f = await host({ t: T0 });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    await f.raw("agents/gates", "PUT", f.op, { register: true, schedule: true, execute: true });
    await f.raw("agents/agents", "POST", f.op, { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await f.raw("agents/budgets", "PUT", f.op, { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const task = await json(await f.raw("agents/tasks", "POST", f.op, { agentId: "builder", title: "Twice", input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, review: { reviewer: "owner" } }));
    const one = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: task.id, action: "publish" }));
    const two = await json(await f.raw("agents/approvals", "POST", f.op, { taskId: task.id, action: "publish" }));
    const state = () => (f.h.db.prepare("select state from agent_tasks where id = ?").get(task.id) as { state: string }).state;
    assert.equal((await f.raw(`agents/approvals/${one.id}/decide`, "POST", f.op, { grant: true })).status, 200);
    assert.equal(state(), "awaiting_approval", "the second request is still live");
    assert.equal((await f.raw(`agents/approvals/${two.id}/decide`, "POST", f.op, { grant: true })).status, 200);
    assert.equal(state(), "queued");
  } finally { f.close(); }
});
