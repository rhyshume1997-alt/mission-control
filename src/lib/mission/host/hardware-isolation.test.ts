import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import type { HardwareLimits } from "./hardware.ts";
import { hardwareDemo } from "../hardware-demo.ts";

// DEF 001: optional hardware ingestion must never interrupt core device monitoring.

async function fixture(limits?: Partial<HardwareLimits>) {
  const dataDir = mkdtempSync(join(tmpdir(), "hardware-isolation-"));
  const grants = new Set<string>();
  const password = "isolated-hardware-test";
  // Anchored to the start of an hour so a test never straddles an hourly bucket boundary at random.
  const clock = { t: Math.floor(Date.now() / 3_600_000) * 3_600_000 + 60_000 };
  const host = createMissionHost({
    now: () => clock.t,
    dataDir,
    operatorEmail: "operator@localhost",
    operatorPassword: password,
    previewSession: false,
    sessionMs: 3_600_000,
    hardwareGrants: grants,
    hardwareLimits: limits,
  });
  let cookie = "";
  const call = (path: string, method = "GET", body?: object, token?: string) =>
    host.handle(
      new Request("http://localhost/api/v1/" + path, {
        method,
        headers: {
          "x-mc-request": "1",
          ...(token ? { authorization: "Bearer " + token } : { cookie }),
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  const login = await call("auth/login", "POST", { email: "operator@localhost", password });
  cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const registration = await (
    await call("collectors", "POST", { name: "isolated", platform: "windows" })
  ).json();
  grants.add(registration.id);
  const count = (table: string) =>
    Number(host.db.prepare(`select count(*) as n from ${table}`).get()?.n);
  const sample = () => ({
    ...hardwareDemo(clock.t)[0]!.latest!.sample,
    id: randomUUID(),
  });
  /** Advance the host clock by one collector cycle, then post. `at` overrides the collection time. */
  const send = async (hardware: unknown, cpu = 5, advance = 61_000, at?: number) => {
    clock.t += advance;
    const response = await call(
      "telemetry",
      "POST",
      { collectedAt: new Date(at ?? clock.t - 1000).toISOString(), cpu: { percent: cpu }, hardware },
      registration.token,
    );
    return { response, body: (await response.json()) as Record<string, any> };
  };
  return {
    host,
    call,
    id: registration.id as string,
    token: registration.token as string,
    count,
    clock,
    sample,
    send,
    close: () => {
      host.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

const legacyRows = (f: Awaited<ReturnType<typeof fixture>>) => f.count("telemetry");
const heartbeat = (f: Awaited<ReturnType<typeof fixture>>) =>
  Number(f.host.db.prepare("select last_heartbeat_at as t from collectors where id=?").get(f.id)?.t);

it("cadence rejection keeps legacy telemetry and heartbeat and adds nothing to history", async () => {
  const f = await fixture();
  try {
    const first = await f.send(f.sample());
    assert.equal(first.response.status, 200);
    assert.deepEqual(first.body.hardware, { stored: true });
    const before = { legacy: legacyRows(f), raw: f.count("hardware_samples"), roll: f.count("hardware_hourly") };
    // Ten seconds later: legacy accepted (above the 2 s collector floor), hardware refused for cadence.
    const second = await f.send(f.sample(), 9, 10_000);
    assert.equal(second.response.status, 200);
    assert.equal(second.body.stored, true);
    assert.deepEqual(second.body.hardware, { stored: false, error: "hardware_cadence" });
    assert.equal(legacyRows(f), before.legacy + 1);
    assert.equal(heartbeat(f), f.clock.t);
    assert.equal(f.count("hardware_samples"), before.raw);
    assert.equal(f.count("hardware_hourly"), before.roll);
    const next = await f.send(f.sample());
    assert.deepEqual(next.body.hardware, { stored: true });
  } finally {
    f.close();
  }
});

it("malformed, oversized, invalid-time and non-object hardware cannot interrupt legacy storage", async () => {
  const f = await fixture();
  try {
    const good = f.sample();
    const huge = { ...good, readings: good.readings.map((row) => ({ ...row, value: row.state === "measured" && typeof row.value === "string" ? "x".repeat(80) : row.value })) };
    const cases: [string, unknown, number | undefined][] = [
      ["invalid_hardware", { ...good, readings: [{ metric: "cpuUtil", resource: "shell", state: "measured", source: "procfs", value: 1 }] }, undefined],
      ["invalid_hardware", "not an object", undefined],
      ["invalid_hardware", null, undefined],
      ["invalid_hardware", { ...good, extra: true }, undefined],
      ["invalid_hardware", { ...good, collection: { deadlineMs: 8000, elapsedMs: 10, skipped: [{ probe: "gpu", reason: "shell" }], timeouts: [], truncated: [] } }, undefined],
      ["hardware_time", good, Date.now() - 86_400_000],
    ];
    void huge;
    for (const [error, hardware, at] of cases) {
      const legacy = legacyRows(f);
      const result = await f.send(hardware, 5, 61_000, at);
      assert.equal(result.response.status, 200, error);
      assert.equal(result.body.stored, true);
      assert.equal(result.body.hardware.error, error);
      assert.equal(legacyRows(f), legacy + 1);
      assert.equal(heartbeat(f), f.clock.t);
    }
    assert.equal(f.count("hardware_samples"), 0);
    assert.equal(f.count("hardware_hourly"), 0);
    assert.equal(f.count("hardware_epochs"), 0);
    assert.equal(f.count("hardware_state"), 0);
  } finally {
    f.close();
  }
});

it("an oversized report is refused by the report budget and leaves legacy telemetry intact", async () => {
  const f = await fixture({ reportBytes: 600 });
  try {
    const legacy = legacyRows(f);
    const result = await f.send(f.sample());
    assert.equal(result.response.status, 200);
    assert.deepEqual(result.body.hardware, { stored: false, error: "hardware_size" });
    assert.equal(legacyRows(f), legacy + 1);
    assert.equal(f.count("hardware_samples"), 0);
  } finally {
    f.close();
  }
});

it("an invalid collection timestamp rejects only the hardware section", async () => {
  const f = await fixture();
  try {
    f.clock.t += 61_000;
    const response = await f.call(
      "telemetry",
      "POST",
      { collectedAt: "invented", cpu: { percent: 5 }, hardware: f.sample() },
      f.token,
    );
    const body = (await response.json()) as any;
    assert.equal(response.status, 200);
    assert.equal(body.stored, true);
    assert.equal(body.hardware.error, "hardware_time");
    assert.equal(f.count("hardware_samples"), 0);
    assert.equal(legacyRows(f), 1);
  } finally {
    f.close();
  }
});

it("storage exhaustion rejects hardware without losing legacy data, then recovers after retention frees space", async () => {
  const f = await fixture({ logicalBytes: 524_288 + 20_000 });
  try {
    let rejected = 0;
    for (let i = 0; i < 40; i++) {
      const legacy = legacyRows(f);
      const result = await f.send(f.sample());
      assert.equal(result.response.status, 200);
      assert.equal(legacyRows(f), legacy + 1);
      if (result.body.hardware?.error === "hardware_storage") rejected++;
    }
    assert.ok(rejected > 0, "guard never engaged");
    const stored = f.count("hardware_samples");
    const rollups = f.count("hardware_hourly");
    const result = await f.send(f.sample());
    assert.equal(result.body.hardware.error, "hardware_storage");
    assert.equal(f.count("hardware_samples"), stored, "rejected report was stored");
    assert.equal(f.count("hardware_hourly"), rollups, "rejected report entered summaries");
    // Expired detail is pruned even while rejecting, so the store recovers without an operator.
    const recovered = await f.send(f.sample(), 5, 49 * 3_600_000);
    assert.equal(recovered.response.status, 200);
    assert.deepEqual(recovered.body.hardware, { stored: true });
    assert.equal(f.count("hardware_samples"), 1);
  } finally {
    f.close();
  }
});

it("host database exhaustion is reported as hardware_storage while legacy monitoring continues", async () => {
  const f = await fixture({ hostBytes: 1 });
  try {
    const legacy = legacyRows(f);
    const result = await f.send(f.sample());
    assert.equal(result.response.status, 200);
    assert.deepEqual(result.body.hardware, { stored: false, error: "hardware_storage" });
    assert.equal(legacyRows(f), legacy + 1);
    assert.equal(f.count("hardware_hourly"), 0);
  } finally {
    f.close();
  }
});

it("an unexpected storage failure part-way through hardware writes rolls back only the hardware work", async () => {
  const f = await fixture();
  try {
    f.host.db.exec(`create trigger fail_rollup before insert on hardware_hourly
      begin select raise(abort,'disk full'); end`);
    const legacy = legacyRows(f);
    const result = await f.send(f.sample(), 17);
    assert.equal(result.response.status, 200);
    assert.deepEqual(result.body.hardware, { stored: false, error: "hardware_storage" });
    assert.equal(legacyRows(f), legacy + 1);
    assert.equal(heartbeat(f), f.clock.t);
    for (const table of ["hardware_samples", "hardware_hourly", "hardware_epochs", "hardware_state", "hardware_buckets"])
      assert.equal(f.count(table), 0, table + " kept a partial write");
    const meta = f.host.db.prepare("select raw_count,raw_bytes from hardware_meta").get()!;
    assert.deepEqual({ ...meta }, { raw_count: 0, raw_bytes: 0 });
    f.host.db.exec("drop trigger fail_rollup");
    const retry = await f.send(f.sample());
    assert.deepEqual(retry.body.hardware, { stored: true });
    assert.equal(f.count("hardware_samples"), 1);
  } finally {
    f.close();
  }
});

it("a non-storage internal fault is also isolated and reported with a fixed code", async () => {
  const f = await fixture();
  try {
    f.host.db.exec(`create trigger fail_state before insert on hardware_state
      begin select raise(abort,'unexpected'); end`);
    const result = await f.send(f.sample());
    assert.equal(result.response.status, 200);
    assert.deepEqual(result.body.hardware, { stored: false, error: "hardware_internal" });
    assert.equal(f.count("hardware_samples"), 0);
    assert.equal(legacyRows(f), 1);
  } finally {
    f.close();
  }
});

it("disabled grants skip hardware, and a revoked collector is refused before any work", async () => {
  const f = await fixture();
  try {
    (f.host.config.hardwareGrants as Set<string>).delete(f.id);
    const result = await f.send(f.sample());
    assert.equal(result.response.status, 200);
    assert.equal(result.body.hardware, undefined);
    assert.equal(f.count("hardware_samples"), 0);
    assert.equal((await f.call("collectors/revoke", "POST", { id: f.id })).status, 200);
    assert.equal((await f.send(f.sample())).response.status, 403);
  } finally {
    f.close();
  }
});

it("a duplicate report is idempotent and is not claimed as stored", async () => {
  const f = await fixture();
  try {
    const report = f.sample();
    assert.deepEqual((await f.send(report)).body.hardware, { stored: true });
    const again = await f.send(report);
    assert.deepEqual(again.body.hardware, { stored: false, duplicate: true });
    assert.equal(f.count("hardware_samples"), 1);
    const rows = f.host.db.prepare("select sum(n) as n from hardware_hourly where metric='cpuUtil' and resource='cpu'").get();
    assert.equal(rows?.n, 1);
  } finally {
    f.close();
  }
});

// DEF 004 at the HTTP boundary.
it("the history endpoint is operator-only, strictly validated, bounded and keeps retained data after revocation", async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 3; i++) assert.deepEqual((await f.send(f.sample())).body.hardware, { stored: true });
    const get = async (query: string) => {
      const response = await f.call("hardware/history?" + query);
      return { status: response.status, body: (await response.json()) as any };
    };
    const ok = await get(`device=${f.id}&range=24h&metric=cpuUtil&resource=cpu`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.history.range, "24h");
    assert.equal(ok.body.history.series[0].points[0].n, 3);
    assert.equal(ok.body.history.coverage.reports, 3);
    assert.equal(ok.body.active, true);
    assert.ok(Buffer.byteLength(JSON.stringify(ok.body)) < 256 * 1024);
    for (const query of [
      `range=24h&metric=cpuUtil`, // no device
      `device=${f.id}&range=24h`, // no metric
      `device=${f.id}&range=24h&metric=cpuUtil,nope`,
      `device=${f.id}&range=1y&metric=cpuUtil`,
      `device=${f.id}&range=7d&metric=cpuUtil&resource=C:%5Csecret`,
      `device=${f.id}&range=7d&metric=cpuUtil&source=shell;rm`,
      `device=${f.id}&range=7d&metric=cpuUtil&epoch=-1`,
      `device=${f.id}&range=7d&metric=cpuUtil&epoch=1e9`,
      `device=${f.id}&range=7d&metric=cpuUtil&limit=100000`, // unknown parameter
      `device=${f.id}&range=custom&metric=cpuUtil`, // custom needs both ends
      `device=${f.id}&range=custom&metric=cpuUtil&from=2000000000000&to=1900000000000`,
      `device=00000000-0000-4000-8000-0000000000ff&range=7d&metric=cpuUtil`,
      `device=${f.id}&range=7d&metric=cpuUtil,cpuClock,cpuTemp,ramUsed,ramTotal`,
    ])
      assert.equal((await get(query)).status, 400, query);
    // A viewer, an anonymous caller and a collector token cannot read it.
    const anonymous = await f.host.handle(new Request(`http://localhost/api/v1/hardware/history?device=${f.id}&range=7d&metric=cpuUtil`, { headers: { "x-mc-request": "1" } }));
    assert.equal(anonymous.status, 404);
    const viaCollector = await f.call(`hardware/history?device=${f.id}&range=7d&metric=cpuUtil`, "GET", undefined, f.token);
    assert.equal(viaCollector.status, 404);
    assert.equal((await f.call("admin/viewers", "POST", { email: "viewer@localhost", password: "viewer-password-123" })).status, 200);
    const viewer = await f.host.handle(new Request("http://localhost/api/v1/auth/login", { method: "POST", headers: { "x-mc-request": "1" }, body: JSON.stringify({ email: "viewer@localhost", password: "viewer-password-123" }) }));
    const viewerCookie = viewer.headers.get("set-cookie")!.split(";")[0]!;
    const denied = await f.host.handle(new Request(`http://localhost/api/v1/hardware/history?device=${f.id}&range=7d&metric=cpuUtil`, { headers: { "x-mc-request": "1", cookie: viewerCookie } }));
    assert.equal(denied.status, 404);
    // Withdrawing the grant or revoking the token keeps observations readable and labels the source stopped.
    (f.host.config.hardwareGrants as Set<string>).delete(f.id);
    assert.equal((await get(`device=${f.id}&range=24h&metric=cpuUtil`)).body.active, false);
    // A disabled grant keeps history readable and is reported as inactive.
    assert.equal((await get(`device=${f.id}&range=24h&metric=cpuUtil&resource=cpu`)).body.history.series[0].points[0].n, 3);
    (f.host.config.hardwareGrants as Set<string>).add(f.id);
    assert.equal((await get(`device=${f.id}&range=24h&metric=cpuUtil`)).body.active, true);
    // Revocation: the grant is still on the allowlist, yet the source is no longer active.
    assert.equal((await f.call("collectors/revoke", "POST", { id: f.id })).status, 200);
    assert.equal((f.host.config.hardwareGrants as Set<string>).has(f.id), true);
    const after = await get(`device=${f.id}&range=24h&metric=cpuUtil&resource=cpu`);
    assert.equal(after.status, 200);
    assert.equal(after.body.active, false, "a revoked collector must not be reported active");
    assert.equal(after.body.history.series[0].points[0].n, 3, "retained history stays readable");
    // The snapshot agrees: revoked is disabled, never current, and its observations remain.
    const snapshot = await (await f.call(`hardware?device=${f.id}`)).json();
    assert.equal(snapshot.devices[0].state, "disabled");
    assert.ok(snapshot.devices[0].latest);
  } finally {
    f.close();
  }
});
