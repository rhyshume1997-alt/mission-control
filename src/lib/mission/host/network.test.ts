import assert from "node:assert/strict";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { broadband, explainNetwork } from "../network/explain.ts";
import { networkFixture } from "../network/fixture.ts";
import { defaults, reportSchema, type Datum, type Snapshot } from "../network/contracts.ts";
import { createNetworkStore, limits } from "./network-store.ts";
import { openDatabase, writeBackupFile } from "./db.ts";
import { createMissionHost } from "./router.ts";

const epoch = 1_800_000_000_000;
const hour = 3_600_000;
const day = 24 * hour;
const fixture = () => networkFixture(epoch);
const failed = { status: "failed", reason: "timeout" } as const;

describe("Ozo network evidence", () => {
  it("uses observed DNS and keeps explanations apart from possible causes", () => {
    const input = fixture();
    const answer = explainNetwork(input, "slow");
    assert.match(answer.observation, /DNS query failed/);
    assert.match(answer.hypothesis!, /possible/);
    assert.equal(answer.confidence, "moderate");
    for (const ref of answer.evidence)
      assert.equal(ref.at, input.latest.find((row) => row.id === ref.id)?.at);
  });

  it("distinguishes broadband failure, local gateway failure and stale or missing permission telemetry", () => {
    const input = fixture();
    input.latest = input.latest.map((row) =>
      row.kind === "internet" ? { ...row, ...failed, packet: undefined, rttMs: undefined } : row,
    );
    assert.equal(broadband(input), "checks failed");
    assert.match(explainNetwork(input, "provider").hypothesis!, /does not identify Hyperoptic/);
    input.latest[0] = { ...input.latest[0]!, ...failed, rttMs: undefined };
    assert.match(explainNetwork(input, "provider").hypothesis!, /local link or gateway/);
    const stale = { ...input, now: input.now + day };
    assert.equal(broadband(stale), "unavailable");
    assert.equal(explainNetwork(stale, "provider").hypothesis, null);
    input.latest = input.latest.map((row) => ({
      ...row,
      status: "unavailable",
      reason: "permission",
    }));
    assert.equal(broadband(input), "unavailable");
    assert.equal(explainNetwork(input, "slow").confidence, "low");
  });

  it("cites intermittent loss, elevated latency and comparable historical baselines", () => {
    const input = fixture();
    input.latest = input.latest.filter((row) => row.kind !== "dns");
    const answer = explainNetwork(input, "slow");
    assert.match(answer.observation, /elevated RTT or missed ICMP/);
    assert.match(answer.evidence[0]!.label, /163 ms.*1\/5 missed/);
    const trend = explainNetwork(input, "trend", "internet-a");
    assert.match(trend.hypothesis!, /elevated latency/);
    assert.ok(trend.evidence.length >= 6);
    assert.ok(
      trend.evidence.every((item) => item.id.includes("internet-a") && item.at <= input.now),
    );
  });

  it("distinguishes device failure, past success and active relay observations", () => {
    const input = fixture();
    assert.match(explainNetwork(input, "remote").observation, /remote service TCP check failed/);
    assert.equal(
      explainNetwork(input, "last", "desktop").evidence[0]?.id,
      "fixture-previous-device",
    );
    assert.match(explainNetwork(input, "path", "desktop-vpn").observation, /relay/);
    const missing = explainNetwork(input, "last", "absent");
    assert.deepEqual(missing.evidence, []);
    assert.equal(missing.hypothesis, null);
  });

  it("keeps active device replies, TCP service responses, passive online status and known paths separate", () => {
    const input = fixture();
    const passive = input.latest.find((row) => row.kind === "tailscale")!;
    const device = input.recent.find((row) => row.id === "fixture-previous-device")!;
    const service = { ...device, id: "previous-tcp", method: "tcp" as const, at: device.at - 1 };
    input.recent.push(service);
    input.latest.push({ ...passive, id: "other-path", source: "second", path: "direct" });
    assert.equal(explainNetwork(input, "last").evidence[0]?.id, device.id);
    assert.equal(explainNetwork(input, "lastService").evidence[0]?.id, service.id);
    assert.match(explainNetwork(input, "lastOnline").evidence[0]!.label, /online.*passive/i);
    assert.match(explainNetwork(input, "lastPath").observation, /Last observed direct or relay/);
    assert.equal(explainNetwork(input, "path").confidence, "low");

    input.latest = [passive];
    const remote = explainNetwork(input, "remote");
    assert.match(remote.observation, /Only passive Tailscale status/);
    assert.equal(remote.hypothesis, null);
    assert.equal(explainNetwork(input, "last", passive.target).evidence.length, 0);

    input.latest = [{ ...passive, id: "latest-status", path: "unknown", at: passive.at + 1 }];
    assert.equal(explainNetwork(input, "lastOnline").evidence[0]?.id, "latest-status");
    assert.equal(explainNetwork(input, "lastPath").evidence[0]?.id, passive.id);
    assert.equal(explainNetwork(input, "path").confidence, "low");
  });

  it("ignores stopped observations when deciding current conflicts and preserves retrospective trends", () => {
    const input = fixture();
    const row = input.latest.find((entry) => entry.kind === "internet")!;
    const stopped = { ...row, id: "stopped-failure", source: "retired", ...failed };
    input.latest.push(stopped);
    assert.equal(broadband(input), "mixed");
    input.stopped[`${stopped.source}:${stopped.target}:${stopped.kind}`] = "collector revoked";
    assert.equal(broadband(input), "reachable");
    assert.equal(
      explainNetwork(input, "slow").evidence.some((ref) => ref.id === stopped.id),
      false,
    );
    input.mode = "actual";
    input.collection = "disabled";
    for (const entry of input.latest)
      input.stopped[`${entry.source}:${entry.target}:${entry.kind}`] = "collection disabled";
    assert.equal(broadband(input), "unavailable");
    assert.equal(explainNetwork(input, "slow").evidence.length, 0);
    assert.match(explainNetwork(input, "trend").observation, /Retrospective/);
    assert.ok(explainNetwork(input, "trend").evidence.every((ref) => ref.at <= input.now));
  });

  it("declines diagnosis when vantage points conflict or a single target fails", () => {
    const input = fixture();
    const third = { ...input.latest[1]!, source: "other-vantage", id: "comparison" };
    input.latest = input.latest.map((row) =>
      row.kind === "internet" ? { ...row, ...failed, packet: undefined, rttMs: undefined } : row,
    );
    input.latest.push(third);
    assert.equal(broadband(input), "mixed");
    const answer = explainNetwork(input, "provider");
    assert.equal(answer.confidence, "low");
    assert.equal(answer.hypothesis, null);
    assert.ok(answer.evidence.some((row) => row.id === third.id));
    input.latest = input.latest.filter(
      (row) => row.id !== third.id && row.target !== "internet-b" && row.kind !== "wifi",
    );
    assert.equal(broadband(input), "unavailable");
    assert.equal(explainNetwork(input, "provider").hypothesis, null);
  });

  it("rejects fabricated fields, injection strings and incompatible probe metrics", () => {
    const valid = {
      version: 1,
      id: randomUUID(),
      observedAt: epoch,
      samples: [{ target: "desktop", kind: "device", method: "tcp", status: "ok", rttMs: 5 }],
    };
    assert.ok(reportSchema.safeParse(valid).success);
    for (const extra of [
      { target: "http://169.254.169.254" },
      { target: "x;whoami" },
      { diagnosis: "The ISP is at fault" },
      { packet: { sent: 2, received: 3, pairs: 0 } },
      { rttMs: Infinity },
      { status: "unavailable", reason: "permission" },
    ]) {
      assert.equal(
        reportSchema.safeParse({ ...valid, samples: [{ ...valid.samples[0], ...extra }] }).success,
        false,
      );
    }
  });
});

