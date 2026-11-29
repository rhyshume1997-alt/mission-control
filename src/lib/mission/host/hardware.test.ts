import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import { hardwareReport } from "../hardware.ts";
import { hardwareDemo } from "../hardware-demo.ts";
import { explainHardware } from "../hardware-explain.ts";

it("hardware validation rejects fake zero, out-of-range, duplicates and arbitrary identifiers", () => {
  const sample = { ...hardwareDemo(Date.now())[0]!.latest!.sample, id: randomUUID() };
  assert.equal(hardwareReport.safeParse(sample).success, true);
  for (const changes of [
    { value: 0, state: "unavailable" },
    { value: 101 },
    { resource: "C:\\private" },
    { source: "shell" },
  ]) {
    assert.equal(
      hardwareReport.safeParse({ ...sample, readings: [{ ...sample.readings[0], ...changes }] })
        .success,
      false,
    );
  }
  assert.equal(
    hardwareReport.safeParse({ ...sample, readings: [sample.readings[0], sample.readings[0]] })
      .success,
    false,
  );
});

it("Ozo distinguishes sustained CPU evidence, estimate requirements, dedicated capacities and stopped monitoring", () => {
  const [desktop, laptop] = hardwareDemo(Date.now());
  assert.match(explainHardware(desktop!, "slow").observation, /sustained/);
  assert.match(
    explainHardware({ ...desktop!, recent: desktop!.recent.slice(0, 1) }, "upgrade").observation,
    /insufficient/,
  );
  const afterRestart = {
    ...desktop!,
    recent: desktop!.recent.map((row, i) =>
      i ? { ...row, sample: { ...row.sample, boot: "0123456789abcdef" } } : row,
    ),
  };
  assert.match(explainHardware(afterRestart, "slow").observation, /do not establish/);
  assert.match(explainHardware(desktop!, "vram").observation, /7.00 GiB free dedicated/);
  assert.match(explainHardware(desktop!, "thermal").observation, /do not establish/);
  assert.match(explainHardware(desktop!, "gaming").observation, /cannot attribute/);
  assert.match(explainHardware(desktop!, "compare").observation, /Enter the required/);
  assert.match(
    explainHardware(desktop!, "compare", { os: "windows", ram: 9, weights: 9 }, [desktop!, laptop!])
      .observation,
    /all three/,
  );
  const result = explainHardware(
    desktop!,
    "compare",
    { os: "windows", ram: 9, weights: 9, runtime: 1, context: 1 },
    [desktop!, laptop!],
  );
  assert.match(result.observation, /Estimated model allocation/);
  assert.match(result.observation, /Compatibility and future headroom require/);
  assert.deepEqual(explainHardware({ ...desktop!, state: "disabled" }, "vram").citations, []);
  assert.deepEqual(explainHardware({ ...desktop!, state: "stale" }, "vram").citations, []);
});

it("hardware ingest is opt-in, legacy compatible and revoked evidence becomes historical", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "hardware-test-"));
  const grants = new Set<string>();
  const password = "isolated-hardware-test";
  const host = createMissionHost({
    dataDir,
    operatorEmail: "operator@localhost",
    operatorPassword: password,
    previewSession: false,
    sessionMs: 3600000,
    hardwareGrants: grants,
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
  try {
    assert.equal((await call("hardware")).status, 404);
    const login = await call("auth/login", "POST", { email: "operator@localhost", password });
    assert.equal(login.status, 200);
    cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const registration = await call("collectors", "POST", {
      name: "isolated",
      platform: "windows",
    });
    assert.equal(registration.status, 200);
    const { id, token } = await registration.json();
    const live = await (await call("hardware-policy", "GET", undefined, token)).json();
    assert.equal(live.enabled, false);
    const now = Date.now();
    const sample = { ...hardwareDemo(now)[0]!.latest!.sample, id: randomUUID() };
    const reading = {
      collectedAt: new Date(now).toISOString(),
      cpu: { percent: 5 },
      hardware: sample,
    };
    assert.equal((await call("telemetry", "POST", reading, token)).status, 200);
    assert.equal(host.db.prepare("select count(*) as n from hardware_samples").get()?.n, 0);
    host.db.prepare("update collectors set last_heartbeat_at=null where id=?").run(id);
    grants.add(id);
    // An invalid hardware timestamp rejects the optional section only. Legacy telemetry is kept.
    const invented = await call("telemetry", "POST", { ...reading, collectedAt: "invented" }, token);
    assert.equal(invented.status, 200);
    assert.deepEqual((await invented.json()).hardware, { stored: false, error: "hardware_time" });
    assert.equal(host.db.prepare("select count(*) as n from hardware_samples").get()?.n, 0);
    host.db.prepare("update collectors set last_heartbeat_at=null where id=?").run(id);
    assert.equal((await call("telemetry", "POST", reading, token)).status, 200);
    const view = () => call("hardware?device=" + id).then((res) => res.json());
    const current = await view();
    assert.equal(current.devices[0].latest.at, now);
    assert.equal(current.devices[0].state, "current");
    assert.ok(current.devices[0].history.series.length);
    assert.equal(current.devices[0].history.coverage.reports, 1);
    grants.delete(id);
    assert.equal((await view()).devices[0].state, "disabled");
    grants.add(id);
    assert.equal((await call("collectors/revoke", "POST", { id })).status, 200);
    const historical = await view();
    assert.equal(historical.devices[0].state, "disabled");
    assert.equal(historical.devices[0].latest.at, now);
    assert.equal((await call("hardware-policy", "GET", undefined, token)).status, 403);
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
