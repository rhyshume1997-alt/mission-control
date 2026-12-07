// FIXTURES, NOT LIVE DATA: temporary databases, hand-written readings and simulated sign-in failures. No collector,
// worker or real system is touched; nothing here changes Defender, the firewall or any setting.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { createMissionHost } from "./router.ts";
import { MIGRATIONS, applyMigrations } from "./db.ts";
import { recordEvaluation, sysMigration } from "./sys-store.ts";
import type { Evaluation, Finding } from "../sys/engine.ts";
import { RULESET_VERSION, RULES } from "../sys/rules.ts";

const core = { hostname: "lenovo", cpu: { percent: 4, tempC: null }, memory: { usedBytes: 1, totalBytes: 2 }, errors: [] };
const fixture = JSON.parse(readFileSync(new URL("../sys/fixtures/windows-security-reading.json", import.meta.url), "utf8")) as { report: any };

describe("migration 0029 on an existing database", () => {
  it("is numbered 0029, applies after every earlier migration, keeps existing rows, and is additive", () => {
    assert.equal(sysMigration.name, "0029_sys_incidents.sql");
    assert.equal(MIGRATIONS.at(-1)!.name, "0029_sys_incidents.sql");
    const db = new DatabaseSync(":memory:");
    db.exec("pragma foreign_keys = ON");
    // An existing production-shaped database: every migration up to 0024, with data in it.
    db.exec("create table schema_migrations (name text primary key, applied_at integer not null)");
    for (const m of MIGRATIONS.slice(0, -1)) { db.exec(m.sql); db.prepare("insert into schema_migrations values (?, ?)").run(m.name, 1); }
    db.prepare("insert into collectors (id, name, platform, token_hash, interval_sec, created_at, created_by) values ('c1', 'Desktop', 'windows', 'h', 30, 1, 'op')").run();
    db.prepare("insert into audit_log (at, actor, action, detail) values (1, 'a', 'Sign-in failed', 'Rejected')").run();
    db.prepare("insert into worker_logs (task_id, attempt, seq, line_no, line, at) values ('t-1', 1, 1, 1, 'hello', 5)").run();
    const tablesBefore = db.prepare("select name, sql from sqlite_schema where type = 'table' and name not like 'sys_%'").all();
    assert.deepEqual(applyMigrations(db), ["0029_sys_incidents.sql"]);
    assert.deepEqual(db.prepare("select name, sql from sqlite_schema where type = 'table' and name not like 'sys_%'").all(), tablesBefore, "no existing table changed");
    assert.equal(db.prepare("select count(*) as n from collectors").get()!.n, 1);
    assert.equal(db.prepare("select count(*) as n from worker_logs").get()!.n, 1);
    for (const t of ["sys_incidents", "sys_incident_events", "sys_baselines", "sys_baseline_lists", "sys_source_readings", "sys_signals", "sys_briefings", "sys_relays"]) assert.ok(db.prepare("select 1 from sqlite_schema where name = ?").get(t), t);
    assert.ok(db.prepare("select 1 from sqlite_schema where name = 'worker_logs_at'").get());
    assert.deepEqual(applyMigrations(db), [], "idempotent");
    db.close();
  });
});

