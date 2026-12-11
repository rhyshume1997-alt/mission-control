// FIXTURES, NOT LIVE DATA: a temporary database filled with hand-written records. No collector, worker or device is contacted.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createMissionHost } from "./router.ts";
import { DatabaseSync } from "node:sqlite";
import { applyMigrations } from "./db.ts";
import { createSysStore, ingestSysSources } from "./sys-store.ts";
import { observatorySchema, radarSchema } from "../sys/radar-schema.ts";

async function host() {
  const dataDir = mkdtempSync(join(tmpdir(), "mc-radar-"));
  const clock = { t: Date.now() };
  const h = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-radar-test-pw", previewSession: false, sessionMs: 3_600_000, now: () => clock.t, agentsLive: true });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => h.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const login = async (email: string, password: string) => (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email, password })).headers.get("set-cookie")?.split(";")[0] ?? "";
  const cookie = await login("operator@localhost", "isolated-radar-test-pw");
  const get = (path: string, c = cookie) => raw(path, "GET", { cookie: c });
  const dump = () => JSON.stringify(h.db.prepare("select name from sqlite_schema where type = 'table' order by name").all().map((t) => h.db.prepare(`select * from ${String(t.name)}`).all()), (_k, v) => (typeof v === "bigint" ? Number(v) : v));
  return { h, clock, raw, login, cookie, get, dump, done: () => { h.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
type S = Awaited<ReturnType<typeof host>>;
const seed = (s: S) => {
  const { db } = s.h;
  const now = s.clock.t;
  const payload = JSON.stringify({ hostname: "desk", cpu: { percent: 10, tempC: 50 }, memory: { usedBytes: 1, totalBytes: 2 }, storage: null, network: { rxBytesPerSec: null, txBytesPerSec: null }, gpu: null, uptimeSec: 5, temperatures: null, docker: null, errors: [], readings: [] });
  db.prepare("insert into collectors (id, name, platform, token_hash, interval_sec, created_at, created_by) values ('c1', 'Desk', 'windows', 'h1', 30, ?, 'op')").run(now - 86_400_000);
  db.prepare("insert into collectors (id, name, platform, token_hash, interval_sec, created_at, created_by) values ('c2', 'Lab', 'ubuntu', 'h2', 30, ?, 'op')").run(now - 86_400_000);
  db.prepare("insert into collectors (id, name, platform, token_hash, interval_sec, created_at, created_by, revoked_at) values ('c3', 'Gone', 'ubuntu', 'h3', 30, ?, 'op', ?)").run(now - 86_400_000, now - 1000);
  db.prepare("insert into telemetry (collector_id, received_at, collected_at, payload) values ('c1', ?, ?, ?)").run(now - 5_000, now - 5_000, payload);
  db.prepare("insert into telemetry (collector_id, received_at, collected_at, payload) values ('c2', ?, ?, ?)").run(now - 5 * 3_600_000, now - 5 * 3_600_000, payload);
  const reading = { schema: 1, source: "sys-sources", observedAt: now - 20_000, intervalSec: 60,
    tailnet: { state: "ok", truncated: false, devices: [{ id: "dev-1", name: "phone", dnsLabel: "phone", os: "iOS", online: true, self: false, createdAt: null }, { id: "dev-2", name: "box", dnsLabel: "box", os: "linux", online: false, self: false, createdAt: null }] },
    listeningPorts: { state: "not_configured", ports: [], truncated: false } };
  db.prepare("insert into sys_source_readings (collector_id, received_at, observed_at, state, payload) values ('c1', ?, ?, 'invalid', ?)").run(now - 60_000, now - 60_000, JSON.stringify({ error: "x" }));
  db.prepare("insert into sys_source_readings (collector_id, received_at, observed_at, state, payload) values ('c1', ?, ?, 'ok', ?)").run(now - 20_000, now - 20_000, JSON.stringify(reading));
  db.prepare("insert into sys_baseline_lists (kind, approved_at, approved_by) values ('tailnet_device', ?, 'op')").run(now);
  db.prepare("insert into sys_baselines (kind, key, label, approved_at, approved_by) values ('tailnet_device', 'dev-2', 'box', ?, 'op')").run(now);
  db.prepare("insert into workers (id, name, salt, secret_hash, created_at, created_by, last_seen) values ('w1', 'Worker', 's', 'h', ?, 'op', ?)").run(now - 1000, now - 1000);
  db.prepare(`insert into sys_incidents (id, fingerprint, rule_id, rule_version, ruleset, severity, classification, title, subject, summary, evidence, action, state, occurrences, first_seen, last_seen, last_key, active, updated_at)
    values ('si-000000000001', 'fp1', 'firewall.active_profile_off', 1, 'x', 'high', 'unusual_activity', 'Firewall off', 'desktop:c1', 'sum', '{}', 'act', 'open', 1, ?, ?, 'k', 1, ?)`).run(now - 3_600_000, now - 1000, now);
  db.prepare(`insert into sys_incidents (id, fingerprint, rule_id, rule_version, ruleset, severity, classification, title, subject, summary, evidence, action, state, occurrences, first_seen, last_seen, last_key, active, resolved_at, updated_at)
    values ('si-000000000002', 'fp2', 'backups.stale', 1, 'x', 'low', 'unusual_activity', 'Old one', 'backups', 'sum', '{}', 'act', 'resolved', 1, ?, ?, null, 0, ?, ?)`).run(now - 3 * 86_400_000, now - 3 * 86_400_000, now - 86_400_000, now);
};

describe("radar and observatory routes", () => {
  it("are operator only: anonymous and viewer sessions get 404, like the other Sys routes", async () => {
    const s = await host();
    try {
      assert.equal((await s.raw("sys/radar")).status, 404);
      assert.equal((await s.raw("sys/observatory")).status, 404);
      assert.equal((await s.raw("admin/viewers", "POST", { cookie: s.cookie, "x-mc-request": "1" }, { email: "viewer@localhost", password: "viewer-password-123" })).status, 200);
      const viewer = await s.login("viewer@localhost", "viewer-password-123");
      assert.ok(viewer);
      for (const p of ["sys/radar", "sys/observatory"]) assert.equal((await s.get(p, viewer)).status, 404, p);
      assert.equal((await s.get("sys/radar")).status, 200);
      assert.equal((await s.get("sys/observatory")).status, 200);
    } finally { s.done(); }
  });

  it("validates the query (none is accepted), takes GET only and never writes", async () => {
    const s = await host();
    try {
      seed(s);
      const before = s.dump();
      for (const p of ["sys/radar?x=1", "sys/observatory?window=7d", "sys/radar?state=reporting"]) assert.equal((await s.get(p)).status, 400, p);
      for (const m of ["POST", "PUT", "DELETE"]) for (const p of ["sys/radar", "sys/observatory"]) assert.equal((await s.raw(p, m, { cookie: s.cookie, "x-mc-request": "1" }, {})).status, 404, `${m} ${p}`);
      for (let n = 0; n < 3; n++) { assert.equal((await s.get("sys/radar")).status, 200); assert.equal((await s.get("sys/observatory")).status, 200); }
      assert.equal(s.dump(), before, "reading the radar changed no table, and ran no evaluation");
      assert.equal(((await (await s.get("sys/state")).json()) as any).at, null, "no snapshot was created");
    } finally { s.done(); }
  });

  it("an empty Mission Control has no contacts at all", async () => {
    const s = await host();
    try {
      const radar = radarSchema.parse(await (await s.get("sys/radar")).json());
      assert.deepEqual(radar.contacts, []);
      assert.deepEqual(radar.counts, { reporting: 0, stale: 0, offline: 0, unknown: 0, incident: 0 });
      assert.deepEqual(observatorySchema.parse(await (await s.get("sys/observatory")).json()).hosts, []);
    } finally { s.done(); }
  });

  it("every contact is a recorded row: revoked collectors are left out, and nothing is invented", async () => {
    const s = await host();
    try {
      seed(s);
      const radar = radarSchema.parse(await (await s.get("sys/radar")).json());
      const by = Object.fromEntries(radar.contacts.map((c) => [c.id, c]));
      assert.deepEqual(Object.keys(by).sort(), ["collector:c1", "collector:c2", "incident:si-000000000001", "tailnet_device:dev-1", "tailnet_device:dev-2", "worker:w1"]);
      assert.equal(by["collector:c1"]!.state, "reporting");
      assert.equal(by["collector:c2"]!.state, "stale", "five hours of silence is stale, not offline");
      assert.equal(by["worker:w1"]!.state, "reporting");
      assert.equal(by["tailnet_device:dev-1"]!.state, "unknown", "not on the approved list");
      assert.equal(by["tailnet_device:dev-2"]!.state, "offline", "approved, and the current reading says offline");
      assert.equal(by["incident:si-000000000001"]!.severity, "high");
      assert.deepEqual(by["collector:c1"]!.related.map((r) => r.id), ["si-000000000001"]);
      assert.ok(!radar.contacts.some((c) => c.recordId === "si-000000000002"), "resolved incidents are not on the radar");
    } finally { s.done(); }
  });

  it("a later inventory reading that could not read the tailnet does not erase the devices already recorded", async () => {
    const s = await host();
    try {
      seed(s);
      const now = s.clock.t;
      const bad = (tailnet: object) => JSON.stringify({ schema: 1, source: "sys-sources", observedAt: now - 5_000, intervalSec: 60, tailnet, listeningPorts: { state: "not_configured", ports: [], truncated: false } });
      s.h.db.prepare("insert into sys_source_readings (collector_id, received_at, observed_at, state, payload) values ('c1', ?, ?, 'ok', ?)").run(now - 5_000, now - 5_000, bad({ state: "unavailable", devices: [], truncated: false }));
      let radar = radarSchema.parse(await (await s.get("sys/radar")).json());
      let by = Object.fromEntries(radar.contacts.map((c) => [c.id, c]));
      assert.ok(by["tailnet_device:dev-1"] && by["tailnet_device:dev-2"], "both devices are still there");
      assert.equal(by["tailnet_device:dev-2"]!.state, "stale", "stale, not gone and not offline");
      assert.equal(by["tailnet_device:dev-2"]!.lastSeen, now - 20_000, "from the last successful observation");
      // Only a successful reading with an empty list removes them.
      s.h.db.prepare("insert into sys_source_readings (collector_id, received_at, observed_at, state, payload) values ('c1', ?, ?, 'ok', ?)").run(now - 1_000, now - 1_000, bad({ state: "ok", devices: [], truncated: false }));
      radar = radarSchema.parse(await (await s.get("sys/radar")).json());
      by = Object.fromEntries(radar.contacts.map((c) => [c.id, c]));
      assert.ok(!by["tailnet_device:dev-1"] && !by["tailnet_device:dev-2"]);
      // Nested failures count as failures.
      const o = observatorySchema.parse(await (await s.get("sys/observatory")).json());
      assert.equal(o.hosts.find((h) => h.id === "c1")!.failureRecords, 2, "the invalid envelope and the unavailable tailnet");
    } finally { s.done(); }
  });

  it("hours whose rows retention removed are 'not retained', not missing", async () => {
    const s = await host();
    try {
      const { db } = s.h;
      const now = s.clock.t;
      db.prepare("insert into collectors (id, name, platform, token_hash, interval_sec, created_at, created_by) values ('c9', 'Busy', 'ubuntu', 'h9', 30, ?, 'op')").run(now - 3 * 86_400_000);
      const p = JSON.stringify({ hostname: "b", cpu: { percent: 1, tempC: null }, memory: { usedBytes: 1, totalBytes: 2 }, errors: [] });
      // 200 samples at 36 s cover only the newest two hours: the cap was reached and older rows are gone.
      const ins = db.prepare("insert into telemetry (collector_id, received_at, collected_at, payload) values ('c9', ?, ?, ?)");
      for (let i = 0; i < 200; i++) ins.run(now - i * 36_000, now - i * 36_000, p);
      const host9 = observatorySchema.parse(await (await s.get("sys/observatory")).json()).hosts.find((h) => h.id === "c9")!;
      assert.equal(host9.missingHours, 0, "reported fine all day; the empty hours are retention, not silence");
      assert.ok(host9.unretainedHours >= 20);
      assert.ok(host9.hourly.some((h) => h.state === "unretained"));
    } finally { s.done(); }
  });

  it("says where the data comes from: real on an ordinary host, fixture on a preview host, simulated on a simulation host", async () => {
    const s = await host();
    try {
      assert.equal(radarSchema.parse(await (await s.get("sys/radar")).json()).provenance, "real");
      assert.equal(observatorySchema.parse(await (await s.get("sys/observatory")).json()).provenance, "real");
    } finally { s.done(); }
    const db = new DatabaseSync(":memory:");
    applyMigrations(db);
    for (const want of ["real", "fixture", "simulated"] as const) {
      const store = createSysStore(db, { backupsEnabled: () => false, provenance: want });
      assert.equal(store.radar().provenance, want);
      assert.equal(store.observatory().provenance, want);
    }
    assert.equal(createSysStore(db, { backupsEnabled: () => false }).radar().provenance, "real", "real unless the host says otherwise");
    db.close();
  });

  const iso = (t: number) => new Date(Math.floor(t / 1000) * 1000).toISOString().replace(".000Z", "Z");
  const report = (t: number, tailnet: object) => ({ schema: 1, source: "sys-sources", observedAt: iso(t), intervalSec: 60, tailnet, listeningPorts: { state: "not_configured", ports: [], truncated: false } });
  const listed = (ids: string[], truncated = false) => ({ state: "ok", truncated, devices: ids.map((id) => ({ id, name: id, dnsLabel: id, os: "linux", online: true, self: false, createdAt: null })) });
  const radarOf = async (s: S) => { const r = radarSchema.parse(await (await s.get("sys/radar")).json()); return { ...r, contacts: r.contacts.filter((c) => c.kind === "tailnet_device") }; };
  const enrol = (s: S) => s.h.db.prepare("insert into collectors (id, name, platform, token_hash, interval_sec, created_at, created_by) values ('c1', 'Desk', 'windows', 'h1', 30, ?, 'op')").run(s.clock.t - 86_400_000);

  it("keeps the last good inventory through 650 consecutive failed ones, as stale devices, and never as gone", async () => {
    const s = await host();
    try {
      enrol(s);
      const now = s.clock.t;
      assert.equal(ingestSysSources(s.h.db, "c1", report(now - 3_000_000, listed(["dev-a", "dev-b"])), now - 3_000_000).stored, true);
      for (let i = 0; i < 650; i++) ingestSysSources(s.h.db, "c1", report(now - 2_000_000 + i * 1000, { state: "unavailable", devices: [], truncated: false }), now - 2_000_000 + i * 1000);
      assert.ok(Number(s.h.db.prepare("select count(*) as n from sys_source_readings").get()!.n) <= 602, "storage stays within the true maximum of 602");
      const by = Object.fromEntries((await radarOf(s)).contacts.map((c) => [c.id, c]));
      assert.deepEqual(Object.keys(by).sort(), ["tailnet_device:dev-a", "tailnet_device:dev-b"]);
      assert.equal(by["tailnet_device:dev-a"]!.state, "unknown", "not approved: unknown, but still present");
      assert.match(by["tailnet_device:dev-a"]!.reason, /later inventory reading failed|not current/);
    } finally { s.done(); }
  });

  const count = (s: S, id = "c1") => Number(s.h.db.prepare("select count(*) as n from sys_source_readings where collector_id = ?").get(id)!.n);
  const nested = (t: number) => report(t, { state: "unavailable", devices: [], truncated: false });

  it("650 invalid outer envelopes after two distinct successful records keep both protected rows: exactly 602 rows", async () => {
    const s = await host();
    try {
      enrol(s);
      const now = s.clock.t;
      ingestSysSources(s.h.db, "c1", report(now - 3_000_000, listed(["dev-a"])), now - 3_000_000);
      ingestSysSources(s.h.db, "c1", nested(now - 2_900_000), now - 2_900_000);
      for (let i = 0; i < 650; i++) ingestSysSources(s.h.db, "c1", { garbage: true }, now - 2_000_000 + i * 1000);
      assert.equal(count(s), 602);
      const states = s.h.db.prepare("select state, json_extract(payload, '$.tailnet.state') as t from sys_source_readings where collector_id = 'c1' and received_at < ? order by received_at").all(now - 2_500_000).map((r) => `${r.state}/${r.t}`);
      assert.deepEqual(states, ["ok/ok", "ok/unavailable"], "both protected rows survive");
    } finally { s.done(); }
  });

  it("an old protected inventory with newer retained readings does not make discarded hours look missing", async () => {
    const s = await host();
    try {
      enrol(s);
      const now = s.clock.t;
      ingestSysSources(s.h.db, "c1", report(now - 20 * 3_600_000, listed(["dev-a"])), now - 20 * 3_600_000);
      for (let i = 0; i < 650; i++) ingestSysSources(s.h.db, "c1", { garbage: true }, now - 3 * 3_600_000 + i * 16_000);
      const h = observatorySchema.parse(await (await s.get("sys/observatory")).json()).hosts.find((x) => x.id === "c1")!;
      assert.equal(h.missingHours, 0, "the hours between are not retained, not missing");
      assert.ok(h.unretainedHours >= 15);
      assert.ok(h.hourly.some((x) => x.state === "records" && x.startsAt < now - 19 * 3_600_000), "the old protected row is still shown as the single observation it is");
    } finally { s.done(); }
  });

  it("a later successful complete inventory makes the previously protected rows eligible for pruning", async () => {
    const s = await host();
    try {
      enrol(s);
      const now = s.clock.t;
      ingestSysSources(s.h.db, "c1", report(now - 3_000_000, listed(["dev-a"])), now - 3_000_000);
      for (let i = 0; i < 650; i++) ingestSysSources(s.h.db, "c1", { garbage: true }, now - 2_000_000 + i * 1000);
      assert.equal(count(s), 601);
      ingestSysSources(s.h.db, "c1", report(now - 1_000, listed(["dev-b"])), now - 1_000);
      assert.equal(count(s), 600, "the old protected inventory is gone");
      assert.equal(s.h.db.prepare("select count(*) as n from sys_source_readings where received_at < ?").get(now - 2_500_000)!.n, 0);
    } finally { s.done(); }
  });

  it("each collector is bounded independently", async () => {
    const s = await host();
    try {
      enrol(s);
      s.h.db.prepare("insert into collectors (id, name, platform, token_hash, interval_sec, created_at, created_by) values ('c2', 'Lab', 'ubuntu', 'h2', 30, ?, 'op')").run(s.clock.t - 86_400_000);
      const now = s.clock.t;
      ingestSysSources(s.h.db, "c1", report(now - 3_000_000, listed(["dev-a"])), now - 3_000_000);
      for (let i = 0; i < 650; i++) { ingestSysSources(s.h.db, "c1", { garbage: true }, now - 2_000_000 + i * 1000); ingestSysSources(s.h.db, "c2", { garbage: true }, now - 2_000_000 + i * 1000); }
      assert.equal(count(s, "c1"), 601);
      assert.equal(count(s, "c2"), 600, "c2 has no protected row and is untouched by c1's");
    } finally { s.done(); }
  });

  it("says inventory history is unavailable when no successful tailnet reading is kept at all", async () => {
    const s = await host();
    try {
      enrol(s);
      const now = s.clock.t;
      ingestSysSources(s.h.db, "c1", report(now - 1000, { state: "unavailable", devices: [], truncated: false }), now - 1000);
      const r = await radarOf(s);
      assert.deepEqual(r.contacts, []);
      assert.deepEqual(r.notes.map((n) => n.kind), ["inventory_history_unavailable"]);
    } finally { s.done(); }
  });

  it("a successful but truncated inventory is incomplete: it is said so, and omitted devices are not called gone", async () => {
    const s = await host();
    try {
      enrol(s);
      const now = s.clock.t;
      ingestSysSources(s.h.db, "c1", report(now - 1000, listed(["dev-a"], true)), now - 1000);
      const r = await radarOf(s);
      assert.deepEqual(r.contacts.map((c) => c.id), ["tailnet_device:dev-a"]);
      assert.deepEqual(r.notes.map((n) => n.kind), ["inventory_truncated"]);
      assert.match(r.notes[0]!.text, /may still exist/);
    } finally { s.done(); }
  });

  it("chooses the latest reading by receipt time then id, whatever order the rows were inserted in", async () => {
    const s = await host();
    try {
      enrol(s);
      const now = s.clock.t;
      // Rows are stored in the parsed shape: observedAt is a number.
      const put = (received: number, payload: { observedAt: string }, state = "ok") => s.h.db.prepare("insert into sys_source_readings (collector_id, received_at, observed_at, state, payload) values ('c1', ?, ?, ?, ?)").run(received, received, state, JSON.stringify({ ...payload, observedAt: Date.parse(payload.observedAt) }));
      // Inserted first but received last: this is the latest good reading.
      put(now - 10_000, report(now - 10_000, listed(["newest"])));
      put(now - 50_000, report(now - 50_000, listed(["older"])));
      let ids = (await radarOf(s)).contacts.map((c) => c.id);
      assert.deepEqual(ids, ["tailnet_device:newest"]);
      // A failure inserted later (higher id) but received BEFORE the good reading is not "later".
      put(now - 20_000, report(now - 20_000, { state: "unavailable", devices: [], truncated: false }));
      assert.equal((await radarOf(s)).contacts[0]!.state, "unknown", "no newer failure, so not forced stale");
      assert.doesNotMatch((await radarOf(s)).contacts[0]!.reason, /later inventory reading failed/);
      // A failure inserted earlier (lower id) is later when it was received later.
      put(now - 5_000, report(now - 5_000, { state: "invalid", devices: [], truncated: false }));
      ids = (await radarOf(s)).contacts.map((c) => c.reason);
      assert.match(ids[0]!, /later inventory reading failed/);
    } finally { s.done(); }
  });

  it("counts every incident: 2,000 resolved plus live ones, by severity, with no row limit", async () => {
    const s = await host();
    try {
      const now = s.clock.t;
      const ins = s.h.db.prepare(`insert into sys_incidents (id, fingerprint, rule_id, rule_version, ruleset, severity, classification, title, subject, summary, evidence, action, state, occurrences, first_seen, last_seen, last_key, active, resolved_at, updated_at)
        values (?, ?, 'backups.stale', 1, 'x', ?, 'unusual_activity', 't', 'backups', 's', '{}', 'a', ?, 1, ?, ?, null, 0, ?, ?)`);
      s.h.db.exec("begin");
      for (let i = 0; i < 2000; i++) ins.run(`si-${String(i).padStart(12, "0")}`, `r${i}`, "low", "resolved", now - 3_600_000, now - 3_600_000, now, now);
      for (let i = 0; i < 5; i++) ins.run(`si-f${String(i).padStart(11, "0")}`, `l${i}`, i < 2 ? "high" : "medium", i === 4 ? "acknowledged" : "open", now - 3_600_000, now - 1000, null, now);
      s.h.db.exec("commit");
      const o = observatorySchema.parse(await (await s.get("sys/observatory")).json());
      assert.deepEqual(o.incidents.map((w) => [w.total, w.bySeverity.low, w.bySeverity.high, w.bySeverity.medium]), [[2005, 2000, 2, 3], [2005, 2000, 2, 3]]);
      assert.deepEqual([o.openNow.total, o.openNow.bySeverity.high, o.openNow.bySeverity.medium, o.openNow.bySeverity.low], [5, 2, 3, 0]);
    } finally { s.done(); }
  });

  it("the observatory counts incidents, separates failures from gaps and says what a host does not report", async () => {
    const s = await host();
    try {
      seed(s);
      const o = observatorySchema.parse(await (await s.get("sys/observatory")).json());
      assert.deepEqual(o.incidents.map((w) => w.total), [1, 2]);
      assert.equal(o.openNow.total, 1);
      const desk = o.hosts.find((h) => h.id === "c1")!;
      const lab = o.hosts.find((h) => h.id === "c2")!;
      assert.equal(desk.failureRecords, 1, "the invalid inventory reading is a recorded failure");
      assert.equal(lab.failureRecords, 0);
      assert.equal(lab.freshness, "stale");
      assert.equal(desk.coverage.find((c) => c.key === "coolant")!.reported, false);
      assert.equal(desk.coverage.find((c) => c.key === "cpu_temp")!.reported, true);
      assert.ok(!o.hosts.some((h) => h.id === "c3"), "a revoked collector is not a host");
    } finally { s.done(); }
  });

  it("leaves the tablet viewer feed and the other Sys routes as they were", async () => {
    const s = await host();
    try {
      seed(s);
      assert.equal((await s.get("sys/state")).status, 200);
      const office = await s.get("office/state");
      assert.ok([200, 401, 404].includes(office.status));
      assert.ok(!JSON.stringify(await office.json().catch(() => ({}))).includes("tailnet_device"), "no device identity reaches the office feed");
    } finally { s.done(); }
  });
});
