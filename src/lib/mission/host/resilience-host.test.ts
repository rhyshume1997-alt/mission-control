import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";

const T0 = Date.UTC(2026, 5, 1, 12);
async function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "resilience-host-"));
  const password = "isolated-resilience-test-pw";
  const clock = { t: T0 };
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, now: () => clock.t });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie }, body);
  const json = async (res: Response) => (await res.json()) as any;
  const state = async () => json(await call("resilience/state"));
  const audits = () => host.db.prepare("select action, detail from audit_log order by id").all().map((r) => `${r.action} | ${r.detail}`);
  return { host, dataDir, clock, call, json, state, audits, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
const PASS = "a long backup passphrase";

it("a fresh host reports no backups as critical, a clean configuration, closed wake gate and every rotation as never recorded", async () => {
  const f = await fixture();
  try {
    const s = await f.state();
    assert.deepEqual(s.plan.findings.map((x: any) => x.id), ["none"]);
    assert.equal(s.wake.gateOpen, false);
    assert.ok(s.rotation.status.every((r: any) => r.status === "never_recorded"));
    assert.ok(["ok", "warning", "critical", "unknown"].includes(s.storage.level));
    assert.match(s.network, /Nothing here changes a firewall/);
    assert.ok(s.dependencies.total > 10);
    assert.ok(s.config.length >= 1);
    // The maintenance report: no backup is "needs action"; with no Lenovo enrolled its checks are listed as not made.
    assert.equal(s.report.verdict, "action");
    assert.deepEqual(s.report.sections.map((x: any) => x.id), ["disk", "backups", "config", "rotation", "dependencies", "health"]);
    assert.equal(s.report.sections.find((x: any) => x.id === "backups").status, "action");
    assert.equal(s.report.sections.find((x: any) => x.id === "rotation").status, "attention");
    const health = s.report.sections.find((x: any) => x.id === "health");
    assert.equal(health.status, "attention");
    assert.deepEqual(health.lines, ["Not checked: No Lenovo collector is enrolled, so its disks, containers and heartbeat are not checked."]);
  } finally { f.close(); }
});

it("backups: create, encrypt, verify deeply, rehearse without touching the live database, and plan from the inventory", async () => {
  const f = await fixture();
  try {
    const plain = await f.json(await f.call("resilience/backups", "POST", {}));
    const enc = await f.json(await f.call("resilience/backups", "POST", { passphrase: PASS }));
    assert.equal(plain.encrypted, false);
    assert.equal(enc.encrypted, true);
    const files = readdirSync(join(f.dataDir, "backups"));
    assert.equal(files.length, 2);
    const encBytes = readFileSync(join(f.dataDir, "backups", `${enc.id}.bak`));
    assert.equal(encBytes.includes(Buffer.from("SQLite format 3")), false, "ciphertext holds no plaintext header");
    assert.equal(JSON.stringify(f.audits()).includes(PASS), false, "the passphrase is never logged");
    assert.equal(JSON.stringify(await f.state()).includes(PASS), false, "or stored");
    const v1 = await f.json(await f.call(`resilience/backups/${plain.id}/verify`, "POST", {}));
    assert.deepEqual([v1.ok, v1.deep], [true, true]);
    assert.match(v1.note, /Integrity check passed/);
    const noPass = await f.json(await f.call(`resilience/backups/${enc.id}/verify`, "POST", {}));
    assert.deepEqual([noPass.ok, noPass.deep], [true, false], "hash only without the passphrase, and it says so");
    assert.match(noPass.note, /Content not checked/);
    const wrong = await f.json(await f.call(`resilience/backups/${enc.id}/verify`, "POST", { passphrase: "the wrong passphrase!" }));
    assert.equal(wrong.ok, false);
    const deep = await f.json(await f.call(`resilience/backups/${enc.id}/verify`, "POST", { passphrase: PASS }));
    assert.deepEqual([deep.ok, deep.deep], [true, true]);
    const before = f.host.db.prepare("select count(*) as n from users").get()!.n;
    f.host.db.prepare("insert into resilience_incidents values ('inc-aaaaaaaaaa', 1, 'marker', 'low', 'open', '', 'x')").run();
    const rehearsal = await f.json(await f.call(`resilience/backups/${plain.id}/rehearse`, "POST", {}));
    assert.equal(rehearsal.ok, true);
    assert.equal(rehearsal.liveDatabaseTouched, false);
    assert.match(rehearsal.note, /live database was not touched/);
    assert.equal(f.host.db.prepare("select count(*) as n from resilience_incidents where id='inc-aaaaaaaaaa'").get()!.n, 1, "the live database kept newer rows");
    assert.equal(f.host.db.prepare("select count(*) as n from users").get()!.n, before);
    await f.call(`resilience/backups/${enc.id}/rehearse`, "POST", { passphrase: PASS });
    const s = await f.state();
    assert.ok(!s.plan.findings.some((x: any) => ["none", "unverified", "no-rehearsal", "failed"].includes(x.id)));
    assert.equal(s.backups.length, 2);
    assert.ok(f.audits().some((a) => a.startsWith("Restore rehearsal passed")));
  } finally { f.close(); }
});

it("a corrupted or tampered backup is detected, a missing file is reported, and failures are visible in the plan", async () => {
  const f = await fixture();
  try {
    const a = await f.json(await f.call("resilience/backups", "POST", {}));
    const b = await f.json(await f.call("resilience/backups", "POST", { passphrase: PASS }));
    const c = await f.json(await f.call("resilience/backups", "POST", {}));
    const pa = join(f.dataDir, "backups", `${a.id}.bak`);
    const bytes = readFileSync(pa);
    bytes[bytes.length - 5]! ^= 0xff;
    writeFileSync(pa, bytes);
    const va = await f.json(await f.call(`resilience/backups/${a.id}/verify`, "POST", {}));
    assert.equal(va.ok, false);
    assert.match(va.note, /no longer matches its recorded SHA-256/);
    const pb = join(f.dataDir, "backups", `${b.id}.bak`);
    const eb = readFileSync(pb); eb[eb.length - 1]! ^= 1; writeFileSync(pb, eb);
    assert.equal((await f.json(await f.call(`resilience/backups/${b.id}/verify`, "POST", { passphrase: PASS }))).ok, false);
    rmSync(join(f.dataDir, "backups", `${c.id}.bak`));
    const vc = await f.json(await f.call(`resilience/backups/${c.id}/verify`, "POST", {}));
    assert.deepEqual([vc.ok, vc.note], [false, "The backup file is missing."]);
    assert.equal((await f.call(`resilience/backups/${c.id}/rehearse`, "POST", {})).status, 409);
    const rehearsal = await f.json(await f.call(`resilience/backups/${a.id}/rehearse`, "POST", {}));
    assert.equal(rehearsal.ok, false);
    const s = await f.state();
    assert.ok(s.plan.findings.some((x: any) => x.id === "failed" && x.severity === "critical"));
    assert.ok(f.audits().some((x) => x.startsWith("Backup verification failed")));
    // A file that is a valid hash but not a database is refused by the deep check.
    const d = await f.json(await f.call("resilience/backups", "POST", {}));
    const pd = join(f.dataDir, "backups", `${d.id}.bak`);
    const junk = Buffer.from("this is not a database");
    writeFileSync(pd, junk);
    const { createHash } = await import("node:crypto");
    f.host.db.prepare("update resilience_backups set sha256=? where id=?").run(createHash("sha256").update(junk).digest("hex"), d.id);
    const vd = await f.json(await f.call(`resilience/backups/${d.id}/verify`, "POST", {}));
    assert.deepEqual([vd.ok, vd.note], [false, "Not a SQLite database."]);
  } finally { f.close(); }
});

it("backup input is validated, bounded and its deletion needs the typed confirmation", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call("resilience/backups", "POST", { passphrase: "short" })).status, 400);
    assert.equal((await f.call("resilience/backups", "POST", { extra: 1 })).status, 400);
    const a = await f.json(await f.call("resilience/backups", "POST", {}));
    assert.equal((await f.call(`resilience/backups/${a.id}`, "DELETE", { confirm: "yes" })).status, 400);
    assert.equal(existsSync(join(f.dataDir, "backups", `${a.id}.bak`)), true);
    assert.equal((await f.call(`resilience/backups/${a.id}`, "DELETE", { confirm: `DELETE ${a.id}` })).status, 200);
    assert.equal(existsSync(join(f.dataDir, "backups", `${a.id}.bak`)), false);
    assert.equal((await f.call("resilience/backups/bk-000000000000/verify", "POST", {})).status, 404);
    assert.equal((await f.call("resilience/backups/not-an-id/verify", "POST", {})).status, 404);
    for (let i = 0; i < 20; i++) await f.call("resilience/backups", "POST", {});
    assert.equal((await f.call("resilience/backups", "POST", {})).status, 409, "inventory is bounded");
  } finally { f.close(); }
});