describe("deduplication and the incident trail", () => {
  const finding = (key: string, subject = "desktop:c1"): Finding => ({ ruleId: "firewall.active_profile_off", ruleVersion: 1, severity: "high", classification: "unusual_activity", title: "Windows Firewall is off for a profile in use", subject, summary: "Windows Firewall is off.", evidence: { device: "Desktop", profilesOff: "public" }, observationKey: key, action: "Check it." });
  const evaluation = (at: number, findings: Finding[], unavailable: string[] = []): Evaluation => ({
    at, ruleset: RULESET_VERSION, findings,
    outcomes: RULES.map((r) => ({ ruleId: r.id, status: findings.some((f) => f.ruleId === r.id) ? "fired" : unavailable.includes(r.id) ? "unavailable" : "clear", note: "" })),
  });
  const setup = () => {
    const db = new DatabaseSync(":memory:");
    db.exec("pragma foreign_keys = ON");
    applyMigrations(db);
    const live = () => db.prepare("select * from sys_incidents order by first_seen, id").all();
    const events = (id: string) => db.prepare("select event from sys_incident_events where incident_id = ? order by seq").all(id).map((r) => String(r.event));
    return { db, live, events };
  };

  it("repeats with the same observation are one occurrence; a new observation adds one; one incident throughout", () => {
    const { db, live, events } = setup();
    const first = recordEvaluation(db, evaluation(1000, [finding("public")]));
    assert.equal(first.opened.length, 1);
    recordEvaluation(db, evaluation(2000, [finding("public")]));
    recordEvaluation(db, evaluation(3000, [finding("public")]));
    assert.equal(live().length, 1);
    assert.equal(live()[0]!.occurrences, 1);
    recordEvaluation(db, evaluation(4000, [finding("public,private")]));
    assert.equal(live()[0]!.occurrences, 2);
    assert.equal(live()[0]!.last_seen, 4000);
    assert.deepEqual(events(String(live()[0]!.id)), ["opened", "recurred"]);
    // A second subject is a second incident.
    recordEvaluation(db, evaluation(5000, [finding("public,private"), finding("public", "desktop:c2")]));
    assert.equal(live().length, 2);
  });

  it("a condition that clears stays open until the owner resolves it; an unreadable rule assumes nothing", () => {
    const { db, live, events } = setup();
    recordEvaluation(db, evaluation(1000, [finding("public")]));
    recordEvaluation(db, evaluation(2000, [], ["firewall.active_profile_off"]));
    assert.equal(live()[0]!.active, 1, "could not check: still active");
    const cleared = recordEvaluation(db, evaluation(3000, []));
    assert.equal(cleared.cleared.length, 1);
    assert.equal(live()[0]!.state, "open", "never resolved automatically");
    assert.equal(live()[0]!.active, 0);
    recordEvaluation(db, evaluation(4000, [finding("public")]));
    assert.equal(live()[0]!.occurrences, 2, "returning after clearing is a new occurrence even with the same key");
    assert.deepEqual(events(String(live()[0]!.id)), ["opened", "cleared", "returned"]);
  });

  it("after the owner resolves an incident, a recurrence opens a new one that points back to it", () => {
    const { db, live, events } = setup();
    recordEvaluation(db, evaluation(1000, [finding("public")]));
    const id = String(live()[0]!.id);
    db.prepare("update sys_incidents set state = 'resolved', resolved_at = 1500 where id = ?").run(id);
    recordEvaluation(db, evaluation(2000, [finding("public")]));
    assert.equal(live().length, 2);
    const fresh = live().find((r) => r.id !== id)!;
    assert.equal(fresh.state, "open");
    assert.deepEqual(events(String(fresh.id)), ["opened"]);
    assert.match(String(db.prepare("select note from sys_incident_events where incident_id = ?").get(String(fresh.id))!.note), new RegExp(`after ${id} was resolved`));
    assert.throws(() => db.prepare("insert into sys_incidents select 'si-dup', fingerprint, rule_id, rule_version, ruleset, severity, classification, title, subject, summary, evidence, action, 'open', 1, 1, 1, null, 1, null, null, 1 from sys_incidents where id = ?").run(String(fresh.id)), /UNIQUE/, "one live incident per fingerprint");
  });
});

// ---- The host routes -------------------------------------------------------------------------------------------------