describe("Network storage and HTTP boundaries", () => {
  it("deduplicates reports, retains statistics and records recovery after two consecutive misses", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "network-db-"));
    const config = {
      dataDir,
      operatorEmail: "operator@localhost",
      operatorPassword: "test-password-only",
      sessionMs: hour,
      previewSession: false,
    };
    const db = openDatabase(config);
    let now = epoch;
    const store = createNetworkStore(db, dataDir, () => now);
    const source = randomUUID();
    db.prepare("insert into collectors values (?,?,?,?,?,?,?,?,null,null)").run(
      source,
      "test",
      "windows",
      "",
      "hash",
      30,
      now,
      config.operatorEmail,
    );
    const gateway = { id: "gateway", kind: "gateway" as const };
    const speed = { id: "speed", kind: "speed" as const };
    const secondSource = randomUUID();
    db.prepare("insert into collectors values (?,?,?,?,?,?,?,?,null,null)").run(
      secondSource,
      "second",
      "windows",
      "",
      "other-hash",
      30,
      now,
      config.operatorEmail,
    );
    const grants = [
      { collector: source, targets: [gateway, speed] },
      { collector: secondSource, targets: [speed] },
    ];
    const settings = {
      ...defaults,
      enabled: true,
      intervalSec: 60,
      detailDays: 1,
      summaryDays: 2,
      grants,
    };
    const report = (samples: Datum[]) => ({
      version: 1 as const,
      id: randomUUID(),
      observedAt: now,
      samples,
    });
    const unavailable: Datum = {
      target: gateway.id,
      kind: gateway.kind,
      method: "icmp",
      status: "unavailable",
      reason: "permission",
    };
    const down: Datum = {
      target: gateway.id,
      kind: gateway.kind,
      method: "icmp",
      ...failed,
      packet: { sent: 3, received: 0, pairs: 0 },
    };
    const up: Datum = {
      target: gateway.id,
      kind: gateway.kind,
      method: "icmp",
      status: "ok",
      rttMs: 198,
      packet: { sent: 3, received: 2, jitterMs: 5, pairs: 1 },
    };
    try {
      store.save(settings);
      assert.equal(store.policy(source, false).enabled, false);
      assert.throws(() => store.ingest(source, report([down]), false), /collection_disabled/);
      const first = report([unavailable]);
      assert.equal(store.ingest(source, first, true).accepted, true);
      assert.equal(store.ingest(source, first, true).duplicate, true);
      assert.throws(() => store.ingest(source, report([down]), true), /network_rate/);
      now += 60_000;
      store.ingest(source, report([down]), true);
      assert.equal(store.snapshot(true).outages.length, 0);
      now += 60_000;
      store.ingest(source, report([down]), true);
      assert.equal(store.snapshot(true).outages[0]?.started, now - 60_000);
      now += 60_000;
      store.ingest(source, report([up]), true);
      const snapshot = store.snapshot(true);
      assert.equal(snapshot.outages[0]?.ended, now);
      const point = snapshot.history.find((row) => row.rttMs === 198)!;
      assert.equal(point.jitterMs, 5);
      assert.equal(
        snapshot.history.reduce((sum, row) => sum + row.sent, 0),
        9,
      );
      assert.equal(
        snapshot.history.reduce((sum, row) => sum + row.unavailable, 0),
        1,
      );
      const timeout = report([
        {
          target: speed.id,
          kind: speed.kind,
          method: "https_transfer",
          ...failed,
          transferredBytes: 2048,
        },
      ]);
      assert.throws(() => store.ingest(source, timeout, true), /speed_disabled/);
      store.save({
        ...settings,
        speedEnabled: true,
        speedBytesPerDirection: 1024,
        speedDailyBytes: 2048,
      });
      assert.throws(() => store.ingest(source, timeout, true), /speed_ticket/);
      const attempt = { id: timeout.id, target: speed.id, directionBytes: 1024, timeoutSec: 30 };
      assert.deepEqual(store.reserveSpeed(source, attempt, true), {
        id: timeout.id,
        windowMs: 60_000,
      });
      assert.throws(() => store.ingest(secondSource, timeout, true), /speed_ticket/);
      assert.throws(
        () => store.reserveSpeed(secondSource, { ...attempt, id: randomUUID() }, true),
        /speed_rate/,
      );
      const independent = new DatabaseSync(join(dataDir, "mission.sqlite"));
      try {
        assert.throws(
          () =>
            createNetworkStore(independent, dataDir, () => now).reserveSpeed(
              secondSource,
              { ...attempt, id: randomUUID() },
              true,
            ),
          /speed_rate/,
        );
      } finally {
        independent.close();
      }
      assert.equal(store.ingest(source, timeout, true).accepted, true);
      assert.equal(store.ingest(source, timeout, true).duplicate, true);
      now += 6 * hour;
      assert.throws(
        () => store.reserveSpeed(secondSource, { ...attempt, id: randomUUID() }, true),
        /speed_rate/,
      );
      const backup = join(dataDir, "test-backup.sqlite");
      await writeBackupFile(db, backup);
      const restored = new DatabaseSync(backup, { readOnly: true });
      try {
        assert.equal(restored.prepare("pragma quick_check").get()?.quick_check, "ok");
        assert.equal(restored.prepare("select count(*) as n from network_samples").get()?.n, 5);
      } finally {
        restored.close();
      }
      now += day + hour;
      assert.equal(
        store.snapshot(true).latest.some((row) => row.kind === "gateway"),
        false,
      );
      assert.ok(store.snapshot(true).history.length > 0);
      now += 2 * day;
      store.save(settings);
      assert.deepEqual(store.snapshot(true).history, []);
      assert.deepEqual(store.snapshot(true).outages, []);
      writeFileSync(join(dataDir, "pre-restore.sqlite"), "");
      truncateSync(join(dataDir, "pre-restore.sqlite"), limits.disk);
      assert.throws(() => store.ingest(source, report([up]), true), /network_storage/);
    } finally {
      db.close();
      rmSync(dataDir, { force: true, recursive: true });
    }
  });

  it("enforces operator, CSRF, module gates, bearer grants, revocation and strict public input", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "network-http-"));
    const operatorEmail = "operator@localhost",
      password = "test-password-only";
    const host = createMissionHost({
      dataDir,
      operatorEmail,
      operatorPassword: password,
      sessionMs: hour,
      previewSession: false,
      networkLive: true,
    });
    let cookie = "";
    function call(
      path: string,
      method = "GET",
      body?: unknown,
      headers: HeadersInit = {
        "x-mc-request": "1",
        cookie,
      },
    ) {
      return host.handle(
        new Request(`http://127.0.0.1/api/v1/${path}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
    }
    async function login(email: string) {
      const response = await call("auth/login", "POST", { email, password });
      assert.equal(response.status, 200);
      return response.headers.get("set-cookie")!.split(";")[0]!;
    }
    try {
      cookie = await login(operatorEmail);
      for (const id of ["network", "fleet"]) {
        assert.equal(
          (await call("platform/modules/" + id, "PUT", { enabled: true, viewerRead: true })).status,
          200,
        );
      }
      assert.equal(
        (await call("admin/viewers", "POST", { email: "viewer@localhost", password })).status,
        200,
      );
      const viewer = await login("viewer@localhost");
      assert.equal(
        (await call("network/snapshot", "GET", undefined, { cookie: viewer })).status,
        404,
      );
      assert.equal((await call("network/settings", "PUT", defaults, { cookie })).status, 403);
      assert.equal((await call("network/explain?question=pretend-gateway-failed")).status, 400);
      const initial = (await (await call("network/snapshot?mode=demo")).json()) as Snapshot;
      assert.equal(initial.mode, "actual");
      assert.deepEqual(initial.latest, []);
      const registration = await call("collectors", "POST", {
        name: "fixture",
        platform: "windows",
      });
      assert.equal(registration.status, 200);
      const { id, token } = (await registration.json()) as { id: string; token: string };
      const auth = { authorization: "Bearer " + token };
      const policy = () => call("network/collector-policy", "GET", undefined, auth);
      const registered = await (await policy()).json();
      assert.equal(registered.enabled, false);
      assert.deepEqual(registered.targets, []);
      const grant = { collector: id, targets: [{ id: "desktop", kind: "device" }] };
      assert.equal(
        (await call("network/settings", "PUT", { ...defaults, enabled: true, grants: [grant] }))
          .status,
        200,
      );
      assert.equal((await (await policy()).json()).enabled, true);
      const admission = {
        id: randomUUID(),
        directionBytes: 1024,
        timeoutSec: 30,
        target: "desktop",
      };
      assert.equal((await call("network/speed-admission", "POST", admission)).status, 401);
      assert.equal((await call("network/speed-admission", "POST", admission, auth)).status, 404);

      const data = {
        version: 1,
        id: randomUUID(),
        observedAt: Date.now(),
        samples: [{ target: "other", kind: "device", method: "tcp", status: "ok", rttMs: 3 }],
      };
      assert.equal((await call("network/reports", "POST", data)).status, 401);
      assert.equal((await call("network/reports", "POST", data, auth)).status, 403);
      data.samples[0]!.target = "desktop";
      assert.equal((await call("network/reports", "POST", data, auth)).status, 200);
      const stored = (await (await call("network/snapshot")).json()) as Snapshot;
      assert.equal(stored.latest[0]?.rttMs, 3);
      const activeSettings = { ...defaults, enabled: true, grants: [grant] };
      async function assertStopped(reason: string) {
        const snapshot = (await (await call("network/snapshot")).json()) as Snapshot;
        assert.equal(snapshot.stopped[`${id}:desktop:device`], reason);
        assert.equal(snapshot.latest[0]?.at, stored.latest[0]?.at);
        const explanation = await (
          await call("network/explain?question=remote&target=desktop")
        ).json();
        assert.match(explanation.observation, /Monitoring has stopped/);
        assert.deepEqual(explanation.evidence, []);
        assert.equal(explanation.hypothesis, null);
        const historical = await (
          await call("network/explain?question=lastService&target=desktop")
        ).json();
        assert.equal(historical.evidence[0]?.at, stored.latest[0]?.at);
        assert.match(historical.evidence[0]?.label, /monitoring stopped/);
      }
      assert.equal(
        (await call("network/settings", "PUT", { ...activeSettings, grants: [] })).status,
        200,
      );
      await assertStopped("grant removed");
      assert.equal(
        (await call("network/settings", "PUT", { ...activeSettings, enabled: false })).status,
        200,
      );
      await assertStopped("collection disabled");
      assert.equal((await call("network/settings", "PUT", activeSettings)).status, 200);
      assert.match(
        (await (await call("network/explain?question=remote&target=desktop")).json()).observation,
        /TCP check succeeded/,
      );
      assert.equal(
        (await call("platform/modules/fleet", "PUT", { enabled: false, viewerRead: false })).status,
        200,
      );
      await assertStopped("collection disabled");
      assert.equal(
        (await call("platform/modules/fleet", "PUT", { enabled: true, viewerRead: false })).status,
        200,
      );
      assert.equal((await call("collectors/revoke", "POST", { id })).status, 200);
      await assertStopped("collector revoked");
      assert.equal((await policy()).status, 403);

      assert.equal(
        (await call("platform/modules/network", "PUT", { enabled: false, viewerRead: false }))
          .status,
        200,
      );
      assert.equal((await policy()).status, 403);
      assert.equal((await call("network/snapshot")).status, 404);
    } finally {
      host.close();
      rmSync(dataDir, { force: true, recursive: true });
    }
  });
});
