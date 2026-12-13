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
import { everyRoute } from "./route-probes.testkit.ts";
import { createHash } from "node:crypto";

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
  assert.match(String(row.salt), /^[0-9a-f]{32}$/);
  assert.equal(row.secret_hash, createHash("sha256").update(`${String(row.salt)}:${secret}`).digest("hex"), "the stored digest is SHA-256 of the stored salt and the issued secret");
  assert.notEqual(row.secret_hash, createHash("sha256").update(secret).digest("hex"), "not an unsalted digest");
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

it("failures never lock out a valid token: missing, malformed and unknown credentials, and a revoked device polling, only throttle themselves", () => {
  const clock = { t: T0 };
  const { store, audits } = memoryStore(clock);
  const made = store.create("Desktop", "op") as { token: string; device: { id: string } };
  const other = store.create("Old tablet", "op") as { token: string; device: { id: string } };
  store.revoke(other.device.id, "op");
  // Anonymous, malformed and unknown credentials share one bucket; they reach 429 and stay there for the window.
  const statuses: number[] = [];
  for (let i = 0; i < 2 * viewerDeviceLimits.failuresPerBucket; i++) statuses.push((store.authenticate(i % 3 === 0 ? null : i % 3 === 1 ? "Bearer nonsense" : `Bearer vd-0123456789abcdef.${fakeSecret("q")}`) as { status: number }).status);
  assert.equal(statuses.slice(0, viewerDeviceLimits.failuresPerBucket).every((x) => x === 401), true);
  assert.equal(statuses.slice(viewerDeviceLimits.failuresPerBucket).every((x) => x === 429), true, "failing callers are slowed");
  // A revoked device that keeps polling fills only its own bucket.
  for (let i = 0; i < 2 * viewerDeviceLimits.failuresPerBucket; i++) store.authenticate(`Bearer ${other.token}`);
  assert.deepEqual(store.authenticate(`Bearer ${other.token}`), { ok: false, status: 429 });
  // Guessing the live device's secret throttles the guesses, not the device.
  for (let i = 0; i < 2 * viewerDeviceLimits.failuresPerBucket; i++) store.authenticate(`Bearer ${made.device.id}.${fakeSecret("y")}`);
  assert.deepEqual(store.authenticate(`Bearer ${made.device.id}.${fakeSecret("y")}`), { ok: false, status: 429 });
  assert.ok(store.authenticate(`Bearer ${made.token}`).ok, "the valid token still works");
  // Past the global ceiling every failing caller gets 429, and the valid token still works.
  for (let i = 0; i < viewerDeviceLimits.failuresGlobal; i++) store.authenticate("Bearer nonsense");
  assert.ok(store.authenticate(`Bearer ${made.token}`).ok, "the valid token still works past the global ceiling");
  // The audit cap is separate: a handful of refusals itemised, one summary, nothing more however many fail.
  assert.equal(audits.filter((a) => a.action === "Viewer device refused").length, viewerDeviceLimits.auditedFailuresPerWindow);
  assert.equal(audits.filter((a) => a.action === "Viewer device failures not itemised").length, 1);
  clock.t += viewerDeviceLimits.windowMs;
  assert.equal((store.authenticate("Bearer nonsense") as { status: number }).status, 401, "a new window starts clean");
});

it("limits a working token per device, per minute", () => {
  const clock = { t: T0 };
  const { store } = memoryStore(clock);
  const made = store.create("Desktop", "op") as { token: string };
  let last: unknown = null;
  for (let i = 0; i <= viewerDeviceLimits.requestsPerMinute; i++) last = store.authenticate(`Bearer ${made.token}`);
  assert.deepEqual(last, { ok: false, status: 429 });
  clock.t += 60_000;
  assert.ok(store.authenticate(`Bearer ${made.token}`).ok);
});

