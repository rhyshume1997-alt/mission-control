// FIXTURES, NOT LIVE DATA: the reading is ../sys/fixtures/windows-security-reading.json (the collector's report built
// from the shape recorded on the desktop), re-dated to the test clock. No collector or PowerShell runs here.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import { normalizeTelemetry } from "./telemetry.ts";
import { KEEP_SECURITY_PER_COLLECTOR, ingestWindowsSecurity } from "./windows-security-store.ts";
import { tally } from "../sys/windows-security.ts";

const fixture = JSON.parse(readFileSync(new URL("../sys/fixtures/windows-security-reading.json", import.meta.url), "utf8")) as { report: any };
const T0 = Date.parse(fixture.report.observedAt) + 5_000;
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, "Z");
const reading = (at: number) => ({ ...structuredClone(fixture.report), observedAt: iso(at) });
const failed = (at: number, reason: string) => ({ ...reading(at), state: "unavailable", reason, defender: null, products: null, firewall: null, events: [], counts: tally([]), threats: null, sysmon: null });
const legacy = { hostname: "desktop", cpu: { percent: 4, tempC: null }, memory: { usedBytes: 1, totalBytes: 2 }, errors: [] };

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "mc-windows-security-"));
  const clock = { t: T0 };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-security-test-pw", previewSession: false, sessionMs: 3_600_000,
    now: () => clock.t, agentsLive: true,
  });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-security-test-pw" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie }, body);
  const enrol = async (platform: "ubuntu" | "windows") => {
    const issued = (await (await call("collectors", "POST", { name: platform, platform, inventoryId: platform, intervalSec: 30 })).json()) as { token: string; id: string };
    return { id: issued.id, post: (body: object) => raw("telemetry", "POST", { authorization: `Bearer ${issued.token}`, "content-type": "application/json" }, body) };
  };
  const office = async () => (await (await call("office/state")).json()) as { windowsSecurity: any; monitoring: any };
  return { host, clock, call, enrol, office, done: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

it("Sys shows the desktop's security reading only from a current, valid Windows collector report, apart from core telemetry", async () => {
  const s = await setup();
  try {
    assert.equal((await s.office()).windowsSecurity.status, "not_connected");
    const desktop = await s.enrol("windows");
    let res = await desktop.post({ ...legacy, windowsSecurity: reading(s.clock.t) });
    assert.equal(res.status, 200);
    assert.deepEqual(((await res.json()) as any).windowsSecurity, { stored: true });
    let view = (await s.office()).windowsSecurity;
    assert.equal(view.status, "current");
    assert.equal(view.reading.counts.needsAdmin, 6);
    assert.ok(view.notRead.some((n: string) => /administrator rights/.test(n)));
    assert.doesNotMatch(JSON.stringify(view), /\bsecure\b/i);

    // A reading whose summary disagrees with its rows is refused and recorded; the core telemetry beside it is kept.
    s.clock.t += 30_000;
    const bad = reading(s.clock.t);
    bad.counts.seen = 0;
    res = await desktop.post({ ...legacy, hostname: "desktop-2", windowsSecurity: bad });
    const body = (await res.json()) as any;
    assert.equal(body.stored, true, "core telemetry stored");
    assert.match(body.windowsSecurity.error, /seen count does not match/);
    const fleet = (await (await s.call("fleet")).json()) as { collectors: { payload: { hostname: string } }[] };
    assert.equal(fleet.collectors[0]?.payload.hostname, "desktop-2");
    view = (await s.office()).windowsSecurity;
    assert.equal(view.status, "unavailable");
    assert.match(view.reason, /Mission Control refused the reading/);
    assert.equal(view.reading, null);
    assert.equal(view.lastSuccessfulAt, T0, "the last successful reading is still dated");

    // PowerShell failed on the desktop: shown as unavailable with the collector's reason.
    s.clock.t += 30_000;
    await desktop.post({ ...legacy, windowsSecurity: failed(s.clock.t, "PowerShell did not finish within 12 seconds") });
    assert.match((await s.office()).windowsSecurity.reason, /PowerShell did not finish/);

    // Back, then the desktop goes quiet: no longer current after twice the interval plus a minute.
    s.clock.t += 30_000;
    await desktop.post({ ...legacy, windowsSecurity: reading(s.clock.t) });
    assert.equal((await s.office()).windowsSecurity.status, "current");
    s.clock.t += 11 * 60_000 + 1_000;
    view = (await s.office()).windowsSecurity;
    assert.equal(view.status, "unavailable");
    assert.match(view.reason, /no recent reading/);
  } finally {
    s.done();
  }
});

it("only a Windows collector's reading is accepted, and a revoked collector's readings are ignored", async () => {
  const s = await setup();
  try {
    const lenovo = await s.enrol("ubuntu");
    const res = await lenovo.post({ ...legacy, windowsSecurity: reading(s.clock.t) });
    assert.deepEqual(((await res.json()) as any).windowsSecurity, { stored: false, error: "not_accepted" });
    assert.equal((await s.office()).windowsSecurity.status, "not_connected");
    const desktop = await s.enrol("windows");
    await desktop.post({ ...legacy, windowsSecurity: reading(s.clock.t) });
    assert.equal((await s.office()).windowsSecurity.presence, "available");
    s.host.db.prepare("update collectors set revoked_at = ? where id = ?").run(s.clock.t, desktop.id);
    assert.equal((await s.office()).windowsSecurity.status, "not_connected");
  } finally {
    s.done();
  }
});

it("Sys is available from the desktop reading alone, and an unavailable Kuma is still said", async () => {
  const s = await setup();
  try {
    const desktop = await s.enrol("windows");
    await desktop.post({ ...legacy, windowsSecurity: reading(s.clock.t) });
    const state = (await (await s.call("office/state")).json()) as any;
    assert.equal(state.monitoring.status, "not_connected");
    assert.equal(state.windowsSecurity.status, "current");
  } finally {
    s.done();
  }
});

it("history is bounded per collector but the newest successful reading is always kept", async () => {
  const s = await setup();
  try {
    const desktop = await s.enrol("windows");
    assert.deepEqual(ingestWindowsSecurity(s.host.db, desktop.id, reading(T0), T0), { stored: true });
    for (let i = 1; i <= KEEP_SECURITY_PER_COLLECTOR + 5; i++) ingestWindowsSecurity(s.host.db, desktop.id, failed(T0 + i * 1000, "PowerShell could not be run"), T0 + i * 1000);
    const rows = s.host.db.prepare("select count(*) as n, sum(state = 'ok') as ok from windows_security_readings").get() as { n: number; ok: number };
    assert.equal(rows.n, KEEP_SECURITY_PER_COLLECTOR + 1);
    assert.equal(rows.ok, 1);
    s.clock.t = T0 + (KEEP_SECURITY_PER_COLLECTOR + 5) * 1000;
    assert.equal((await s.office()).windowsSecurity.lastSuccessfulAt, Date.parse(iso(T0)));
  } finally {
    s.done();
  }
});

it("a failed security write never loses the core telemetry, and an older server ignores the new field", async () => {
  const s = await setup();
  try {
    const desktop = await s.enrol("windows");
    s.host.db.exec("create trigger fail_security before insert on windows_security_readings begin select raise(abort, 'disk full'); end;");
    const res = await desktop.post({ ...legacy, hostname: "desktop-isolated", windowsSecurity: reading(s.clock.t) });
    const body = (await res.json()) as any;
    assert.equal(body.stored, true);
    assert.deepEqual(body.windowsSecurity, { stored: false, error: "storage" });
    const fleet = (await (await s.call("fleet")).json()) as { collectors: { payload: { hostname: string } }[] };
    assert.equal(fleet.collectors[0]?.payload.hostname, "desktop-isolated");
    assert.equal((await s.office()).windowsSecurity.status, "not_connected", "nothing half-written is shown");
    assert.deepEqual(normalizeTelemetry({ ...legacy, windowsSecurity: reading(s.clock.t) }), normalizeTelemetry(legacy));
  } finally {
    s.done();
  }
});

it("compatibility: an older Windows collector without the security reading is unaffected", async () => {
  const s = await setup();
  try {
    const desktop = await s.enrol("windows");
    const res = await desktop.post(legacy);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.stored, true);
    assert.equal("windowsSecurity" in body, false, "no security answer for a collector that sent none");
    const fleet = (await (await s.call("fleet")).json()) as { collectors: { payload: { hostname: string } }[] };
    assert.equal(fleet.collectors[0]?.payload.hostname, "desktop");
    assert.equal((await s.office()).windowsSecurity.status, "not_connected");
  } finally {
    s.done();
  }
});

