// FIXTURES, NOT LIVE DATA: the collector and its sample are written straight into a scratch database.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createMissionHost, type MissionHost } from "./router.ts";
import { createPlatform } from "./platform-router.ts";
import { createHealthWatch, readHealthFacts } from "./health-host.ts";
import { CLEAR_AFTER_MS } from "../resilience/health-watch.ts";

const GB = 1_000_000_000;

describe("health watch on a real database", () => {
  let dir: string;
  let host: MissionHost;
  let cookie: string;
  const password = "test-password-only";

  async function request(path: string, method = "GET", body?: unknown, session = cookie) {
    const headers = new Headers();
    if (session) headers.set("cookie", session);
    if (method !== "GET") headers.set("x-mc-request", "1");
    return host.handle(new Request(`http://127.0.0.1/api/v1/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "mc-health-"));
    host = createMissionHost({ dataDir: dir, operatorEmail: "operator@localhost", operatorPassword: password, sessionMs: 3600_000, previewSession: false, platformSimulation: false });
    const login = await request("auth/login", "POST", { email: "operator@localhost", password }, "");
    assert.equal(login.status, 200);
    cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    assert.equal((await request("platform/modules/notifications", "PUT", { enabled: true, viewerRead: false })).status, 200);
  });

  afterEach(() => {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function lenovoSample(at: number, payload: unknown) {
    host.db.prepare("insert or ignore into collectors (id, name, platform, inventory_id, token_hash, interval_sec, created_at, created_by, last_heartbeat_at) values ('c-lenovo', 'Lenovo', 'ubuntu', 'lenovo', 'fixture-hash', 30, ?, 'fixture', ?)").run(at - 86_400_000, at);
    host.db.prepare("update collectors set last_heartbeat_at = ? where id = 'c-lenovo'").run(at);
    host.db.prepare("insert into telemetry (collector_id, received_at, collected_at, payload) values ('c-lenovo', ?, ?, ?)").run(at, at, JSON.stringify(payload));
  }

  it("reads the Lenovo's latest sample, posts each problem once, and posts resolved after a clear spell", async () => {
    let now = Date.now();
    const platform = createPlatform(host.db, dir, false);
    const watch = createHealthWatch({
      clock: () => now,
      facts: (at) => readHealthFacts(host.db, dir, () => "ok", at),
      notify: (n) => platform.notifyHealth(n),
      inbox: () => platform.healthInbox(),
    });
    lenovoSample(now, { storage: [{ mount: "/", usedBytes: 98 * GB, totalBytes: 100 * GB }], docker: [{ name: "jellyfin", status: "Up 1 hour (unhealthy)", health: null }] });

    const facts = readHealthFacts(host.db, dir, () => "ok", now);
    assert.equal(facts.lenovo?.online, true);
    assert.equal(facts.lenovo?.storage?.[0]?.mount, "/");

    const first = watch.tick().map((p) => p.subject).sort();
    assert.deepEqual(first, ["health.container.jellyfin", "health.lenovo-disk.root"]);
    now += 60_000;
    lenovoSample(now, { storage: [{ mount: "/", usedBytes: 98 * GB, totalBytes: 100 * GB }], docker: [{ name: "jellyfin", status: "Up 1 hour (unhealthy)", health: null }] });
    assert.deepEqual(watch.tick(), [], "a lasting problem is not posted again");

    const inbox = await (await request("platform/notifications?state=active")).json() as { rows: { source: string; severity: string; title: string; occurrences: number }[] };
    const mine = inbox.rows.filter((r) => r.source === "health");
    assert.equal(mine.length, 2);
    assert.ok(mine.some((r) => r.severity === "critical" && /98% full/.test(r.title)));

    // The disk is cleared and the container recovers; resolved follows only after the clear spell.
    now += 60_000;
    lenovoSample(now, { storage: [{ mount: "/", usedBytes: 40 * GB, totalBytes: 100 * GB }], docker: [{ name: "jellyfin", status: "Up 2 hours (healthy)", health: null }] });
    assert.deepEqual(watch.tick(), []);
    now += CLEAR_AFTER_MS;
    lenovoSample(now, { storage: [{ mount: "/", usedBytes: 40 * GB, totalBytes: 100 * GB }], docker: [{ name: "jellyfin", status: "Up 2 hours (healthy)", health: null }] });
    assert.deepEqual(watch.tick().map((p) => p.kind), ["resolved", "resolved"]);

    const after = await (await request("platform/notifications?state=active")).json() as { rows: { source: string; severity: string; title: string }[] };
    assert.ok(after.rows.filter((r) => r.source === "health").every((r) => r.severity === "info" && r.title.startsWith("Resolved: ")), "still one row per problem");

    // A new watch (a restart) remembers what was posted and stays quiet.
    const restarted = createHealthWatch({ clock: () => now, facts: (at) => readHealthFacts(host.db, dir, () => "ok", at), notify: (n) => platform.notifyHealth(n), inbox: () => platform.healthInbox() });
    assert.deepEqual(restarted.tick(), []);
  });

  it("a problem that comes back after it was dismissed and resolved is shown again; resolved does not reopen it", async () => {
    let now = Date.now();
    const platform = createPlatform(host.db, dir, false);
    const watch = createHealthWatch({ clock: () => now, facts: (at) => readHealthFacts(host.db, dir, () => "ok", at), notify: (n) => platform.notifyHealth(n), inbox: () => platform.healthInbox() });
    const full = { storage: [{ mount: "/", usedBytes: 95 * GB, totalBytes: 100 * GB }], docker: [] };
    const fine = { storage: [{ mount: "/", usedBytes: 50 * GB, totalBytes: 100 * GB }], docker: [] };
    const row = async () => ((await (await request("platform/notifications?state=active")).json()) as { rows: { id: string; source: string; state: string; title: string }[] }).rows.find((r) => r.source === "health");
    const dismissed = async () => ((await (await request("platform/notifications?state=dismissed")).json()) as { rows: { source: string }[] }).rows.filter((r) => r.source === "health").length;

    lenovoSample(now, full);
    assert.equal(watch.tick().length, 1);
    const first = (await row())!;
    assert.equal((await request(`platform/notifications/${first.id}`, "PUT", { state: "dismissed" })).status, 200);
    assert.equal(await row(), undefined);

    now += 60_000; lenovoSample(now, fine); watch.tick();
    now += CLEAR_AFTER_MS; lenovoSample(now, fine);
    assert.deepEqual(watch.tick().map((p) => p.kind), ["resolved"]);
    assert.equal(await dismissed(), 1, "resolved leaves a dismissed row dismissed");

    now += 60_000; lenovoSample(now, full);
    assert.deepEqual(watch.tick().map((p) => p.kind), ["new"]);
    const back = (await row())!;
    assert.equal(back.id, first.id, "still one row for the problem");
    assert.equal(back.state, "unread");
  });

  it("a silent Lenovo is reported, and its old disk reading is not", () => {
    const now = Date.now();
    lenovoSample(now - 2 * 3_600_000, { storage: [{ mount: "/", usedBytes: 99 * GB, totalBytes: 100 * GB }], docker: [] });
    const platform = createPlatform(host.db, dir, false);
    const watch = createHealthWatch({ clock: () => now, facts: (at) => readHealthFacts(host.db, dir, () => "ok", at), notify: (n) => platform.notifyHealth(n), inbox: () => platform.healthInbox() });
    assert.deepEqual(watch.tick().map((p) => p.subject), ["health.lenovo-silent"]);
  });

  it("nothing is posted while the inbox is switched off, and it is tried again once it is on", async () => {
    assert.equal((await request("platform/modules/notifications", "PUT", { enabled: false, viewerRead: false })).status, 200);
    const now = Date.now();
    lenovoSample(now, { storage: [{ mount: "/", usedBytes: 95 * GB, totalBytes: 100 * GB }], docker: [] });
    const platform = createPlatform(host.db, dir, false);
    const watch = createHealthWatch({ clock: () => now, facts: (at) => readHealthFacts(host.db, dir, () => "ok", at), notify: (n) => platform.notifyHealth(n), inbox: () => platform.healthInbox() });
    assert.deepEqual(watch.tick(), []);
    assert.equal((await request("platform/modules/notifications", "PUT", { enabled: true, viewerRead: false })).status, 200);
    assert.deepEqual(watch.tick().map((p) => p.subject), ["health.lenovo-disk.root"]);
  });
});