it("keeps the limiter's memory bounded through create, use and revoke churn", () => {
  const clock = { t: T0 };
  const { store } = memoryStore(clock);
  for (let i = 0; i < 500; i++) {
    const made = store.create(`Display ${i}`, "op") as { token: string; device: { id: string } };
    assert.ok(store.authenticate(`Bearer ${made.token}`).ok);
    store.authenticate(`Bearer ${made.device.id}.${fakeSecret("w")}`);
    assert.equal(store.revoke(made.device.id, "op"), true);
    store.authenticate(`Bearer ${made.token}`); // a revoked device still polling
    clock.t += 1_000;
  }
  const state = store.limiterState();
  assert.ok(state.devices <= viewerDeviceLimits.maxDeviceEntries, JSON.stringify(state));
  assert.ok(state.failureBuckets <= viewerDeviceLimits.maxFailureBuckets, JSON.stringify(state));
  clock.t += viewerDeviceLimits.windowMs;
  assert.deepEqual(store.limiterState(), { devices: 0, failureBuckets: 0 }, "everything expires");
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

it("through the host: only a signed-in operator with the request header creates, lists and revokes, and the companion route serves presence words and the click panel's task details only", async () => {
  const dataDir = tempDir();
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const cookie = await login(host);
    const op = { "x-mc-request": "1", cookie };
    // What a browser on this origin sends: Sec-Fetch-Site on every fetch, Origin on a POST.
    const admin = { ...op, "sec-fetch-site": "same-origin" };
    const json = async (r: Response) => (await r.json()) as any;
    const create = (headers: Record<string, string>, name = "Desktop companion") => raw(host, "viewer-devices", "POST", headers, JSON.stringify({ name }));

    // Management: a non-preview operator session, the request header and proof of the same origin, for every method.
    assert.equal((await create({ "x-mc-request": "1", "sec-fetch-site": "same-origin" })).status, 404, "anonymous");
    assert.equal((await create({ cookie, "sec-fetch-site": "same-origin" })).status, 403, "no request header");
    assert.equal((await create({ ...op, origin: "https://elsewhere.example" })).status, 403, "another origin");
    assert.equal((await create(op)).status, 403, "a POST with neither Origin nor Sec-Fetch-Site is refused");
    assert.equal((await create({ ...op, "sec-fetch-site": "cross-site" })).status, 403, "a cross-site browser request is refused");
    assert.equal((await raw(host, "viewer-devices", "GET", { cookie, "sec-fetch-site": "same-origin" })).status, 403, "a GET without the request header is refused");
    assert.equal((await raw(host, "viewer-devices", "GET", op)).status, 403, "a GET with neither Origin nor Sec-Fetch-Site is refused");
    assert.equal((await raw(host, "viewer-devices", "GET", { ...op, "sec-fetch-site": "same-site" })).status, 403, "same-site is not same-origin");
    assert.equal((await raw(host, "viewer-devices", "GET", { ...op, origin: "https://elsewhere.example", "sec-fetch-site": "same-origin" })).status, 403, "a foreign Origin wins over Sec-Fetch-Site");
    assert.equal((await raw(host, "viewer-devices", "GET", { ...op, "sec-fetch-site": "none" })).status, 200, "typed into the address bar");
    assert.equal((await raw(host, "viewer-devices", "GET", { ...op, origin: "http://localhost" })).status, 200, "this origin");
    assert.equal((await raw(host, "admin/viewers", "POST", op, JSON.stringify({ email: "viewer@localhost", password: "viewer-password-123" }))).status, 200);
    const viewerCookie = await login(host, "viewer@localhost", "viewer-password-123");
    assert.equal((await create({ cookie: viewerCookie, "x-mc-request": "1", "sec-fetch-site": "same-origin" })).status, 404, "a viewer account cannot");
    assert.equal((await raw(host, "viewer-devices", "GET", { cookie: viewerCookie, "x-mc-request": "1", "sec-fetch-site": "same-origin" })).status, 404);
    const res = await create({ ...op, origin: "http://localhost" });
    assert.equal(res.status, 201);
    const made = await json(res);
    const token: string = made.token;
    assert.match(token, /^vd-[0-9a-f]{16}\.[A-Za-z0-9_-]{43}$/);
    assert.equal(token.length >= 20 && token.length <= 256, true, "the companion's TokenLooksValid accepts it");
    const listed = await json(await raw(host, "viewer-devices", "GET", admin));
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
    const running = await call("agents/tasks", "POST", { agentId: "builder", title: marker("title"), input: `Do this: ${marker("brief")}`, budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-claude_code", modelId: "default" }, params: { repo: marker("repo"), project: marker("project") }, review: { reviewer: "owner" } });
    assert.equal(running.status, 201);
    await worker("heartbeat", { resources: resources(clock.t), executors: [{ id: "claude_code", version: "test", verified: true, models: [] }], running: [] });
    const job = (await json(await worker("claim", { capabilities: ["start_check"], resources: resources(clock.t), admissible: [{ executor: "claude_code", model: null }] }))).job;
    assert.ok(job, "the task is running on the worker");
    const waiting = await json(await call("agents/tasks", "POST", { agentId: "builder", title: marker("othertitle"), input: marker("otherbrief"), budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, review: { reviewer: "owner" } }));
    const approval = await call("agents/approvals", "POST", { taskId: waiting.id, action: "send_message" });
    assert.ok(approval.status < 300, `${approval.status} ${await approval.clone().text()} ${JSON.stringify(waiting)}`);
    const officeText = await (await call("office/state")).text();
    assert.ok(officeText.includes(marker("title")), "the operator's own office view has the title, so the check below means something");
    // The task-to-project map is operator-only: the operator gets it; no other principal gets the route, and the companion feed never carries the map.
    const mapOf = (text: string) => (JSON.parse(text) as { taskProjects?: Record<string, string> }).taskProjects;
    assert.deepEqual(Object.values(mapOf(officeText) ?? {}), [marker("project")], "operator: yes");
    assert.equal((await raw(host, "office/state", "GET", { cookie: viewerCookie })).status, 404, "ordinary viewer: no");
    assert.equal((await raw(host, "office/state", "GET", { authorization: `Bearer ${token}` })).status, 404, "viewer-device token: no");
    assert.equal((await raw(host, "office/state", "GET", { authorization: `Bearer cc-${"a".repeat(40)}` })).status, 404, "a companion-style credential: no");
    assert.equal((await raw(host, "office/state", "GET", {})).status, 404, "unauthenticated: no");
    assert.equal((await raw(host, "office/companion", "GET", { authorization: `Bearer ${token}` }).then((r) => r.text())).includes("taskProjects"), false, "the companion feed carries no task-to-project map");

    // The companion route.
    const companion = (headers: Record<string, string> = {}, method = "GET") => raw(host, "office/companion", method, headers);
    const bearer = { authorization: `Bearer ${token}`, "x-mc-request": "1" };
    const ok = await companion(bearer);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store");
    for (const [name] of ok.headers) assert.equal(name.toLowerCase().startsWith("access-control-"), false, `no CORS header (${name})`);
    const text = await ok.text();
    const feed = parseLikeCompanion(text);
    assert.deepEqual(Object.keys(feed).sort(), ["approvalsPending", "at", "statuses", "sys", "work"]);
    assert.equal(feed.at, T0);
    assert.equal(feed.approvalsPending, 1);
    assert.equal(feed.statuses.length, 8);
    const claude = feed.statuses.find((s) => s.id === "claude")!;
    assert.equal(claude.presence, "live");
    assert.match(claude.reason, /^Working on (a|a coding|a research) task\.$/);
    assert.equal(claude.taskId, null);
    const chatgpt = feed.statuses.find((s) => s.id === "chatgpt")!;
    assert.equal(chatgpt.reason, "Waiting for your approval.");
    // The click panel's real task: the title is shown, with a state in plain words; the brief, repository and worker name are not.
    const work = (feed as unknown as { work: { character: string; state: string; title: string; project: string | null; update: unknown; output: unknown; waitingForOwner: boolean }[] }).work;
    const claudeWork = work.find((w) => w.character === "claude")!;
    assert.deepEqual({ state: claudeWork.state, title: claudeWork.title, update: claudeWork.update, output: claudeWork.output, waitingForOwner: claudeWork.waitingForOwner }, { state: "running", title: marker("title"), update: null, output: null, waitingForOwner: false }, "no worker output yet, so none is shown");
    const chatgptWork = work.find((w) => w.character === "chatgpt")!;
    assert.deepEqual({ state: chatgptWork.state, title: chatgptWork.title, waitingForOwner: chatgptWork.waitingForOwner }, { state: "waiting_for_owner", title: marker("othertitle"), waitingForOwner: true });
    for (const what of ["brief", "otherbrief", "repo", "workername"]) assert.equal(text.includes(marker(what)), false, `no ${what} in the companion reply`);
    for (const word of ["operator@localhost", "Builder", "builder", enrolled.workerId, "apiUsd", "tokens", "prompt", "memory", "runs", "workers", "capabilities", "monitoring", "windowsSecurity", "ozo\":{"]) {
      assert.equal(text.includes(word), false, `the companion reply does not contain ${word}`);
    }
    assert.equal(/"t-[a-z0-9-]+"/.test(text), false, "no task ids");
    assert.equal((await json(await raw(host, "viewer-devices", "GET", admin))).devices[0].lastUsedAt, T0, "last used is recorded");

    // Refusals on the companion route.
    assert.equal((await companion({})).status, 401, "no credential");
    assert.equal((await companion({ cookie })).status, 401, "a session cookie is not accepted here");
    assert.equal((await companion({ authorization: `Bearer ${enrolled.workerId}.${enrolled.secret}` })).status, 401, "a worker credential is not accepted here");
    const collector = await json(await raw(host, "collectors", "POST", op, JSON.stringify({ name: "Lenovo", platform: "ubuntu" })));
    assert.equal((await raw(host, "heartbeat", "POST", { "x-mc-request": "1", authorization: `Bearer ${collector.token}` })).status, 200, "the collector credential is real and works where it belongs");
    assert.equal((await companion({ authorization: `Bearer ${collector.token}` })).status, 401, "a collector credential is not accepted here");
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
    assert.equal((await raw(host, `viewer-devices/${made.device.id}/revoke`, "POST", { cookie, "sec-fetch-site": "same-origin" })).status, 403, "revoking needs the request header");
    assert.equal((await raw(host, `viewer-devices/${made.device.id}/revoke`, "POST", op)).status, 403, "and proof of the same origin");
    assert.equal((await raw(host, `viewer-devices/${made.device.id}/revoke`, "POST", { "x-mc-request": "1", cookie: viewerCookie, "sec-fetch-site": "same-origin" })).status, 404);
    assert.equal((await raw(host, `viewer-devices/${made.device.id}/revoke`, "POST", admin)).status, 200);
    assert.equal((await raw(host, `viewer-devices/${made.device.id}/revoke`, "POST", admin)).status, 404);
    assert.equal((await companion(bearer)).status, 401);
    assert.ok((await json(await raw(host, "viewer-devices", "GET", admin))).devices[0].revokedAt);

    // Every step is in the host's own audit log, and the token is not.
    const audit = host.db.prepare("select actor, action, detail from audit_log order by id").all() as { actor: string; action: string; detail: string }[];
    const actions = audit.map((a) => a.action);
    for (const a of ["Viewer device created", "Viewer device first used", "Viewer device refused", "Viewer device revoked"]) assert.ok(actions.includes(a), a);
    assert.equal(JSON.stringify(audit).includes(token.split(".")[1]!), false);
    assert.equal(JSON.stringify(host.db.prepare("select * from viewer_devices").all()).includes(token.split(".")[1]!), false);
  } finally { host.close(); }
});


it("through the host: tablet and desktop viewer-device tokens have equal scope and open nothing but the companion route: on every other route it gets exactly what an anonymous caller gets", async () => {
  const dataDir = tempDir();
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const cookie = await login(host);
    const made = (await (await raw(host, "viewer-devices", "POST", { "x-mc-request": "1", cookie, "sec-fetch-site": "same-origin" }, JSON.stringify({ name: "Desktop" }))).json()) as { token: string };
    const tablet = await (await raw(host, "viewer-devices", "POST", { "x-mc-request": "1", cookie, "sec-fetch-site": "same-origin" }, JSON.stringify({ name: "Tablet" }))).json() as { token: string };
    assert.ok(tablet.token && made.token && tablet.token !== made.token);
    const display = { authorization: "Bearer " + tablet.token };
    const desk = { authorization: "Bearer " + made.token };
    const read = await raw(host, "office/companion", "GET", display);
    assert.equal(read.status, 200);
    assert.deepEqual(await read.json(), await (await raw(host, "office/companion", "GET", desk)).json());
    for (const headers of [display, desk]) {
      assert.equal((await raw(host, "tablet/feed", "GET", headers)).status, 401);
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        assert.equal((await raw(host, "office/companion", method, { ...headers, "x-mc-request": "1" })).status, 405);
      }
    }
    const headersOf = (r: Response) => JSON.stringify([...r.headers].sort());
    let probes = 0;
    for (const [method, path] of everyRoute.filter(([, p]) => p !== "office/companion")) {
      for (const header of [{}, { "x-mc-request": "1" }] as Record<string, string>[]) {
        const anonymous = await raw(host, path, method, header);
        const withToken = await raw(host, path, method, { ...header, authorization: `Bearer ${made.token}` });
        const onTablet = await raw(host, path, method, { ...header, ...display });
        assert.equal(onTablet.status, withToken.status, method + " " + path);
        assert.equal(headersOf(onTablet), headersOf(withToken));
        assert.equal(await onTablet.text(), await withToken.clone().text(), path);
        probes += 1;
        assert.equal(withToken.status, anonymous.status, `${method} ${path}: token ${withToken.status}, anonymous ${anonymous.status}`);
        assert.equal(headersOf(withToken), headersOf(anonymous), `${method} ${path}: the same headers as anonymous`);
        assert.equal(await withToken.text(), await anonymous.text(), `${method} ${path}: the same body as anonymous`);
        // Public answers anyone gets: health, "not signed in", and a sign-out that clears nothing.
        if (withToken.status < 300) assert.ok(["health", "auth/session", "auth/logout"].includes(path), `${method} ${path} answered ${withToken.status} to a viewer token`);
      }
    }
    assert.ok(probes >= 2 * (everyRoute.length - 1) && probes > 200, `${probes} probes`);
    // Nothing above changed any state on the token's behalf; the office route in particular stays the operator's.
    assert.equal((await raw(host, "office/state", "GET", { authorization: `Bearer ${made.token}` })).status, 404);
    assert.equal((await raw(host, "office/companion", "GET", { authorization: `Bearer ${made.token}` })).status, 200, "and it still works where it should");
  } finally { host.close(); }
});

it("through the host: a viewer token cannot submit a prompt, cancel, approve or execute anything; each attempt gets the anonymous result and changes nothing", async () => {
  const dataDir = tempDir();
  const clock = { t: T0 };
  const host = boot(dataDir, clock, { tabletViewers: new Set(["tablet@localhost"]) });
  try {
    const cookie = await login(host);
    const op = { "x-mc-request": "1", cookie };
    const json = async (r: Response) => (await r.json()) as any;
    const call = (path: string, method = "GET", body?: object) => raw(host, path, method, op, body ? JSON.stringify(body) : undefined);
    const viewer = await json(await raw(host, "viewer-devices", "POST", { ...op, "sec-fetch-site": "same-origin" }, JSON.stringify({ name: "Display" })));
    const sameOrigin = { "x-mc-request": "1", "sec-fetch-site": "same-origin" };
    const issued = await json(await raw(host, "viewer-devices", "POST", { ...op, ...sameOrigin }, JSON.stringify({ name: "Tablet" })));
    const tabletToken = { ...sameOrigin, authorization: "Bearer " + issued.token };
    // The actual tablet feed accepts a named viewer session, a separate access path.
    const account = { email: "tablet@localhost", password: "tablet-fixture-password" };
    assert.equal((await call("admin/viewers", "POST", account)).status, 200);
    const tabletSession = { ...sameOrigin, cookie: await login(host, account.email, account.password) };
    assert.equal((await raw(host, "tablet/feed", "GET", tabletSession)).status, 200);
    assert.equal((await raw(host, "office/companion", "GET", tabletToken)).status, 200);
    // Real things to act on: a task awaiting approval, a queued task, an Ozo conversation, a workspace chat.
    await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await call("agents/agents", "POST", { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await call("agents/budgets", "PUT", { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const base = { agentId: "builder", input: "x", budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-codex", modelId: "default" }, review: { reviewer: "owner" } };
    const gated = await json(await call("agents/tasks", "POST", { ...base, title: "Needs approval" }));
    const ap = await json(await call("agents/approvals", "POST", { taskId: gated.id, action: "send_message" }));
    const queued = await json(await call("agents/tasks", "POST", { ...base, title: "Queued" }));
    assert.equal((await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false })).status, 200);
    const chat = await json(await call("ozo/conversations", "POST", { title: "Owner's chat", model: "fixture:local", personality: "classic", detail: "standard", useMemory: false }));
    assert.ok(typeof ap.id === "string" && typeof queued.id === "string" && typeof chat.id === "string", JSON.stringify({ ap, queued, chat }));
    const before = () => JSON.stringify({
      work: ["ws_chats", "ws_executions", "ws_hops", "agent_tasks", "agent_approvals", "agent_runs", "worker_leases", "ozo_turns"]
        .map(table => host.db.prepare("select * from " + table + " order by rowid").all()),
      gates: host.db.prepare("select * from agent_gates").all(),
      approvals: host.db.prepare("select id, state, decided_by from agent_approvals order by id").all(),
      tasks: host.db.prepare("select id, state from agent_tasks order by id").all(),
      turns: host.db.prepare("select count(*) as n from ozo_turns").get(),
      runs: host.db.prepare("select count(*) as n from agent_runs").get(),
      leases: host.db.prepare("select count(*) as n from worker_leases").get(),
    });
    const initial = before();
    const prompt = { requestKey: crypto.randomUUID(), prompt: "Do something", critical: false, memories: [] };
    const attempts: [string, string, unknown, string][] = [
      ["prompt", `ozo/conversations/${chat.id}/generate`, prompt, "POST"],
      ["prompt", "ozo/conversations", { title: "x", model: "fixture:local", personality: "classic", detail: "standard", useMemory: false }, "POST"],
      ["prompt", `companion/ozo/conversations/${chat.id}/generate`, prompt, "POST"],
      ["prompt", "workspace/chats", { title: "x" }, "POST"],
      ["cancel", `ozo/conversations/${chat.id}/cancel`, {}, "POST"],
      ["cancel", `companion/ozo/conversations/${chat.id}/cancel`, {}, "POST"],
      ["cancel", `agents/tasks/${queued.id}/cancel`, {}, "POST"],
      ["cancel", "workspace/missions/cancel-all", {}, "POST"],
      ["cancel", "workspace/executions/x-aaaaaaaa/cancel", {}, "POST"],
      ["cancel", "agents/stop", { stopped: true }, "PUT"],
      ["approve", `agents/approvals/${ap.id}/decide`, { grant: true }, "POST"],
      ["approve", `companion/approvals/${ap.id}/decide`, { grant: true }, "POST"],
      ["approve", "platform/approvals", {}, "POST"],
      ["execute", "agents/dispatch", {}, "POST"],
      ["execute", "agents/tasks", { ...base, title: "Sneaky" }, "POST"],
      ["execute", "agents/schedule/tick", {}, "POST"],
      ["execute", "workspace/executions", {}, "POST"],
      ["execute", "workspace/missions", {}, "POST"],
      ["execute", "workers/claim", { resources: {}, admissible: [] }, "POST"],
      ["execute", "ai/actions", {}, "POST"],
    ];
    for (const [kind, path, body, method] of attempts) {
      for (const headers of [tabletToken, tabletSession]) {
        const result = await raw(host, path, method, headers, JSON.stringify(body));
        assert.ok([401, 403, 404].includes(result.status), method + " " + path + " returned " + result.status);
        assert.equal(before(), initial, "unchanged after " + path);
      }
      const anonymous = await raw(host, path, method, { "x-mc-request": "1" }, JSON.stringify(body));
      const withToken = await raw(host, path, method, { "x-mc-request": "1", authorization: `Bearer ${viewer.token}` }, JSON.stringify(body));
      assert.ok(withToken.status >= 400, `${kind} ${path} answered ${withToken.status}`);
      assert.equal(withToken.status, anonymous.status, `${kind} ${path}`);
      assert.equal(await withToken.text(), await anonymous.text(), `${kind} ${path} body`);
    }
    // Check the named viewer too, including valid same-origin request headers.
    // Login and logout deliberately change the caller's own session.
    for (const [method, path] of everyRoute) {
      if (method === "GET" || path === "auth/login" || path === "auth/logout") continue;
      const body = path === "workers/enrol" ? JSON.stringify({ token: fakeSecret("t"), name: "Tablet" }) : "{}";
      const response = await raw(host, path, method, tabletSession, body);
      assert.ok([401, 403, 404, 405].includes(response.status), method + " " + path + " returned " + response.status);
    }
    assert.equal((await raw(host, "tablet/feed", "GET", tabletSession)).status, 200);
    assert.equal(before(), initial, "no approval, task, turn, run or lease changed");
    assert.equal((host.db.prepare("select state from agent_approvals where id = ?").get(ap.id) as { state: string }).state, "pending");
  } finally { host.close(); }
});

it("through the host: failed attempts are throttled and audited without flooding the audit log, and never lock out a valid token", async () => {
  const dataDir = tempDir();
  const clock = { t: T0 };
  const host = boot(dataDir, clock);
  try {
    const cookie = await login(host);
    const made = (await (await raw(host, "viewer-devices", "POST", { "x-mc-request": "1", cookie, "sec-fetch-site": "same-origin" }, JSON.stringify({ name: "Desktop" }))).json()) as { token: string; device: { id: string } };
    const valid = { authorization: `Bearer ${made.token}` };
    const guess = { authorization: `Bearer ${made.device.id}.${fakeSecret("z")}` };
    for (let i = 0; i < viewerDeviceLimits.failuresPerBucket; i++) assert.equal((await raw(host, "office/companion", "GET", guess)).status, 401);
    const limited = await raw(host, "office/companion", "GET", guess);
    assert.equal(limited.status, 429, "the guesses are slowed");
    assert.equal(limited.headers.get("retry-after"), "60");
    for (let i = 0; i < 100; i++) { await raw(host, "office/companion", "GET", {}); await raw(host, "office/companion", "GET", { authorization: "Bearer x" }); }
    assert.equal((await raw(host, "office/companion", "GET", valid)).status, 200, "the valid token is never locked out");
    const audited = host.db.prepare("select action from audit_log where action like 'Viewer device%'").all() as { action: string }[];
    assert.equal(audited.filter((a) => a.action === "Viewer device refused").length, viewerDeviceLimits.auditedFailuresPerWindow);
    assert.equal(audited.filter((a) => a.action === "Viewer device failures not itemised").length, 1);
    clock.t += viewerDeviceLimits.windowMs;
    assert.equal((await raw(host, "office/companion", "GET", guess)).status, 401, "a new window starts clean");
  } finally { host.close(); }
});

it("through the host: a preview session cannot list, create or revoke viewer devices", async () => {
  const dataDir = tempDir();
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: PASSWORD, previewSession: true, sessionMs: 3_600_000 });
  try {
    const preview = (await raw(host, "auth/preview", "POST", { "x-mc-request": "1" })).headers.get("set-cookie")!.split(";")[0]!;
    const h = { "x-mc-request": "1", cookie: preview, "sec-fetch-site": "same-origin" };
    assert.equal((await raw(host, "auth/session", "GET", { cookie: preview }).then((r) => r.json()) as { preview: boolean }).preview, true, "a real preview session");
    assert.equal((await raw(host, "viewer-devices", "GET", h)).status, 403);
    assert.equal((await raw(host, "viewer-devices", "POST", h, JSON.stringify({ name: "Desktop" }))).status, 403);
    assert.equal((await raw(host, "viewer-devices/vd-0123456789abcdef/revoke", "POST", h)).status, 403);
    assert.equal((await raw(host, "companion-credentials", "GET", h)).status, 403);
    assert.equal((await raw(host, "companion-credentials", "POST", h, JSON.stringify({ name: "Desktop" }))).status, 403);
    assert.equal((host.db.prepare("select count(*) as n from viewer_devices").get() as { n: number }).n, 0);
  } finally { host.close(); }
});

it("upgrades an existing database: the new table is added, everything already there is kept, and tokens work at once", async () => {
  const dataDir = tempDir();
  // A database as the current release leaves it: every migration before these two, an operator, a collector, a session and audit history.
  const file = join(dataDir, "mission.sqlite");
  const old = new DatabaseSync(file);
  old.exec("create table schema_migrations (name text primary key, applied_at integer not null)");
  const added = ["0031_viewer_devices.sql", "0045_companion_credentials.sql", "0046_companion_work.sql", "0047_ozo_approvals.sql"];
  for (const m of MIGRATIONS.filter((x) => !added.includes(x.name))) {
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
    assert.deepEqual(applied.map((r) => r.name), added, "only the new migrations run");
    assert.match((host.db.prepare("select host_id from host_identity").get() as { host_id: string }).host_id, /^[0-9a-f]{16}$/, "the host gets its own identity");
    assert.equal((host.db.prepare("select count(*) as n from collectors").get() as { n: number }).n, 1);
    assert.ok(host.db.prepare("select 1 from audit_log where action = 'Sign-in' and at = 1").get(), "old audit history kept");
    const cookie = await login(host);
    const made = (await (await raw(host, "viewer-devices", "POST", { "x-mc-request": "1", cookie, "sec-fetch-site": "same-origin" }, JSON.stringify({ name: "Desktop" }))).json()) as { token: string };
    assert.equal((await raw(host, "office/companion", "GET", { authorization: `Bearer ${made.token}` })).status, 200);
    // The table refuses rows outside its shape.
    assert.throws(() => host.db.prepare("insert into viewer_devices (id, name, scope, salt, secret_hash, created_at, created_by) values ('vd-0123456789abcdef', 'x', 'everything', 's', 'h', 1, 'x')").run());
  } finally { host.close(); }
  // Opening it again applies nothing new.
  const again = boot(dataDir, clock, { operatorPassword: undefined });
  try {
    assert.equal((again.db.prepare("select count(*) as n from schema_migrations where name in ('0031_viewer_devices.sql', '0045_companion_credentials.sql', '0046_companion_work.sql')").get() as { n: number }).n, 3);
    assert.equal((again.db.prepare("select count(*) as n from host_identity").get() as { n: number }).n, 1, "the identity is created once");
  } finally { again.close(); }
});

it("through the host: an actually issued companion credential and an authorised tablet viewer never receive the private task-to-project mapping", async () => {
  const dataDir = tempDir();
  const clock = { t: T0 };
  const tabletEmail = "tablet@localhost";
  const tabletPassword = ["tablet", "viewer", "test", "pw"].join("-");
  const host = boot(dataDir, clock, { tabletViewers: new Set([tabletEmail]) });
  try {
    const json = async (r: Response) => (await r.json()) as any;
    const cookie = await login(host);
    const op = { "x-mc-request": "1", cookie };
    const admin = { ...op, "sec-fetch-site": "same-origin" };
    const call = (path: string, method = "GET", body?: object) => raw(host, path, method, op, body ? JSON.stringify(body) : undefined);
    const marker = (what: string) => ["private", what, String(T0)].join("-");

    // A real task carrying a private project name, so the operator's mapping is non-empty.
    await call("agents/gates", "PUT", { register: true, schedule: true, execute: true });
    await call("agents/agents", "POST", { id: "builder", templateId: "website-prospect-researcher", name: "Builder" });
    await call("agents/budgets", "PUT", { id: "agent-builder", dimension: "tokens", limit: 100_000 });
    const made = await call("agents/tasks", "POST", { agentId: "builder", title: marker("title"), input: marker("brief"), budgetId: "agent-builder", budget: { tokens: 2000 }, route: { providerId: "worker-claude_code", modelId: "default" }, params: { repo: marker("repo"), project: marker("project") }, review: { reviewer: "owner" } });
    assert.equal(made.status, 201);
    const mapOf = (text: string) => (JSON.parse(text) as { taskProjects?: Record<string, string> }).taskProjects ?? {};
    const operatorText = await (await call("office/state")).text();
    assert.deepEqual(Object.values(mapOf(operatorText)), [marker("project")], "operator: has the mapping, so the refusals below mean something");

    // (a) A credential issued by the real issuing route, not a string of the right shape.
    const issued = await raw(host, "companion-credentials", "POST", admin, JSON.stringify({ name: "Desk PC", expiresInDays: 30 }));
    assert.equal(issued.status, 201);
    const credential: string = (await json(issued)).token;
    assert.match(credential, /^mcc1\.[0-9a-f]{16}\.cc-[0-9a-f]{16}\.[A-Za-z0-9_-]{43}$/);
    const bearer = { authorization: `Bearer ${credential}`, "x-mc-request": "1" };
    assert.equal((await raw(host, "companion/session", "GET", bearer)).status, 200, "the credential is genuinely live");
    const refused = await raw(host, "office/state", "GET", bearer);
    assert.equal(refused.status, 404, "an issued companion credential cannot open the operator's office route");
    assert.equal((await refused.text()).includes(marker("project")), false);
    const companionFeed = await raw(host, "office/companion", "GET", bearer);
    assert.equal((await companionFeed.text()).includes(marker("project")), false, "nor does the companion feed carry the project");

    // (b) An owner-authorised tablet viewer opens the tablet feed but gets no mapping or operator-only data.
    assert.equal((await raw(host, "admin/viewers", "POST", op, JSON.stringify({ email: tabletEmail, password: tabletPassword }))).status, 200);
    const tablet = { cookie: await login(host, tabletEmail, tabletPassword), "x-mc-request": "1", "sec-fetch-site": "same-origin" };
    const feed = await raw(host, "tablet/feed", "GET", tablet);
    assert.equal(feed.status, 200, "an authorised tablet viewer opens the tablet feed");
    const feedText = await feed.text();
    for (const secret of [marker("project"), marker("title"), marker("brief"), marker("repo"), "taskProjects"]) assert.equal(feedText.includes(secret), false, `the tablet feed does not carry ${secret}`);
    const state = await raw(host, "office/state", "GET", tablet);
    assert.equal(state.status, 404, "the tablet viewer gets no office state, so no task-to-project mapping");
    assert.equal((await state.text()).includes("taskProjects"), false);
    assert.equal((await raw(host, "viewer-devices", "GET", tablet)).status, 404, "nor the viewer-device list");
    assert.equal((await raw(host, "companion-credentials", "GET", tablet)).status, 404, "nor the companion credential list");
  } finally {
    host.close();
  }
});
