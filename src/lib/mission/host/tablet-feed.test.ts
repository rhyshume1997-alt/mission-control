import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createMissionHost } from "./router.ts";

/**
 * Route auth for the restricted tablet feed (GET /api/v1/tablet/feed): a signed-in viewer can read it and cannot act;
 * anyone else is refused. Also checks what the feed holds, end to end through a real host on a disposable data folder.
 */
const OPERATOR = { email: "operator@localhost", password: "tablet-feed-test-operator-pw" };
const VIEWER = { email: "tablet@localhost", password: "tablet-feed-test-viewer-pw" };
const PLAIN = { email: "plain.viewer@localhost", password: "tablet-feed-plain-viewer-pw" };

async function setup(patch: Record<string, unknown> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "tablet-feed-"));
  const clock = { now: Date.parse("2026-12-10T12:00:00.000Z") };
  const host = createMissionHost({ dataDir, operatorEmail: OPERATOR.email, operatorPassword: OPERATOR.password, previewSession: false, sessionMs: 3_600_000 * 24, now: () => clock.now, tabletViewers: new Set([VIEWER.email]), ...patch });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: unknown) =>
    host.handle(new Request(`http://localhost${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const login = async (who: typeof OPERATOR) => (await raw("/api/v1/auth/login", "POST", { "x-mc-request": "1" }, who)).headers.get("set-cookie")!.split(";")[0]!;
  const opCookie = await login(OPERATOR);
  const made = await raw("/api/v1/admin/viewers", "POST", { "x-mc-request": "1", cookie: opCookie }, VIEWER);
  assert.equal(made.status, 200);
  const viewerCookie = await login(VIEWER);
  assert.equal((await raw("/api/v1/admin/viewers", "POST", { "x-mc-request": "1", cookie: opCookie }, PLAIN)).status, 200);
  const plainCookie = await login(PLAIN);
  const as = (cookie: string) => (path: string, method = "GET", body?: unknown) => raw(path, method, { "x-mc-request": "1", "sec-fetch-site": "same-origin", cookie }, body);
  return { host, raw, clock, dir: dataDir, operator: as(opCookie), viewer: as(viewerCookie), plain: as(plainCookie), opCookie, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

async function addCollector(f: Awaited<ReturnType<typeof setup>>, name: string, platform: string, inventoryId: string) {
  const r = await f.operator("/api/v1/collectors", "POST", { name, platform, inventoryId, intervalSec: 30 });
  assert.equal(r.status, 200);
  const { token } = (await r.json()) as { token: string };
  return async (body: unknown) => { f.clock.now += 5_000; return f.raw("/api/v1/telemetry", "POST", { authorization: `Bearer ${token}` }, body); };
}

describe("the tablet feed: who may read it", () => {
  it("refuses an anonymous caller, a forged cookie and non-session credentials", async () => {
    const f = await setup();
    try {
      for (const headers of [{} as Record<string, string>, { cookie: "mc_session=forged" }, { authorization: "Bearer " + "A".repeat(43) }, { authorization: "Bearer vd-0123456789abcdef." + "B".repeat(43) }]) {
        const r = await f.raw("/api/v1/tablet/feed", "GET", headers);
        assert.equal(r.status, 401, JSON.stringify(headers));
        assert.deepEqual(await r.json(), { error: "unauthorised" });
      }
    } finally { f.close(); }
  });

  it("lets the operator and an authorised tablet viewer read it, with identical bodies, uncached", async () => {
    const f = await setup();
    try {
      const v = await f.viewer("/api/v1/tablet/feed");
      assert.equal(v.status, 200);
      assert.equal(v.headers.get("cache-control"), "no-store");
      const vb = (await v.json()) as { schema: number; workstation: { status: string } };
      assert.equal(vb.schema, 1);
      assert.equal(vb.workstation.status, "not_connected");
      const o = await f.operator("/api/v1/tablet/feed");
      assert.equal(o.status, 200);
      assert.deepEqual(await o.json(), vb);
    } finally { f.close(); }
  });

  it("refuses an ordinary viewer the owner has not authorised, and says nothing about the feed", async () => {
    const f = await setup();
    try {
      for (const method of ["GET", "POST", "DELETE"]) {
        const r = await f.plain("/api/v1/tablet/feed", method, method === "GET" ? undefined : {});
        assert.equal(r.status, 403, method);
        assert.deepEqual(await r.json(), { error: "forbidden" });
      }
    } finally { f.close(); }
    const none = await setup({ tabletViewers: undefined });
    try {
      assert.equal((await none.viewer("/api/v1/tablet/feed")).status, 403);
      assert.equal((await none.operator("/api/v1/tablet/feed")).status, 200);
    } finally { none.close(); }
  });

  it("a collector token is refused", async () => {
    const f = await setup();
    try {
      const r = await f.operator("/api/v1/collectors", "POST", { name: "W", platform: "windows", inventoryId: "workstation", intervalSec: 30 });
      const { token } = (await r.json()) as { token: string };
      assert.equal((await f.raw("/api/v1/tablet/feed", "GET", { authorization: `Bearer ${token}` })).status, 401);
    } finally { f.close(); }
  });

  it("a worker token is refused", async () => {
    const f = await setup({ agentsLive: true, agentsWorkerLive: true });
    try {
      const en = await f.operator("/api/v1/workers/enrolment", "POST", {});
      assert.equal(en.status, 201);
      const { token } = (await en.json()) as { token: string };
      const enrolled = await f.raw("/api/v1/workers/enrol", "POST", { "content-type": "application/json" }, { token, name: "Desktop" });
      assert.equal(enrolled.status, 201);
      const { workerId, secret } = (await enrolled.json()) as { workerId: string; secret: string };
      const auth = { authorization: `Bearer ${workerId}.${secret}` };
      // The credential is real: the worker routes accept it.
      const GiB = 1024 ** 3;
      const heartbeat = { resources: { ramFreeBytes: 20 * GiB, ramTotalBytes: 32 * GiB, vramFreeBytes: 14 * GiB, vramTotalBytes: 16 * GiB, gpuUtil: 1, mode: "Dev", at: f.clock.now }, executors: [], running: [] };
      const hb = await f.raw("/api/v1/workers/heartbeat", "POST", { ...auth, "content-type": "application/json" }, heartbeat);
      assert.equal(hb.status, 200, "a valid heartbeat is accepted, so the credential is real");
      assert.equal((await f.raw("/api/v1/tablet/feed", "GET", auth)).status, 401);
      assert.equal((await f.raw("/api/v1/tablet/feed", "GET", { authorization: `Bearer ${secret}` })).status, 401);
    } finally { f.close(); }
  });

  it("a companion credential is refused", async () => {
    const f = await setup({ agentsLive: true, agentsWorkerLive: true });
    try {
      const made = await f.operator("/api/v1/companion-credentials", "POST", { name: "Desk PC", expiresInDays: 30 });
      assert.equal(made.status, 201);
      const { token } = (await made.json()) as { token: string };
      const auth = { authorization: `Bearer ${token}`, "x-mc-request": "1" };
      assert.equal((await f.raw("/api/v1/companion/session", "GET", auth)).status, 200, "the credential is real");
      assert.equal((await f.raw("/api/v1/tablet/feed", "GET", auth)).status, 401);
    } finally { f.close(); }
  });

  it("MC_TABLET_VIEWERS names the authorised accounts and nothing else", async () => {
    const { loadConfig } = await import("./config.ts");
    const c = loadConfig({ MC_TABLET_VIEWERS: " Tablet@Localhost, not-an-email, a b@c, second@example.com " } as never);
    assert.deepEqual([...c.tabletViewers!], ["tablet@localhost", "second@example.com"]);
    assert.equal(loadConfig({} as never).tabletViewers!.size, 0);
  });

  it("is read-only: every other method is refused and nothing in the database changes", async () => {
    const f = await setup();
    try {
      const count = () => (f.host.db.prepare("select (select count(*) from audit_log) a, (select count(*) from telemetry) t, (select count(*) from users) u").get() as { a: number; t: number; u: number });
      const before = count();
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        for (const call of [f.viewer, f.operator]) {
          const r = await call("/api/v1/tablet/feed", method, { anything: 1 });
          assert.equal(r.status, 405, method);
          assert.equal(r.headers.get("allow"), "GET");
        }
      }
      await f.viewer("/api/v1/tablet/feed");
      assert.deepEqual(count(), before);
    } finally { f.close(); }
  });

  it("a viewer still cannot act anywhere else: the feed grants no extra reach", async () => {
    const f = await setup();
    try {
      assert.equal((await f.viewer("/api/v1/collectors", "POST", { name: "x", platform: "windows", intervalSec: 30 })).status, 403);
      assert.equal((await f.viewer("/api/v1/admin/viewers", "POST", { email: "z@localhost", password: "a-long-enough-password" })).status, 403);
      assert.equal((await f.viewer("/api/v1/office/state")).status, 404);
      assert.equal((await f.viewer("/api/v1/integrations/overview")).status, 404);
      assert.equal((await f.viewer("/api/v1/viewer-devices")).status, 404);
      assert.equal((await f.viewer("/api/v1/companion-credentials")).status, 404);
      assert.equal((await f.viewer("/api/v1/hardware")).status, 404);
    } finally { f.close(); }
  });

  it("the companion's viewer-device token is not accepted here and its own scope is unchanged (viewer-device token)", async () => {
    const f = await setup();
    try {
      const made = await f.operator("/api/v1/viewer-devices", "POST", { name: "Desktop companion" });
      assert.equal(made.status, 201);
      const { token } = (await made.json()) as { token: string };
      assert.equal((await f.raw("/api/v1/tablet/feed", "GET", { authorization: `Bearer ${token}` })).status, 401);
      assert.equal((await f.raw("/api/v1/office/companion", "GET", { authorization: `Bearer ${token}` })).status, 200);
    } finally { f.close(); }
  });
});

describe("the tablet feed: what it holds", () => {
  const telemetry = (over: Record<string, unknown> = {}) => ({
    hostname: "desktop-secret-hostname", collectedAt: "2026-12-10T12:00:00Z", cpu: { percent: 22, tempC: null }, memory: { usedBytes: 8e9, totalBytes: 32e9 },
    storage: [{ mount: "C:", usedBytes: 40, totalBytes: 100 }], network: { rxBytesPerSec: 2000, txBytesPerSec: 500 },
    gpu: { name: "RTX", utilPercent: 9, tempC: 41, powerW: 38, vramUsedBytes: 4e9, vramTotalBytes: 16e9, source: "nvidia-smi" }, errors: [],
    readings: [
      { source: "nvidia_smi", at: Date.parse("2026-12-10T12:00:00Z"), state: "live", values: { "gpu.clock": 1100, "gpu.hotspot": null }, missing: { "gpu.hotspot": "unsupported" } },
      { source: "hwinfo", at: Date.parse("2026-12-10T12:00:00Z"), state: "unavailable", reason: "HWiNFO shared memory not enabled", values: {}, missing: { "cpu.temp": "unavailable", "pump.rpm": "unavailable", "coolant.temp": "unavailable" } },
    ], ...over,
  });

  it("carries a posted workstation's readings with source, unit and time, and HWiNFO's absence", async () => {
    const f = await setup();
    try {
      const post = await addCollector(f, "Workstation", "windows", "workstation");
      f.clock.now = Date.parse("2026-12-10T12:00:10Z");
      assert.equal((await post(telemetry({ collectedAt: new Date(f.clock.now - 3000).toISOString() }))).status, 200);
      const feed = (await (await f.viewer("/api/v1/tablet/feed")).json()) as any;
      const w = feed.workstation;
      assert.equal(w.status, "current");
      const by = (k: string) => w.readings.find((r: any) => r.key === k);
      assert.equal(by("gpu.util").value, 9);
      assert.equal(by("gpu.util").source, "nvidia_smi");
      assert.equal(by("gpu.clock").value, 1100);
      assert.equal(by("gpu.hotspot").availability, "unsupported");
      for (const k of ["cpu.temp", "pump.rpm", "coolant.temp"]) { assert.equal(by(k).availability, "unavailable"); assert.equal(by(k).value, null); assert.equal(by(k).reason, "HWiNFO readings unavailable."); assert.equal(by(k).reasonCode, "hwinfo_unavailable"); }
      assert.ok(feed.briefing.some((b: any) => /HWiNFO readings unavailable/.test(b.text)));
    } finally { f.close(); }
  });

  it("when the collector falls silent the readings go stale and carry no current value", async () => {
    const f = await setup();
    try {
      const post = await addCollector(f, "Workstation", "windows", "workstation");
      f.clock.now = Date.parse("2026-12-10T12:00:10Z");
      await post(telemetry({ collectedAt: new Date(f.clock.now - 3000).toISOString() }));
      f.clock.now += 30 * 60_000;
      const w = ((await (await f.viewer("/api/v1/tablet/feed")).json()) as any).workstation;
      assert.notEqual(w.status, "current");
      for (const r of w.readings.filter((x: any) => x.availability === "stale")) assert.equal(r.value, null);
      assert.ok(w.readings.some((r: any) => r.availability === "stale"));
      assert.ok(w.readings.every((r: any) => r.availability !== "live"));
    } finally { f.close(); }
  });

  it("holds no secrets, titles or identifiers: no hostname, token, email, password or container name", async () => {
    const f = await setup();
    try {
      const post = await addCollector(f, "Lenovo", "ubuntu", "lenovo");
      f.clock.now = Date.parse("2026-12-10T12:00:10Z");
      await post(telemetry({ docker: [{ name: "nextcloud-secret-name", status: "Up 1 hour", health: "healthy" }], collectedAt: new Date(f.clock.now - 3000).toISOString() }));
      const text = await (await f.viewer("/api/v1/tablet/feed")).text();
      for (const forbidden of ["desktop-secret-hostname", "nextcloud-secret-name", OPERATOR.email, OPERATOR.password, VIEWER.email, VIEWER.password, "token", "password", "secret", "authorization"]) {
        assert.equal(text.toLowerCase().includes(forbidden.toLowerCase()), false, forbidden);
      }
      assert.ok(text.length < 60_000, `feed is ${text.length} bytes`);
      const lenovo = (JSON.parse(text) as any).lenovo;
      assert.equal(lenovo.readings.find((r: any) => r.key === "docker.running").value, 1);
    } finally { f.close(); }
  });

  it("applies the owner's thresholds file, and reports a broken one without failing", async () => {
    const f = await setup();
    try {
      const post = await addCollector(f, "Workstation", "windows", "workstation");
      f.clock.now = Date.parse("2026-12-10T12:00:10Z");
      await post(telemetry({ collectedAt: new Date(f.clock.now - 3000).toISOString(), gpu: { name: "RTX", utilPercent: 9, tempC: 90, powerW: 38, vramUsedBytes: 4e9, vramTotalBytes: 16e9, source: "nvidia-smi" } }));
      let w = ((await (await f.viewer("/api/v1/tablet/feed")).json()) as any).workstation;
      assert.equal(w.readings.find((r: any) => r.key === "gpu.temp").level, "no_threshold");
      const thresholds = join(f.dir, "telemetry-thresholds.json");
      const sameTimestamp = new Date("2026-12-10T12:00:00Z");
      writeFileSync(thresholds, JSON.stringify({ "gpu.temp": { warnAbove: 80, criticalAbove: 88, reliability: "high" } }));
      utimesSync(thresholds, sameTimestamp, sameTimestamp);
      f.clock.now += 5_000;
      w = ((await (await f.viewer("/api/v1/tablet/feed")).json()) as any).workstation;
      assert.equal(w.readings.find((r: any) => r.key === "gpu.temp").level, "critical");
      writeFileSync(thresholds, "{ not json");
      utimesSync(thresholds, sameTimestamp, sameTimestamp);
      f.clock.now += 5_000;
      const bad = (await (await f.viewer("/api/v1/tablet/feed")).json()) as any;
      assert.equal(bad.thresholdProblems, 1);
      assert.doesNotMatch(JSON.stringify(bad), /not valid JSON/);
      assert.equal(bad.workstation.readings.find((r: any) => r.key === "gpu.temp").level, "no_threshold");
    } finally { f.close(); }
  });

  it("a collector cannot smuggle an unknown sensor, a made-up source or a relabelled temperature", async () => {
    const f = await setup();
    try {
      const post = await addCollector(f, "Workstation", "windows", "workstation");
      f.clock.now = Date.parse("2026-12-10T12:00:10Z");
      await post(telemetry({ collectedAt: new Date(f.clock.now - 3000).toISOString(), readings: [{ source: "evil", at: f.clock.now, state: "live", values: { "cpu.temp": 10 } }, { source: "hwinfo", at: f.clock.now, state: "live", values: { "evil.sensor": 1, "coolant.temp": 30 }, labels: { "coolant.temp": "CPU temperature" } }] }));
      const w = ((await (await f.viewer("/api/v1/tablet/feed")).json()) as any).workstation;
      assert.equal(w.readings.find((r: any) => r.key === "cpu.temp").value, null);
      assert.equal(w.readings.find((r: any) => r.key === "coolant.temp").label, "Coolant temperature");
      assert.equal(w.readings.some((r: any) => r.key === "evil.sensor"), false);
    } finally { f.close(); }
  });
});

describe("the tablet feed: Sys's findings", () => {
  it("shows an open finding by its fixed title only, and drops it once the owner acknowledges it", async () => {
    const f = await setup();
    try {
      for (let i = 0; i < 5; i++) await f.raw("/api/v1/auth/login", "POST", { "x-mc-request": "1" }, { email: "intruder@example.invalid", password: "wrong-password-here" });
      assert.equal((await f.operator("/api/v1/sys/refresh", "POST", {})).status, 200);
      const read = async () => { f.clock.now += 5_000; return (await (await f.viewer("/api/v1/tablet/feed")).json()) as { briefing: { id: string; severity: string; text: string }[] }; };
      const seen = await read();
      const item = seen.briefing.find((b) => b.id === "sys:auth.repeated_failed_logins");
      assert.deepEqual([item?.severity, item?.text], ["attention", "Repeated failed sign-ins to Mission Control. Open Security to see it."]);
      assert.ok(!JSON.stringify(seen).includes("intruder"));
      const state = (await (await f.operator("/api/v1/sys/incidents?state=open")).json()) as { incidents: { id: string; ruleId: string }[] };
      const id = state.incidents.find((x) => x.ruleId === "auth.repeated_failed_logins")!.id;
      assert.equal((await f.operator(`/api/v1/sys/incidents/${id}`, "PUT", { state: "acknowledged" })).status, 200);
      assert.ok(!(await read()).briefing.some((b) => b.id.startsWith("sys:auth")));
    } finally { f.close(); }
  });
});
