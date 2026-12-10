// FIXTURES, NOT LIVE DATA: the collector and its samples are written straight into a scratch database.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createMissionHost, type MissionHost } from "./router.ts";
import { createPlatform } from "./platform-router.ts";
import { limits } from "./platform-store.ts";
import { createHealthWatch, readHealthFacts, sampleLists } from "./health-host.ts";
import { CLEAR_AFTER_MS, HOURLY_CAP } from "../resilience/health-watch.ts";

const GB = 1_000_000_000;
const full = { storage: [{ mount: "/", usedBytes: 95 * GB, totalBytes: 100 * GB }], docker: [] };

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
  async function login(email: string) {
    const r = await request("auth/login", "POST", { email, password }, "");
    assert.equal(r.status, 200);
    return r.headers.get("set-cookie")!.split(";")[0]!;
  }
  const rows = async (state = "active", session = cookie) =>
    ((await (await request(`platform/notifications?state=${state}`, "GET", undefined, session)).json()) as { rows?: { id: string; source: string; state: string; severity: string; title: string }[] }).rows?.filter((r) => r.source === "health") ?? [];

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "mc-health-"));
    host = createMissionHost({ dataDir: dir, operatorEmail: "operator@localhost", operatorPassword: password, sessionMs: 3600_000, previewSession: false, platformSimulation: false });
    cookie = await login("operator@localhost");
    assert.equal((await request("platform/modules/notifications", "PUT", { enabled: true, viewerRead: true })).status, 200);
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
  function watch(clock: () => number, overrides: Partial<Parameters<typeof createHealthWatch>[0]> = {}) {
    const platform = createPlatform(host.db, dir, false);
    return createHealthWatch({
      clock,
      facts: (at) => readHealthFacts(host.db, dir, () => "ok", at),
      notify: (n) => platform.notifyHealth(n),
      inbox: () => platform.healthInbox(),
      postedSince: (since) => platform.healthPostsSince(since),
      log: () => undefined,
      ...overrides,
    });
  }

  it("reads the Lenovo's latest sample, posts each problem once, and posts resolved after an unbroken clear spell", async () => {
    let now = Date.now();
    const w = watch(() => now);
    const sick = { storage: [{ mount: "/", usedBytes: 98 * GB, totalBytes: 100 * GB }], docker: [{ name: "jellyfin-jellyfin-1", status: "Up 1 hour (unhealthy)", health: null }] };
    const well = { storage: [{ mount: "/", usedBytes: 40 * GB, totalBytes: 100 * GB }], docker: [{ name: "jellyfin-jellyfin-1", status: "Up 2 hours (healthy)", health: null }] };
    lenovoSample(now, sick);
    assert.equal(readHealthFacts(host.db, dir, () => "ok", now).lenovo?.storage?.[0]?.mount, "/");
    assert.equal(w.tick().length, 2);
    now += 60_000; lenovoSample(now, sick);
    assert.deepEqual(w.tick(), [], "a lasting problem is not posted again");
    const open = await rows();
    assert.equal(open.length, 2);
    assert.ok(open.some((r) => r.severity === "critical" && /98% full/.test(r.title)));

    const kinds: string[] = [];
    for (let m = 1; m <= CLEAR_AFTER_MS / 60_000 + 1; m++) {
      now += 60_000; lenovoSample(now, well);
      kinds.push(...w.tick().map((p) => p.kind));
    }
    assert.deepEqual(kinds, ["resolved", "resolved"]);
    assert.ok((await rows()).every((r) => r.severity === "info" && r.title.startsWith("Resolved: ")), "still one row per problem");

    // A restart remembers what was posted and stays quiet.
    assert.deepEqual(watch(() => now).tick(), []);
  });

  it("a Lenovo that stops sending samples does not resolve its problems; they stay open", async () => {
    let now = Date.now();
    const w = watch(() => now);
    lenovoSample(now, full);
    assert.equal(w.tick().length, 1);
    // Heartbeats only (no new sample) for an hour.
    for (let m = 1; m <= 60; m++) {
      now += 60_000;
      host.db.prepare("update collectors set last_heartbeat_at = ? where id = 'c-lenovo'").run(now);
      assert.deepEqual(w.tick(), []);
    }
    assert.equal((await rows())[0]!.severity, "warning", "not resolved");
  });

  it("a problem that comes back is shown again; only its own row reopens; resolved does not reopen", async () => {
    let now = Date.now();
    const w = watch(() => now);
    const two = { storage: [{ mount: "/", usedBytes: 95 * GB, totalBytes: 100 * GB }, { mount: "/mnt/media", usedBytes: 95 * GB, totalBytes: 100 * GB }], docker: [] };
    const media = { storage: [{ mount: "/", usedBytes: 50 * GB, totalBytes: 100 * GB }, { mount: "/mnt/media", usedBytes: 95 * GB, totalBytes: 100 * GB }], docker: [] };
    lenovoSample(now, two);
    assert.equal(w.tick().length, 2);
    for (const r of await rows()) assert.equal((await request(`platform/notifications/${r.id}`, "PUT", { state: "dismissed" })).status, 200);
    assert.equal((await rows()).length, 0);

    for (let m = 1; m <= CLEAR_AFTER_MS / 60_000 + 1; m++) { now += 60_000; lenovoSample(now, media); w.tick(); }
    assert.equal((await rows("dismissed")).length, 2, "resolved leaves both rows dismissed");

    now += 60_000; lenovoSample(now, two);
    assert.deepEqual(w.tick().map((p) => p.kind), ["new"]);
    const active = await rows();
    assert.equal(active.length, 1, "the other dismissed row stays dismissed");
    assert.equal(active[0]!.state, "unread");
    assert.match(active[0]!.title, /main disk/);
  });

  it("viewers never see health notices, even with Notifications access", async () => {
    const now = Date.now();
    lenovoSample(now, full);
    assert.equal(watch(() => now).tick().length, 1);
    assert.equal((await request("admin/viewers", "POST", { email: "viewer@localhost", password })).status, 200);
    const viewer = await login("viewer@localhost");
    assert.equal((await request("platform/notifications?state=active", "GET", undefined, viewer)).status, 200, "the viewer can read the inbox");
    assert.equal((await rows("active", viewer)).length, 0);
    const id = (await rows())[0]!.id;
    assert.equal((await request(`platform/notifications/${id}`, "PUT", { state: "read" }, viewer)).status, 404);
    assert.equal((await request("resilience/state", "GET", undefined, viewer)).status, 404, "the maintenance report is operator only");
    assert.notEqual((await request("platform/notifications/fixture", "POST", { source: "health" })).status, 200, "nothing outside the watch can post as health");
  });

  it("the hourly cap holds across a restart", () => {
    const now = Date.now();
    const docker = Array.from({ length: HOURLY_CAP + 3 }, (_, i) => ({ name: `svc${i}`, status: "Up 1 hour (unhealthy)", health: null }));
    lenovoSample(now, { storage: [], docker });
    assert.equal(watch(() => now).tick().length, HOURLY_CAP);
    assert.deepEqual(watch(() => now + 60_000).tick(), [], "a new watch counts the posts from before the restart");
  });

  it("still posts when the event budget is used up, so a full store can be reported", async () => {
    // Fill the event log to its limit with fixture events.
    host.db.exec(`with recursive n(i) as (select 1 union all select i + 1 from n where i < ${limits.events})
      insert into platform_events (id, workspace, type, source, severity, observed_at, received_at, correlation_id, dedup_key, payload_version, payload)
      select 'fill-' || i, 'home', 'fixture.measurement', 'fixture', 'info', 1, ${Date.now()}, 'fill', 'fill-' || i, 1, '{}' from n`);
    const platform = createPlatform(host.db, dir, false);
    assert.throws(() => platform.notifyOzo({ subject: "fixture", severity: "warning", title: "Fixture", message: "Fixture.", observedAt: Date.now() }), /event_budget/, "other sources are refused");
    const now = Date.now();
    lenovoSample(now, full);
    assert.equal(watch(() => now).tick().length, 1);
    assert.equal((await rows()).length, 1);
    // The reserve is bounded: past it, health posts are refused too.
    host.db.exec(`with recursive n(i) as (select 1 union all select i + 1 from n where i < ${limits.essentialReserve})
      insert into platform_events (id, workspace, type, source, severity, observed_at, received_at, correlation_id, dedup_key, payload_version, payload)
      select 'more-' || i, 'home', 'fixture.measurement', 'fixture', 'info', 1, ${Date.now()}, 'fill', 'more-' || i, 1, '{}' from n`);
    assert.throws(() => platform.notifyHealth({ subject: "health.fixture", severity: "critical", title: "Fixture", message: "Fixture.", observedAt: now }), /event_budget/);
  });

  it("the notification reserve is bounded too, and a refused post leaves no event behind", () => {
    host.db.exec(`with recursive n(i) as (select 1 union all select i + 1 from n where i < ${limits.notifications + limits.essentialReserve})
      insert into platform_notifications (id, workspace, source, subject, severity, title, message, simulated, updated_at)
      select 'fill-' || i, 'home', 'fixture', 'fill-' || i, 'info', 'Fixture', 'Fixture.', 1, ${Date.now()} from n`);
    const platform = createPlatform(host.db, dir, false);
    const events = () => (host.db.prepare("select count(*) as n from platform_events").get() as { n: number }).n;
    const before = events();
    assert.throws(() => platform.notifyHealth({ subject: "health.fixture", severity: "critical", title: "Fixture", message: "Fixture.", observedAt: Date.now() }), /notification_budget/);
    assert.equal(events(), before);
  });

  it("posts nothing until its earlier posts can be read, then carries on", () => {
    const now = Date.now();
    lenovoSample(now, full);
    let fail = true;
    const platform = createPlatform(host.db, dir, false);
    const logged: string[] = [];
    const w = watch(() => now, { inbox: () => { if (fail) throw new Error("locked"); return platform.healthInbox(); }, log: (m) => logged.push(m) });
    assert.deepEqual(w.tick(), []);
    assert.deepEqual(w.tick(), []);
    assert.equal(logged.length, 1, "logged once, not every minute");
    fail = false;
    assert.equal(w.tick().length, 1);
  });

  it("nothing is posted while the inbox is switched off, and it is tried again once it is on", async () => {
    assert.equal((await request("platform/modules/notifications", "PUT", { enabled: false, viewerRead: false })).status, 200);
    const now = Date.now();
    lenovoSample(now, full);
    const w = watch(() => now);
    assert.deepEqual(w.tick(), []);
    assert.equal((await request("platform/modules/notifications", "PUT", { enabled: true, viewerRead: false })).status, 200);
    assert.equal(w.tick().length, 1);
  });

  it("a disk whose figures turn bad, or a container that disappears, does not count as recovered", async () => {
    let now = Date.now();
    const w = watch(() => now);
    lenovoSample(now, { storage: [{ mount: "/", usedBytes: 98 * GB, totalBytes: 100 * GB }], docker: [{ name: "jellyfin-jellyfin-1", status: "Up 1 hour (unhealthy)", health: null }] });
    assert.equal(w.tick().length, 2);
    for (let m = 1; m <= 40; m++) {
      now += 60_000;
      lenovoSample(now, { storage: [{ mount: "/", usedBytes: null, totalBytes: 100 * GB }], docker: [] });
      assert.deepEqual(w.tick(), [], `minute ${m}`);
    }
    assert.equal((await rows()).length, 2);
    assert.ok((await rows()).every((r) => r.severity !== "info"));
  });

  it("repeated, expired and late samples do not resolve a problem; fresh ones do", async () => {
    let now = Date.now();
    const w = watch(() => now);
    lenovoSample(now, full);
    assert.equal(w.tick().length, 1);
    const problemAt = now;
    // One healthy sample, then heartbeats only for 40 minutes: the sample is read again and again, then expires.
    now += 60_000; lenovoSample(now, { storage: [{ mount: "/", usedBytes: 10 * GB, totalBytes: 100 * GB }], docker: [] });
    for (let m = 1; m <= 40; m++) {
      now += 60_000;
      host.db.prepare("update collectors set last_heartbeat_at = ? where id = 'c-lenovo'").run(now);
      assert.deepEqual(w.tick(), [], `minute ${m}`);
    }
    // A healthy sample taken before the problem arrives late.
    now += 60_000; lenovoSample(now, { storage: [{ mount: "/", usedBytes: 10 * GB, totalBytes: 100 * GB }], docker: [] });
    host.db.prepare("update telemetry set collected_at = ? where received_at = ?").run(problemAt - 60_000, now);
    assert.deepEqual(w.tick(), []);
    // Fresh healthy samples every minute: resolved after 15 minutes of them.
    const kinds: string[] = [];
    for (let m = 1; m <= 17; m++) {
      now += 60_000; lenovoSample(now, { storage: [{ mount: "/", usedBytes: 10 * GB, totalBytes: 100 * GB }], docker: [] });
      kinds.push(...w.tick().map((p) => p.kind));
    }
    assert.deepEqual(kinds, ["resolved"]);
    assert.equal((await rows())[0]!.severity, "info");
  });

  it("a late healthy sample still inside the freshness window does not start recovery", () => {
    let now = Date.now();
    const w = watch(() => now);
    lenovoSample(now, full);
    assert.equal(w.tick().length, 1);
    const problemAt = now;
    now += 60_000;
    lenovoSample(now, { storage: [{ mount: "/", usedBytes: 10 * GB, totalBytes: 100 * GB }], docker: [] });
    host.db.prepare("update telemetry set collected_at = ? where received_at = ?").run(problemAt - 30_000, now);
    assert.ok(readHealthFacts(host.db, dir, () => "ok", now).lenovo!.sampleAt! >= now - 15 * 60_000, "fresh enough to be read");
    assert.deepEqual(w.tick(), []);
    // Fresh healthy samples every minute from two minutes after the problem. Counted from the late sample, recovery
    // would span 15 minutes at +15; counted from the first fresh sample, as it must be, not until +17.
    const healthy = { storage: [{ mount: "/", usedBytes: 10 * GB, totalBytes: 100 * GB }], docker: [] };
    for (let m = 2; m <= 16; m++) {
      now = problemAt + m * 60_000; lenovoSample(now, healthy);
      assert.deepEqual(w.tick(), [], `+${m} minutes`);
    }
    now = problemAt + 17 * 60_000; lenovoSample(now, healthy);
    assert.deepEqual(w.tick().map((p) => p.kind), ["resolved"]);
  });

  it("the newest sample by collection time is used, so a late one changes nothing, even after a restart", async () => {
    const healthy = { storage: [{ mount: "/", usedBytes: 10 * GB, totalBytes: 100 * GB }], docker: [] };
    const critical = { storage: [{ mount: "/", usedBytes: 99 * GB, totalBytes: 100 * GB }], docker: [] };
    // A subject that has never had a problem: a late critical sample taken five minutes before the newest healthy one.
    let now = Date.now();
    lenovoSample(now, healthy);
    assert.deepEqual(watch(() => now).tick(), []);
    now += 60_000;
    lenovoSample(now, critical);
    host.db.prepare("update telemetry set collected_at = ? where received_at = ?").run(now - 6 * 60_000, now);
    assert.equal(readHealthFacts(host.db, dir, () => "ok", now).lenovo!.storage![0]!.usedBytes, 10 * GB);
    assert.deepEqual(watch(() => now).tick(), [], "a fresh watch (a restart) is not fooled either");
    // A problem that resolved, a restart, then a late critical sample from before the newest healthy one.
    now += 60_000; lenovoSample(now, critical);
    const w = watch(() => now);
    assert.equal(w.tick().length, 1);
    for (let m = 1; m <= 17; m++) { now += 60_000; lenovoSample(now, healthy); w.tick(); }
    assert.equal((await rows())[0]!.severity, "info", "resolved");
    const newestHealthy = now;
    now += 60_000; lenovoSample(now, critical);
    host.db.prepare("update telemetry set collected_at = ? where received_at = ?").run(newestHealthy - 5 * 60_000, now);
    // The choice itself, apart from anything the watch remembers: the newest healthy sample is read.
    const facts = readHealthFacts(host.db, dir, () => "ok", now).lenovo!;
    assert.equal(facts.sampleAt, newestHealthy);
    assert.equal(facts.storage![0]!.usedBytes, 10 * GB);
    assert.deepEqual(watch(() => now).tick(), [], "the late sample does not reopen it after a restart");
    assert.equal((await rows())[0]!.severity, "info");
  });

  it("a burst of late samples through the telemetry route cannot push out the newest one", async () => {
    const enrolled = await request("collectors", "POST", { name: "Lenovo", platform: "ubuntu", inventoryId: "lenovo", intervalSec: 30 });
    assert.equal(enrolled.status, 200);
    const { token, id } = (await enrolled.json()) as { token: string; id: string };
    const send = async (collectedAt: number, usedBytes: number) => {
      host.db.prepare("update collectors set last_heartbeat_at = null where id = ?").run(id);
      const r = await host.handle(new Request("http://127.0.0.1/api/v1/telemetry", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ collectedAt, hostname: "fixture", storage: [{ mount: "/", usedBytes, totalBytes: 100 * GB }] }) }));
      assert.equal(r.status, 200);
    };
    const newest = Date.now();
    await send(newest, 10 * GB);
    for (let i = 0; i < 205; i++) await send(newest - 3_600_000 - i * 1000, 99 * GB);
    const kept = host.db.prepare("select count(*) as n, max(collected_at) as newest from telemetry where collector_id = ?").get(id) as { n: number; newest: number };
    assert.equal(kept.n, 201, "the latest 200 by arrival, plus the newest by collection time");
    assert.equal(kept.newest, newest);
    const facts = readHealthFacts(host.db, dir, () => "ok", Date.now()).lenovo!;
    assert.equal(facts.storage?.[0]?.usedBytes, 10 * GB);
  });

  it("a sample stamped in the future is not used, and a delayed one counts from when it was taken", () => {
    const now = Date.now();
    lenovoSample(now, full);
    host.db.prepare("update telemetry set collected_at = ? where collector_id = 'c-lenovo'").run(now + 3_600_000);
    const ahead = readHealthFacts(host.db, dir, () => "ok", now).lenovo!;
    assert.equal(ahead.sampleAt, null);
    assert.equal(ahead.storage, null);
    host.db.prepare("update telemetry set collected_at = ? where collector_id = 'c-lenovo'").run(now - 2 * 3_600_000);
    assert.equal(readHealthFacts(host.db, dir, () => "ok", now).lenovo!.sampleAt, now - 2 * 3_600_000);
    assert.deepEqual(watch(() => now).tick(), [], "a two-hour-old sample is not evidence");
  });

  it("a silent Lenovo is reported, and its old disk reading is not", () => {
    const now = Date.now();
    lenovoSample(now - 2 * 3_600_000, { storage: [{ mount: "/", usedBytes: 99 * GB, totalBytes: 100 * GB }], docker: [] });
    assert.deepEqual(watch(() => now).tick().map((p) => p.subject), ["health.lenovo-silent"]);
  });
});

