// FIXTURES, NOT LIVE DATA: hand-written collector reports in the shape collectors/kuma.py sends. No Kuma was running.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import { KEEP_PER_COLLECTOR, ingestMonitoring } from "./monitoring-store.ts";
import { normalizeTelemetry } from "./telemetry.ts";

const T0 = Date.UTC(2026, 11, 7, 9);
const iso = (ms: number) => new Date(ms).toISOString();
const STATES = ["online", "offline", "pending", "maintenance", "stale", "unknown", "unmonitored"];

function kumaReport(at: number, monitors: { id: number; name: string; state: "online" | "offline" }[], patch: Record<string, unknown> = {}) {
  const rows = monitors.map((m) => ({ ...m, lastBeatAt: iso(at - 20_000), lastOnlineAt: m.state === "online" ? iso(at - 20_000) : null, uptime24: null }));
  return { schema: 1, source: "uptime-kuma", statusPage: "homelab", observedAt: iso(at), staleAfterSec: 600, state: "ok", reason: null, monitors: rows, truncated: false, counts: Object.fromEntries(STATES.map((s) => [s, rows.filter((r) => r.state === s).length])), ...patch };
}

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "mc-monitoring-"));
  const clock = { t: T0 };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-monitoring-test-pw", previewSession: false, sessionMs: 3_600_000,
    now: () => clock.t, agentsLive: true,
  });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
    host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-monitoring-test-pw" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie }, body);
  const enrol = async (platform: "ubuntu" | "windows") => {
    const issued = (await (await call("collectors", "POST", { name: platform, platform, inventoryId: platform, intervalSec: 30 })).json()) as { token: string; id: string };
    return { id: issued.id, post: (body: object) => raw("telemetry", "POST", { authorization: `Bearer ${issued.token}`, "content-type": "application/json" }, body) };
  };
  const office = async () => ((await (await call("office/state")).json()) as { monitoring: any }).monitoring;
  return { host, clock, call, enrol, office, done: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

it("Sys shows Kuma figures only from a current, valid Ubuntu collector report, apart from core telemetry", async () => {
  const s = await setup();
  try {
    assert.equal((await s.office()).presence, "not_connected", "nothing reported yet");
    const lenovo = await s.enrol("ubuntu");
    const legacy = { hostname: "lenovo", cpu: { percent: 4, tempC: null }, memory: { usedBytes: 1, totalBytes: 2 }, errors: [] };

    let res = await lenovo.post({ ...legacy, monitoring: kumaReport(s.clock.t, [{ id: 1, name: "Mission Control", state: "online" }, { id: 2, name: "Ollama", state: "offline" }]) });
    assert.equal(res.status, 200);
    assert.deepEqual(((await res.json()) as any).monitoring, { stored: true });
    let view = await s.office();
    assert.equal(view.status, "current");
    assert.equal(view.reason, "Watching 2 services: 1 online, 1 offline.");
    assert.equal(view.counts.offline, 1);
    assert.equal(view.lastSuccessfulAt, T0);

    // A report whose counts disagree is refused and recorded as such; the core telemetry in the same request is kept.
    s.clock.t += 30_000;
    const bad = kumaReport(s.clock.t, [{ id: 1, name: "Mission Control", state: "online" }]);
    res = await lenovo.post({ ...legacy, hostname: "lenovo-2", monitoring: { ...bad, counts: { ...bad.counts, online: 5 } } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.stored, true, "core telemetry stored");
    assert.match(body.monitoring.error, /online count does not match/);
    const fleet = (await (await s.call("fleet")).json()) as { collectors: { payload: { hostname: string } }[] };
    assert.equal(fleet.collectors[0]?.payload.hostname, "lenovo-2");
    view = await s.office();
    assert.equal(view.presence, "disconnected");
    assert.match(view.reason, /Monitoring unavailable: Mission Control refused the report/);
    assert.equal(view.counts, null);
    assert.equal(view.lastSuccessfulAt, T0, "the last successful reading is still dated");

    // Kuma itself down: reported by the collector, shown as unavailable.
    s.clock.t += 30_000;
    await lenovo.post({ ...legacy, monitoring: { ...kumaReport(s.clock.t, []), state: "unavailable", reason: "Kuma did not answer on 127.0.0.1:3001 (ConnectionRefusedError)" } });
    assert.match((await s.office()).reason, /Kuma did not answer/);

    // Back to normal, then the Lenovo goes silent: figures stop being current after three minutes.
    s.clock.t += 30_000;
    await lenovo.post({ ...legacy, monitoring: kumaReport(s.clock.t, [{ id: 1, name: "Mission Control", state: "online" }]) });
    assert.equal((await s.office()).reason, "All 1 service online.");
    s.clock.t += 3 * 60_000 + 1;
    view = await s.office();
    assert.equal(view.status, "unavailable");
    assert.match(view.reason, /no report from the Lenovo for over 3 minutes/);
  } finally {
    s.done();
  }
});

it("monitoring from a Windows collector is not accepted, and a revoked collector's reports are ignored", async () => {
  const s = await setup();
  try {
    const desktop = await s.enrol("windows");
    const res = await desktop.post({ cpu: { percent: 1 }, monitoring: kumaReport(s.clock.t, [{ id: 1, name: "A", state: "online" }]) });
    assert.deepEqual(((await res.json()) as any).monitoring, { stored: false, error: "not_accepted" });
    assert.equal((await s.office()).presence, "not_connected");

    const lenovo = await s.enrol("ubuntu");
    s.clock.t += 5_000;
    await lenovo.post({ cpu: { percent: 1 }, monitoring: kumaReport(s.clock.t, [{ id: 1, name: "A", state: "online" }]) });
    assert.equal((await s.office()).presence, "available");
    s.host.db.prepare("update collectors set revoked_at = ? where id = ?").run(s.clock.t, lenovo.id);
    assert.equal((await s.office()).presence, "not_connected");
  } finally {
    s.done();
  }
});

it("history is bounded per collector but the newest successful reading is always kept", async () => {
  const s = await setup();
  try {
    const lenovo = await s.enrol("ubuntu");
    const ok = kumaReport(T0, [{ id: 1, name: "A", state: "online" }]);
    assert.deepEqual(ingestMonitoring(s.host.db, lenovo.id, ok, T0), { stored: true });
    const down = { ...kumaReport(T0, []), state: "unavailable", reason: "Kuma did not answer" };
    for (let i = 1; i <= KEEP_PER_COLLECTOR + 5; i++) ingestMonitoring(s.host.db, lenovo.id, { ...down, observedAt: iso(T0 + i * 1000) }, T0 + i * 1000);
    const rows = s.host.db.prepare("select count(*) as n, sum(state = 'ok') as ok from monitoring_observations").get() as { n: number; ok: number };
    assert.equal(rows.n, KEEP_PER_COLLECTOR + 1);
    assert.equal(rows.ok, 1);
    s.clock.t = T0 + (KEEP_PER_COLLECTOR + 5) * 1000;
    assert.equal((await s.office()).lastSuccessfulAt, T0);
  } finally {
    s.done();
  }
});

// Release 2 acceptance checks (review, 7 December 2026): compatibility, failure isolation, freshness, collector restart.
it("compatibility: an older collector without monitoring is unaffected, and an older server ignores the new field", async () => {
  const s = await setup();
  try {
    const lenovo = await s.enrol("ubuntu");
    const legacy = { hostname: "lenovo", cpu: { percent: 4, tempC: null }, memory: { usedBytes: 1, totalBytes: 2 }, errors: [] };
    const res = await lenovo.post(legacy);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.stored, true);
    assert.equal("monitoring" in body, false, "no monitoring answer for a collector that sent none");
    assert.equal((await s.office()).presence, "not_connected");
    // The released server (ebf991b) stores telemetry through this same normalizeTelemetry, unchanged on this branch:
    // it keeps only the fields it knows, so a new collector's monitoring field changes nothing there.
    const withMonitoring = { ...legacy, monitoring: kumaReport(s.clock.t, [{ id: 1, name: "A", state: "online" }]) };
    assert.deepEqual(normalizeTelemetry(withMonitoring), normalizeTelemetry(legacy));
  } finally {
    s.done();
  }
});

it("failure isolation: a monitoring write that fails never loses the core telemetry in the same request", async () => {
  const s = await setup();
  try {
    const lenovo = await s.enrol("ubuntu");
    s.host.db.exec("create trigger fail_monitoring before insert on monitoring_observations begin select raise(abort, 'disk full'); end;");
    const res = await lenovo.post({ hostname: "lenovo-isolated", cpu: { percent: 4 }, monitoring: kumaReport(s.clock.t, [{ id: 1, name: "A", state: "online" }]) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.stored, true, "core telemetry stored");
    assert.deepEqual(body.monitoring, { stored: false, error: "storage" });
    const fleet = (await (await s.call("fleet")).json()) as { collectors: { payload: { hostname: string } }[] };
    assert.equal(fleet.collectors[0]?.payload.hostname, "lenovo-isolated");
    assert.equal((await s.office()).presence, "not_connected", "nothing half-written is shown");
  } finally {
    s.done();
  }
});

it("freshness: an old observation sent again is not current, whatever time it arrives", async () => {
  const s = await setup();
  try {
    const lenovo = await s.enrol("ubuntu");
    const old = kumaReport(s.clock.t - 10 * 60_000, [{ id: 1, name: "Mission Control", state: "online" }]);
    await lenovo.post({ cpu: { percent: 1 }, monitoring: old });
    const view = await s.office();
    assert.equal(view.status, "unavailable");
    assert.match(view.reason, /no report from the Lenovo for over 3 minutes/);
    assert.equal(view.counts, null, "no figures from an old observation");
  } finally {
    s.done();
  }
});

it("collector restart: stale stays stale, and a silent collector is never shown as healthy", async () => {
  const s = await setup();
  try {
    const lenovo = await s.enrol("ubuntu");
    const staleRow = { id: 1, name: "Jellyfin", state: "stale", lastBeatAt: iso(s.clock.t - 15 * 60_000), lastOnlineAt: iso(s.clock.t - 15 * 60_000), uptime24: null };
    const report = (at: number) => ({ ...kumaReport(at, []), monitors: [staleRow], counts: { ...kumaReport(at, []).counts, stale: 1 } });
    await lenovo.post({ cpu: { percent: 1 }, monitoring: report(s.clock.t) });
    assert.match((await s.office()).reason, /1 stale/);
    s.clock.t += 4 * 60_000; // the collector restarts and sends nothing for four minutes
    assert.equal((await s.office()).status, "unavailable");
    await lenovo.post({ cpu: { percent: 1 }, monitoring: report(s.clock.t) }); // first report after the restart
    const view = await s.office();
    assert.equal(view.status, "current");
    assert.equal(view.counts.stale, 1);
    assert.equal(view.counts.online, 0);
    assert.doesNotMatch(view.reason, /online\./);
  } finally {
    s.done();
  }
});