it("an old reading sent again is not current, whatever time it arrives", async () => {
  const s = await setup();
  try {
    const desktop = await s.enrol("windows");
    await desktop.post({ ...legacy, windowsSecurity: reading(s.clock.t - 20 * 60_000) });
    const view = (await s.office()).windowsSecurity;
    assert.equal(view.status, "unavailable");
    assert.equal(view.reading, null);
  } finally {
    s.done();
  }
});

it("two Windows collectors' readings are never mixed: the view follows the newest one and names it", async () => {
  const s = await setup();
  try {
    const first = await s.enrol("windows");
    await first.post({ ...legacy, windowsSecurity: reading(s.clock.t) });
    s.clock.t += 30_000;
    const host = s.host.db.prepare("update collectors set name = ? where id = ?");
    host.run("Gaming PC", first.id);
    const issued = (await (await s.call("collectors", "POST", { name: "Laptop", platform: "windows", inventoryId: "laptop", intervalSec: 30 })).json()) as { token: string; id: string };
    await s.host.handle(new Request("http://localhost/api/v1/telemetry", { method: "POST", headers: { authorization: `Bearer ${issued.token}`, "content-type": "application/json" }, body: JSON.stringify({ ...legacy, windowsSecurity: failed(s.clock.t, "PowerShell could not be run, or its answer was too large") }) }));
    const view = (await s.office()).windowsSecurity;
    assert.equal(view.device, "Laptop");
    assert.equal(view.status, "unavailable");
    assert.equal(view.lastSuccessfulAt, null, "the gaming PC's good reading is not credited to the laptop");
  } finally {
    s.done();
  }
});