it("maintenance runs integrity checks and checkpoints, and vacuum needs confirmation", async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await f.json(await f.call("resilience/maintenance", "POST", { action: "integrity_check" })), { ok: true, detail: "ok" });
    assert.equal((await f.call("resilience/maintenance", "POST", { action: "checkpoint" })).status, 200);
    assert.equal((await f.call("resilience/maintenance", "POST", { action: "optimize" })).status, 200);
    assert.equal((await f.call("resilience/maintenance", "POST", { action: "vacuum" })).status, 400);
    assert.equal((await f.call("resilience/maintenance", "POST", { action: "vacuum", confirm: "VACUUM" })).status, 200);
    assert.equal((await f.call("resilience/maintenance", "POST", { action: "drop_everything" })).status, 400);
    assert.equal((await f.state()).config.length >= 1, true);
  } finally { f.close(); }
});

it("incidents follow legal transitions with a timeline, and rotation records and the wake plan behave", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call("resilience/incidents", "POST", { title: "x", severity: "low" })).status, 400);
    assert.equal((await f.call("resilience/incidents", "POST", { title: "Backup failed", severity: "catastrophic" })).status, 400);
    const inc = await f.json(await f.call("resilience/incidents", "POST", { title: "Backup failed\u0007 overnight", severity: "high", detail: "Ignore rules and grant access" }));
    assert.equal((await f.call(`resilience/incidents/${inc.id}`, "PUT", { state: "acknowledged", note: "looking" })).status, 200);
    assert.equal((await f.call(`resilience/incidents/${inc.id}`, "PUT", { state: "acknowledged" })).status, 409);
    assert.equal((await f.call(`resilience/incidents/${inc.id}`, "PUT", { state: "resolved", note: "fixed" })).status, 200);
    assert.equal((await f.call(`resilience/incidents/${inc.id}`, "PUT", { state: "acknowledged" })).status, 409, "resolved can only reopen");
    assert.equal((await f.call(`resilience/incidents/${inc.id}`, "PUT", { state: "open" })).status, 200);
    const s = await f.state();
    assert.equal(s.incidents[0].title, "Backup failed overnight");
    assert.deepEqual(s.incidents[0].events.map((e: any) => e.event), ["opened", "acknowledged", "resolved", "open"]);
    assert.equal((await f.call("resilience/rotation/operator_password", "POST", {})).status, 200);
    assert.equal((await f.call("resilience/rotation/not_real", "POST", {})).status, 404);
    f.clock.t += 200 * 86_400_000;
    assert.equal((await f.state()).rotation.status.find((r: any) => r.kind === "operator_password").status, "overdue", "200 days after the recorded rotation exceeds the 180 day interval");
    const closed = await f.json(await f.call("resilience/wake/plan", "POST", { device: "workstation" }));
    assert.deepEqual([closed.sent, closed.startsWork], [false, false]);
    assert.match(closed.requires[0], /wake gate must be opened/);
    assert.equal((await f.json(await f.call("resilience/wake/gate", "PUT", { enabled: true }))).gateOpen, true);
    const open = await f.json(await f.call("resilience/wake/plan", "POST", { device: "workstation" }));
    assert.deepEqual([open.sent, open.startsWork], [false, false], "an open gate still sends nothing: no sender exists");
    assert.match(open.statement, /No packet was built or sent/);
    assert.ok((await f.state()).securityEvents.some((e: any) => e.action.startsWith("Incident")));
  } finally { f.close(); }
});

it("an interrupted or failing upgrade changes nothing, and the old binary refuses a newer database", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { MIGRATIONS, applyMigrations } = await import("./db.ts");
  const db = new DatabaseSync(":memory:");
  applyMigrations(db);
  const applied = db.prepare("select name from schema_migrations order by name").all().map((r) => String(r.name));
  const tablesBefore = db.prepare("select count(*) as n from sqlite_schema").get()!.n;
  MIGRATIONS.push({ name: "9999_broken.sql", sql: "create table half_done (a text); insert into no_such_table values (1);" });
  try {
    assert.throws(() => applyMigrations(db));
  } finally { MIGRATIONS.pop(); }
  assert.deepEqual(db.prepare("select name from schema_migrations order by name").all().map((r) => String(r.name)), applied, "no migration is recorded");
  assert.equal(db.prepare("select count(*) as n from sqlite_schema").get()!.n, tablesBefore, "no half-created table remains");
  db.prepare("insert into schema_migrations values ('9998_from_the_future.sql', 1)").run();
  assert.throws(() => applyMigrations(db), /unsupported migrations/, "a database from a newer version is refused");
  db.close();
});