async function host() {
  const dataDir = mkdtempSync(join(tmpdir(), "mc-sys-"));
  const clock = { t: Date.now() };
  const h = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-sys-test-pw", previewSession: false, sessionMs: 3_600_000, now: () => clock.t, agentsLive: true });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    h.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const login = async (email: string, password: string) => (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email, password })).headers.get("set-cookie")?.split(";")[0] ?? "";
  const cookie = await login("operator@localhost", "isolated-sys-test-pw");
  const call = (path: string, method = "GET", body?: object, extra: Record<string, string> = {}) => raw(path, method, { "x-mc-request": "1", cookie, ...extra }, body);
  return { h, clock, raw, call, login, cookie, done: () => { h.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

describe("Sys routes", () => {
  it("are for the operator only: anonymous and viewer sessions get 404", async () => {
    const s = await host();
    try {
      assert.equal((await s.raw("sys/state")).status, 404);
      assert.equal((await s.call("admin/viewers", "POST", { email: "viewer@localhost", password: "viewer-password-123" })).status, 200);
      const viewer = await s.login("viewer@localhost", "viewer-password-123");
      assert.ok(viewer);
      for (const path of ["sys/state", "sys/incidents", "sys/briefing", "sys/rules"]) assert.equal((await s.raw(path, "GET", { cookie: viewer })).status, 404, path);
      assert.equal((await s.raw("sys/baselines/tailnet_device", "POST", { cookie: viewer, "x-mc-request": "1" }, { keys: [] })).status, 404);
      const state = await s.call("sys/state");
      assert.equal(state.status, 200);
      const body = (await state.json()) as any;
      assert.equal(body.outcomes.length, RULES.length);
      assert.ok(body.coverage.length > 10);
      assert.ok(body.briefing.headline);
      assert.equal((await s.call("sys/rules")).status, 200);
    } finally { s.done(); }
  });

  it("writes need the same-origin header and a matching Origin", async () => {
    const s = await host();
    try {
      assert.equal((await s.raw("sys/baselines/tailnet_device", "POST", { cookie: s.cookie }, { keys: [] })).status, 403, "no custom header");
      assert.equal((await s.call("sys/baselines/tailnet_device", "POST", { keys: [] }, { origin: "https://evil.example" })).status, 403, "foreign Origin");
      assert.equal((await s.call("sys/baselines/tailnet_device", "POST", { keys: [] }, { origin: "http://localhost" })).status, 200);
      assert.equal((await s.call("sys/baselines/tailnet_device", "POST", { keys: ["nNEVERSEEN"] })).status, 400, "only what Sys has seen can be approved");
      assert.equal((await s.call("sys/baselines/nonsense", "POST", { keys: [] })).status, 404);
      assert.equal((await s.call("sys/incidents/si-000000000000", "PUT", { state: "resolved" })).status, 404);
      assert.equal((await s.call("sys/incidents/si-000000000000", "PUT", { state: "gone" })).status, 400);
    } finally { s.done(); }
  });

  it("repeated failed sign-ins become one incident the owner can acknowledge and resolve, with an audit trail and an office signal", async () => {
    const s = await host();
    try {
      assert.equal((await s.call("platform/modules/notifications", "PUT", { enabled: true, viewerRead: false })).status, 200);
      for (let n = 0; n < 5; n++) await s.raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: `wrong-${n}` });
      let state = (await (await s.call("sys/state")).json()) as any;
      const incident = state.incidents.find((i: any) => i.ruleId === "auth.repeated_failed_logins");
      assert.ok(incident, "raised");
      assert.equal(incident.state, "open");
      // Office signal: counts and a severity only, no free text.
      const office = ((await (await s.call("office/state")).json()) as any).sys;
      assert.deepEqual(Object.keys(office).sort(), ["confirmedThreat", "highestSeverity", "monitoringUnavailable", "openIncidents"]);
      assert.equal(office.highestSeverity, "high");
      assert.ok(office.openIncidents >= 1);
      // Seen again: still one incident.
      state = (await (await s.call("sys/state")).json()) as any;
      assert.equal(state.incidents.filter((i: any) => i.ruleId === "auth.repeated_failed_logins").length, 1);
      // The owner acknowledges, then resolves. Illegal moves are refused.
      let res = await s.call(`sys/incidents/${incident.id}`, "PUT", { state: "acknowledged", note: "Me, mistyping." });
      assert.equal(res.status, 200);
      res = await s.call(`sys/incidents/${incident.id}`, "PUT", { state: "resolved" });
      const detail = (await res.json()) as any;
      assert.equal(detail.incident.state, "resolved");
      assert.deepEqual(detail.events.map((e: any) => [e.actor, e.event]), [["sys", "opened"], ["operator@localhost", "acknowledged"], ["operator@localhost", "resolved"]]);
      assert.equal((await s.call(`sys/incidents/${incident.id}`, "PUT", { state: "open" })).status, 409);
      // A high incident reached the notifications inbox, from source sys.
      const db = s.h.db;
      assert.ok(db.prepare("select 1 from platform_notifications where source = 'sys' and subject = ?").get(incident.id));
      assert.ok(db.prepare("select 1 from audit_log where action = 'Sys incident updated' and detail = ?").get(`${incident.id} resolved`));
    } finally { s.done(); }
  });

  it("a relay to Ozo is only a proposal until the owner approves it", async () => {
    const s = await host();
    try {
      for (let n = 0; n < 5; n++) await s.raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: `wrong-${n}` });
      const state = (await (await s.call("sys/state")).json()) as any;
      assert.equal(s.h.db.prepare("select count(*) as n from platform_notifications").get()!.n, 0, "nothing is sent while notifications are switched off");
      const id = state.incidents[0].id;
      const proposed = await s.call(`sys/incidents/${id}/relay`, "POST", {});
      assert.equal(proposed.status, 201);
      const relayId = ((await proposed.json()) as any).id;
      assert.equal((await s.call(`sys/incidents/${id}/relay`, "POST", {})).status, 409, "one proposal at a time");
      let detail = (await (await s.call(`sys/incidents/${id}`)).json()) as any;
      assert.equal(detail.relays[0].state, "proposed");
      assert.match(detail.relays[0].brief, /Do not take any action/);
      assert.equal((await s.call(`sys/relays/${relayId}`, "POST", { approve: true })).status, 200);
      assert.equal((await s.call(`sys/relays/${relayId}`, "POST", { approve: false })).status, 409);
      detail = (await (await s.call(`sys/incidents/${id}`)).json()) as any;
      assert.deepEqual([detail.relays[0].state, detail.relays[0].decidedBy], ["approved", "operator@localhost"]);
    } finally { s.done(); }
  });

  it("collector inventory and refused credentials feed the rules; an unapproved device fires once the owner approves a list", async () => {
    const s = await host();
    try {
      const issued = (await (await s.call("collectors", "POST", { name: "Lenovo", platform: "ubuntu", inventoryId: "lenovo", intervalSec: 30 })).json()) as { token: string };
      const post = (body: object, token = issued.token) => s.raw("telemetry", "POST", { authorization: `Bearer ${token}`, "content-type": "application/json" }, body);
      const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, "Z");
      const reading = (devices: object[]) => ({ schema: 1, source: "sys-sources", observedAt: iso(s.clock.t), intervalSec: 300, tailnet: { state: "ok", truncated: false, devices }, listeningPorts: { state: "ok", truncated: false, ports: [{ protocol: "tcp", port: 22, scope: "tailnet" }] } });
      const mine = { id: "nMINE", name: "homelab", dnsLabel: "homelab", os: "linux", online: true, self: true, createdAt: null };
      let res = await post({ ...core, sysSources: reading([mine]) });
      assert.deepEqual(((await res.json()) as any).sysSources, { stored: true });
      let state = (await (await s.call("sys/state")).json()) as any;
      assert.equal(state.outcomes.find((o: any) => o.ruleId === "tailnet.unfamiliar_device").status, "unavailable", "no approved list yet");
      assert.equal((await s.call("sys/baselines/tailnet_device", "POST", { keys: ["nMINE"] })).status, 200);
      assert.equal((await s.call("sys/baselines/listening_port", "POST", { keys: [state.inventory.ports[0].key] })).status, 200);
      s.clock.t += 3_000;
      res = await post({ ...core, sysSources: reading([mine, { ...mine, id: "nSTRANGER", name: "unknown", self: false }]) });
      state = (await (await s.call("sys/state")).json()) as any;
      const strangers = state.incidents.filter((i: any) => i.ruleId === "tailnet.unfamiliar_device");
      assert.deepEqual(strangers.map((i: any) => i.subject), ["device:nSTRANGER"]);
      assert.equal(state.outcomes.find((o: any) => o.ruleId === "ports.new_listening_port").status, "clear");
      // A refused report is stored as refused and said so, never as an empty tailnet.
      s.clock.t += 3_000;
      res = await post({ ...core, sysSources: { ...reading([mine]), extra: true } });
      assert.match(((await res.json()) as any).sysSources.error, /unexpected fields/);
      // Refused credentials are counted, never stored.
      const bogus = "A".repeat(43);
      assert.equal((await post(core, bogus)).status, 401);
      assert.equal((await s.raw("workers/heartbeat", "POST", { authorization: "Bearer wk-0000000000000000.nope" }, {})).status, 401);
      const kinds = s.h.db.prepare("select kind, sum(count) as n from sys_signals group by kind order by kind").all().map((r) => [r.kind, r.n]);
      assert.deepEqual(kinds, [["collector_credential_refused", 1], ["worker_credential_refused", 1]]);
      assert.ok(!JSON.stringify(s.h.db.prepare("select * from sys_signals").all()).includes(bogus));
    } finally { s.done(); }
  });

  it("the Windows reading posted by a collector is evaluated by the rules", async () => {
    const s = await host();
    try {
      const issued = (await (await s.call("collectors", "POST", { name: "Desktop", platform: "windows", inventoryId: "desktop", intervalSec: 30 })).json()) as { token: string };
      const report = structuredClone(fixture.report);
      report.observedAt = new Date(Math.floor(s.clock.t / 1000) * 1000).toISOString().replace(/\.000Z$/, "Z");
      report.firewall.profiles[2].enabled = false;
      const res = await s.raw("telemetry", "POST", { authorization: `Bearer ${issued.token}`, "content-type": "application/json" }, { ...core, windowsSecurity: report });
      assert.deepEqual(((await res.json()) as any).windowsSecurity, { stored: true });
      const state = (await (await s.call("sys/state")).json()) as any;
      assert.ok(state.incidents.some((i: any) => i.ruleId === "firewall.active_profile_off"));
      assert.equal(state.outcomes.find((o: any) => o.ruleId === "sysmon.user_writable_program").status, "not_collected");
      assert.equal(state.coverage.find((c: any) => c.source === "defender").live, "receiving");
    } finally { s.done(); }
  });
});