describe("sample figures are checked before use", () => {
  it("drops disks without a sane size and containers without a name and status", () => {
    const lists = sampleLists({
      storage: [
        { mount: "/", usedBytes: 10, totalBytes: 100 },
        { mount: "/nan", usedBytes: Number.NaN, totalBytes: 100 },
        { mount: "/neg", usedBytes: -1, totalBytes: 100 },
        { mount: "/str", usedBytes: "90", totalBytes: "100" },
        { mount: "/zero", usedBytes: 0, totalBytes: 0 },
        { mount: "/over", usedBytes: 200, totalBytes: 100 },
        { mount: "", usedBytes: 1, totalBytes: 2 },
        null,
      ],
      docker: [{ name: "a", status: "Up 1 hour", health: null }, { name: "b" }, { status: "Up" }, "x", { name: "c", status: "Banana" }, { name: "d", status: "Up 1 hour", health: 5 }, { name: "e", status: "Up 1 hour", health: "fine" }, { name: "f", status: "Exited (0) 1 hour ago", health: "unhealthy" }],
    });
    assert.deepEqual(lists.storage, [{ mount: "/", usedBytes: 10, totalBytes: 100 }]);
    assert.deepEqual(lists.docker, [{ name: "a", status: "Up 1 hour", health: null }, { name: "f", status: "Exited (0) 1 hour ago", health: "unhealthy" }]);
    assert.deepEqual(lists.rejected, { disks: ["/nan", "/neg", "/str", "/zero", "/over", null, null], containers: ["b", null, null, "c", "d", "e"] });
    const none = { storage: null, docker: null, rejected: { disks: [], containers: [] } };
    assert.deepEqual(sampleLists({ storage: "nope" }), none);
    assert.deepEqual(sampleLists(null), none);
  });
});
