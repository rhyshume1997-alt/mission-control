import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, it } from "node:test";
import { applyMigrations } from "./db.ts";
import { createMissionHost } from "./router.ts";
import { companionLimits, createCompanionCredentials } from "./companion-credentials.ts";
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
  const audits: { actor: string; action: string; detail: string }[] = [];
  const store = createCompanionCredentials(db, { clock: () => clock.t, audit: (actor, action, detail) => audits.push({ actor, action, detail }) });
  return { db, store, audits, user: { id: "u1", email: "operator@localhost" } };
}

it("issues a host-bound, expiring credential, stores only a salted digest, and refuses another host's token", () => {
  const clock = { t: T0 };
  const { db, store, audits, user } = memory(clock);
  const made = store.create({ name: "Desk PC" }, user);
  assert.ok(!("error" in made));
  const m = TOKEN.exec(made.token)!;
  assert.ok(m, made.token);
  assert.equal(m[1], store.hostId(), "the token carries this host's identity");
  assert.equal(made.credential.expiresAt, T0 + 90 * DAY, "90 days by default");
  assert.equal(made.credential.state, "active");
  assert.ok(made.token.length <= 256 && /^[A-Za-z0-9._-]+$/.test(made.token), "the companion's token check accepts it");
  const row = db.prepare("select * from companion_credentials").get() as Record<string, string>;
  assert.equal(row.secret_hash, createHash("sha256").update(`${row.salt}:${m[3]}`).digest("hex"));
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

it("expires, rotates (old secret stops at once) and revokes, all audited; a demoted owner's credential stops", () => {
  const clock = { t: T0 };
  const { db, store, audits, user } = memory(clock);
  const made = store.create({ name: "Desk PC", expiresInDays: 10 }, user) as { token: string; credential: { id: string } };
  const id = made.credential.id;
  clock.t += 10 * DAY;
  assert.deepEqual(store.authenticate(`Bearer ${made.token}`), { ok: false, status: 401 }, "expired");
  assert.equal(store.list()[0]!.state, "expired");
  const rotated = store.rotate(id, "operator@localhost")!;
  assert.ok(rotated);
  assert.equal(rotated.credential.expiresAt, clock.t + 10 * DAY, "rotation starts the expiry again");
  assert.deepEqual(store.authenticate(`Bearer ${made.token}`), { ok: false, status: 401 }, "the old secret stops at once");
  assert.ok(store.authenticate(`Bearer ${rotated.token}`).ok);
  db.prepare("update users set role = 'viewer' where id = 'u1'").run();
  assert.deepEqual(store.authenticate(`Bearer ${rotated.token}`), { ok: false, status: 401 }, "only an operator's credential works");
  db.prepare("update users set role = 'operator' where id = 'u1'").run();
  assert.equal(store.revoke(id, "operator@localhost"), true);
  assert.equal(store.revoke(id, "operator@localhost"), false);
  assert.equal(store.rotate(id, "operator@localhost"), null, "a revoked credential cannot be brought back by rotation");
  assert.deepEqual(store.authenticate(`Bearer ${rotated.token}`), { ok: false, status: 401 });
  const actions = audits.map((a) => a.action);
  for (const a of ["Companion credential created", "Companion credential first used", "Companion credential rotated", "Companion credential revoked", "Companion credential refused"]) assert.ok(actions.includes(a), a);
  // At most four active; expired and revoked ones free a place.
  const more = Array.from({ length: companionLimits.maxActive }, (_, i) => store.create({ name: `D${i}` }, user));
  assert.ok(more.every((x) => !("error" in x)));
  assert.deepEqual(store.create({ name: "Fifth" }, user), { error: "capacity" });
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
    const r = store.rotate(c.credential.id, "op")!;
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

function provider(): OzoProvider {
  const model = { name: "fixture:local", digest: "a".repeat(64) };
  return { models: async () => [model], chat: async (_m, _messages, hooks) => { hooks.started(); hooks.delta("Fixture answer"); hooks.terminated(); } };
}

async function host(clock: { t: number }) {
  const dataDir = mkdtempSync(join(tmpdir(), "companion-cred-"));
  dirs.push(dataDir);
  const h = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: PASSWORD, previewSession: false, sessionMs: 3_600_000, now: () => clock.t, agentsLive: true }, { provider: provider() });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: unknown) =>
    h.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: PASSWORD })).headers.get("set-cookie")!.split(";")[0]!;
  const op = { "x-mc-request": "1", cookie };
  const admin = { ...op, "sec-fetch-site": "same-origin" };
  return { h, raw, cookie, op, admin, close: () => h.close() };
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
    assert.deepEqual(pending.approvals.map((a: any) => [a.id, a.action, a.task.title]), [[ap.id, "send_message", "Send the welcome note"]]);
    assert.equal((await f.raw(`companion/approvals/${ap.id}/decide`, "POST", { authorization: bearer.authorization }, { grant: true })).status, 403, "a write needs the request header");
    assert.equal((await f.raw(`companion/approvals/${ap.id}/decide`, "POST", bearer, { grant: true })).status, 200);
    assert.equal((await f.raw(`companion/approvals/${ap.id}/decide`, "POST", bearer, { grant: true })).status, 409, "single use");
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
    const rotated = await json(await f.raw(`companion-credentials/${made.credential.id}/rotate`, "POST", f.admin));
    assert.equal((await f.raw("companion/session", "GET", bearer)).status, 401, "the old secret stops at once");
    const fresh = { authorization: `Bearer ${rotated.token}`, "x-mc-request": "1" };
    assert.equal((await f.raw("companion/session", "GET", fresh)).status, 200);
    assert.equal((await f.raw(`companion-credentials/${made.credential.id}/revoke`, "POST", f.admin)).status, 200);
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
    for (const [what, headers] of [["session", { cookie: f.cookie }], ["viewer token", { authorization: `Bearer ${viewer.token}` }], ["collector", { authorization: `Bearer ${collector.token}` }], ["nothing", {}]] as const)
      assert.equal((await f.raw("companion/session", "GET", headers)).status, 401, what);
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
