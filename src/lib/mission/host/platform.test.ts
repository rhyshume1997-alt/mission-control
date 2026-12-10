import assert from "node:assert/strict";
import { closeSync, mkdtempSync, openSync, rmSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createMissionHost, type MissionHost } from "./router.ts";
import { loadConfig, type HostConfig } from "./config.ts";
import { createIntegrationRunner, type IntegrationAdapter } from "./platform-integrations.ts";
import { createPlatformStore, limits, workspace } from "./platform-store.ts";
import { applyMigrations, restoreData, writeBackupFile } from "./db.ts";

describe("v0.2 platform HTTP and storage", () => {
  let dir: string;
  let config: HostConfig;
  let host: MissionHost;
  let cookie: string;
  const password = "test-password-only";
  const base = "/api/v1/";
  const platform = "platform/";

  async function request(
    path: string,
    method = "GET",
    body?: unknown,
    session = cookie,
    headers?: HeadersInit,
  ) {
    const provided = new Headers(headers);
    if (session) provided.set("cookie", session);
    if (method !== "GET" && !provided.has("x-mc-request")) provided.set("x-mc-request", "1");
    return host.handle(
      new Request(`http://127.0.0.1${base}${path}`, {
        method,
        headers: provided,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }

  async function login(email: string) {
    const response = await request("auth/login", "POST", { email, password }, "");
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie")!.split(";")[0]!;
  }

  const fixtures = (path: string) => `${path}?includeSimulated=1`;
  async function enable(id: string, viewerRead = false) {
    const response = await request(`${platform}modules/${id}`, "PUT", {
      enabled: true,
      viewerRead,
    });
    assert.equal(response.status, 200);
  }
  async function viewer() {
    const created = await request("admin/viewers", "POST", { email: "viewer@localhost", password });
    assert.equal(created.status, 200);
    return login("viewer@localhost");
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "mc-platform-"));
    config = {
      dataDir: dir,
      operatorEmail: "operator@localhost",
      operatorPassword: password,
      sessionMs: 3600_000,
      previewSession: false,
      platformSimulation: true,
    };
    host = createMissionHost(config);
    cookie = await login("operator@localhost");
  });

  afterEach(() => {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("isolates disabled modules, keeps metadata read-only and never enables a real adapter", async () => {
    const manifest = await (await request(`${platform}modules`)).json();
    assert.equal(manifest.modules.length, 20);
    assert.equal(
      manifest.modules.find((item: { id: string }) => item.id === "notifications").enabled,
      false,
    );
    assert.equal((await request(`${platform}notifications`)).status, 404);
    assert.equal((await request(`${platform}approvals`)).status, 404);
    assert.equal(
      (await request(`${platform}integrations/fixture-ok/measure`, "POST", {})).status,
      404,
    );
    assert.equal(
      (await request(`${platform}integrations/fixture-ok`, "PUT", { enabled: true })).status,
      200,
    );
    assert.equal(
      (await request(`${platform}integrations/fixture-error/measure`, "POST", {})).status,
      404,
    );
    assert.equal(
      (await request(`${platform}integrations/fixture-ok/measure`, "POST", {})).status,
      200,
    );
    assert.equal(
      (await request(`${platform}modules/network`, "PUT", { enabled: false, viewerRead: false }))
        .status,
      200,
    );
    assert.equal(
      (await request(`${platform}integrations/fixture-ok/measure`, "POST", {})).status,
      404,
    );
    const report = await (await request(fixtures(`${platform}integrations`))).json();
    const item = report.integrations.find((entry: { id: string }) => entry.id === "fixture-ok");
    assert.equal(item.connection, "disabled");
    assert.equal(item.lastMeasurementAt, null);
    assert.ok(
      report.integrations
        .filter((entry: { simulated: boolean }) => !entry.simulated)
        .every(
          (entry: { connection: string; operations: unknown[] }) =>
            entry.connection === "disabled" && !entry.operations.length,
        ),
    );
    assert.equal((await request(`${platform}integrations/ollama/measure`, "POST", {})).status, 404);
    assert.equal(
      (await request(`${platform}modules/fleet`, "PUT", { enabled: false, viewerRead: false }))
        .status,
      200,
    );
    assert.equal((await request("fleet")).status, 404);
    assert.equal((await request("state")).status, 200);
    assert.equal(
      (await request(`${platform}modules/settings`, "PUT", { enabled: false, viewerRead: false }))
        .status,
      409,
    );
  });

  it("requires default-deny viewer grants, separates inbox state and refuses cross-workspace access", async () => {
    const readOnly = await viewer();
    await enable("notifications");
    assert.equal(
      (await request(`${platform}notifications`, "GET", undefined, readOnly)).status,
      404,
    );
    assert.equal(
      (
        await request(
          `${platform}modules/notifications`,
          "PUT",
          { enabled: true, viewerRead: true },
          readOnly,
        )
      ).status,
      403,
    );
    assert.equal((await request(`${platform}resources`, "GET", undefined, readOnly)).status, 403);
    assert.equal((await request(`${platform}approvals`, "GET", undefined, readOnly)).status, 403);
    assert.equal(
      (
        await request(`${platform}modules`, "GET", undefined, "", {
          authorization: "Bearer fixture",
        })
      ).status,
      401,
    );
    await enable("notifications", true);
    assert.equal(
      (await request(`${platform}notifications?workspace=other`, "GET", undefined, readOnly))
        .status,
      404,
    );
    const payload = { key: crypto.randomUUID(), severity: "warning" };
    assert.equal(
      (await request(`${platform}notifications/fixture`, "POST", payload, readOnly)).status,
      403,
    );
    assert.equal((await request(`${platform}notifications/fixture`, "POST", payload)).status, 200);
    const inbox = fixtures(`${platform}notifications`);
    const {
      rows: [row],
    } = await (await request(inbox, "GET", undefined, readOnly)).json();
    assert.equal(row.state, "unread");
    assert.equal(
      (
        await request(
          fixtures(`${platform}notifications/${row.id}`),
          "PUT",
          { state: "acknowledged" },
          readOnly,
        )
      ).status,
      200,
    );
    assert.equal(
      (await (await request(inbox, "GET", undefined, readOnly)).json()).rows[0].state,
      "acknowledged",
    );
    assert.equal((await (await request(inbox)).json()).rows[0].state, "unread");
  });

  it("stores module-specific configuration and rejects unknown options", async () => {
    const desired = {
      enabled: true,
      viewerRead: false,
      configuration: { defaultGroup: "severity" },
    };
    assert.equal((await request(`${platform}modules/notifications`, "PUT", desired)).status, 200);
    assert.equal((await request(`${platform}modules/network`, "PUT", desired)).status, 400);
    assert.equal(
      (
        await request(`${platform}modules/notifications`, "PUT", {
          ...desired,
          configuration: { destination: "https://blocked.invalid" },
        })
      ).status,
      400,
    );
    host.close();
    host = createMissionHost(config);
    const { modules } = await (await request("auth/session")).json();
    assert.deepEqual(
      modules.find((item: { id: string }) => item.id === "notifications").configuration,
      { defaultGroup: "severity" },
    );
  });

  it("persists validated events and deduplicates notifications by producer key and subject", async () => {
    await enable("notifications");
    const original = { key: crypto.randomUUID(), severity: "warning" };
    const path = `${platform}notifications/fixture`;
    const first = await (await request(path, "POST", original)).json();
    const retry = await (await request(path, "POST", original)).json();
    assert.equal(first.id, retry.id);
    assert.equal(retry.duplicate, true);
    await request(path, "POST", { ...original, key: crypto.randomUUID() });
    host.close();
    host = createMissionHost(config);
    const report = await (
      await request(
        fixtures(`${platform}notifications`) + "&related=fixture-project&severity=warning",
      )
    ).json();
    assert.equal(report.rows.length, 1);
    assert.equal(report.rows[0].occurrences, 2);
    const event = host.db.prepare("select * from platform_events where id = ?").get(first.id);
    assert.equal(event?.workspace, "home");
    assert.equal(event?.correlation_id, original.key);
    assert.equal(event?.payload_version, 1);
    assert.equal((await (await request(`${platform}notifications`)).json()).rows.length, 0);
    assert.equal(
      (
        await request(fixtures(`${platform}notifications/${report.rows[0].id}`), "PUT", {
          state: "dismissed",
        })
      ).status,
      200,
    );
    assert.equal(
      (await (await request(fixtures(`${platform}notifications`))).json()).rows.length,
      0,
    );
    assert.equal(
      (await (await request(fixtures(`${platform}notifications`) + "&state=dismissed")).json()).rows
        .length,
      1,
    );
  });

  it("rejects malformed payloads and cross-origin mutations before changing storage", async () => {
    await enable("notifications");
    assert.equal(
      (
        await request(`${platform}notifications/fixture`, "POST", {
          key: "bad",
          severity: "danger",
          secret: "fixture",
        })
      ).status,
      400,
    );
    assert.equal(
      (await request(`${platform}notifications/fixture`, "POST", { extra: "x".repeat(4200) }))
        .status,
      413,
    );
    assert.equal((await request(`${platform}notifications?p=0&page=-1`)).status, 400);
    assert.equal(
      (
        await request(
          `${platform}modules/notifications`,
          "PUT",
          { enabled: false, viewerRead: false },
          cookie,
          { origin: "https://unrelated.invalid" },
        )
      ).status,
      403,
    );
    assert.equal(
      host.db.prepare("select count(*) as total from platform_notifications").get()?.total,
      0,
    );
    const store = createPlatformStore(host.db, dir);
    assert.throws(() =>
      store.recordEvent({
        workspace,
        type: "fixture.measurement",
        source: "fixture",
        severity: "info",
        observedAt: Date.now(),
        correlationId: "fixture",
        dedupKey: "fixture",
        payload: { unexpected: true },
      }),
    );
  });

  it("binds approval to the exact canonical action and consumes it once, including concurrent retry", async () => {
    await enable("approvals");
    const action = {
      requestKey: crypto.randomUUID(),
      action: "fixture.review",
      target: "fixture-device",
      parameters: { scenario: "health" },
      expiresAt: Date.now() + 60_000,
    };
    const created = await (await request(`${platform}approvals`, "POST", action)).json();
    const retry = await (await request(`${platform}approvals`, "POST", { ...action })).json();
    assert.deepEqual(retry, { ...created, duplicate: true });
    assert.equal(
      (await request(`${platform}approvals`, "POST", { ...action, target: "fixture-project" }))
        .status,
      409,
    );
    const decide = `${platform}approvals/${created.id}`;
    assert.equal(
      (await request(decide, "POST", { hash: "0".repeat(64), decision: "approve" })).status,
      409,
    );
    const command = { hash: created.hash, decision: "approve" };
    const results = await Promise.all([
      request(decide, "POST", command),
      request(decide, "POST", command),
    ]);
    assert.deepEqual(results.map((entry) => entry.status).sort(), [200, 409]);
    assert.equal(
      host.db.prepare("select status from platform_approvals where id = ?").get(created.id)?.status,
      "simulated",
    );
    assert.equal(
      host.db
        .prepare("select count(*) as total from platform_events where type = 'approval.decided'")
        .get()?.total,
      1,
    );
  });

  it("refuses expired approvals and prevents fixture operations with production configuration", async () => {
    assert.equal(
      loadConfig({ NODE_ENV: "production", MC_PLATFORM_SIMULATION: "1" }).platformSimulation,
      false,
    );
    await enable("approvals");
    const action = {
      requestKey: crypto.randomUUID(),
      action: "fixture.review",
      target: "fixture-device",
      parameters: { scenario: "health" },
      expiresAt: Date.now() + 60_000,
    };
    const created = await (await request(`${platform}approvals`, "POST", action)).json();
    host.db.prepare("update platform_approvals set expires_at = ?").run(Date.now() - 1);
    assert.equal(
      (
        await request(`${platform}approvals/${created.id}`, "POST", {
          hash: created.hash,
          decision: "reject",
        })
      ).status,
      409,
    );
    assert.equal(
      (await (await request(fixtures(`${platform}approvals`))).json()).rows[0].status,
      "expired",
    );
    host.close();
    host = createMissionHost({ ...config, platformSimulation: false });
    assert.equal((await request(`${platform}approvals`, "POST", action)).status, 404);
    assert.deepEqual((await (await request(fixtures(`${platform}approvals`))).json()).rows, []);
    assert.equal(
      (await request(`${platform}integrations/fixture-ok/measure`, "POST", {})).status,
      404,
    );
  });

  it("reports bounded adapter failures and independently retains successful measurement health", async () => {
    for (const id of ["fixture-ok", "fixture-error", "fixture-timeout"]) {
      assert.equal(
        (await request(`${platform}integrations/${id}`, "PUT", { enabled: true })).status,
        200,
      );
    }
    const post = (id: string) => request(`${platform}integrations/${id}/measure`, "POST", {});
    const failed = await post("fixture-error");
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).health.error, "adapter_failed");
    const timeout = await post("fixture-timeout");
    assert.equal(timeout.status, 502);
    assert.equal((await timeout.json()).health.error, "timeout");
    const ok = await post("fixture-ok");
    assert.equal(ok.status, 200);
    const { health } = await ok.json();
    assert.equal(health.connection, "simulated");
    assert.equal(health.reading.value, 42);
    assert.ok(health.lastConnectionAt >= health.lastMeasurementAt);
    assert.equal((await request("state")).status, 200);
  });

  it("upgrades an existing SQLite schema once and restores v0.1 profile without replacing platform state", async () => {
    await enable("notifications");
    const old = join(dir, "old.sqlite");
    await writeBackupFile(host.db, old);
    const fixture = new DatabaseSync(old);
    fixture.exec(`drop table platform_inbox_state; drop table platform_notifications; drop table platform_approvals;
      drop table platform_modules; drop table platform_adapter_flags; drop table platform_events;
      drop table ozo_fence; drop table ozo_memories; drop table ozo_turns; drop table ozo_chats; drop table ozo_preferences;
      drop table network_policy; drop table network_outages; drop table network_hourly;
      drop table network_samples; drop table network_reports; drop table network_speed_runs;
      drop table hardware_samples; drop table hardware_hourly; drop table hardware_state; drop table hardware_buckets;
      drop table hardware_epochs; drop table hardware_events; drop table hardware_meta;
      drop table business_snapshots; drop table business_live; drop table commissioning_records; drop table resilience_gates; drop table resilience_rotations; drop table resilience_incident_events; drop table resilience_incidents; drop table resilience_backups;
      drop table business_audit; drop table business_integrations; drop table business_workspaces;
      drop table commissioning_events; drop table commissioning_signoffs; drop table worker_checkpoints; drop table worker_logs; drop table worker_leases; drop table worker_enrolments; drop table workers; drop table ws_fts; drop table ws_artefacts; drop table ws_sources; drop table ws_tool_calls; drop table ws_events; drop table ws_steps; drop table ws_missions; drop table ws_settings; drop table ws_usage; drop table ws_memories; drop table ws_messages; drop table ws_chats; drop table ws_projects; drop table agent_reviews; drop table agent_schedule_slots; drop table agent_memories; drop table agent_messages; drop table agent_profile_versions; drop table agent_profiles; drop table agent_groups; drop table agent_actions; drop table agent_handovers; drop table agent_roles; drop table agent_providers; drop table agent_runs; drop table agent_events; drop table agent_approvals; drop table agent_reservations; drop table agent_task_deps; drop table agent_tasks; drop table agent_budgets; drop table agents; drop table agent_control; drop table agent_gates;
      drop table ai_runtimes; drop table ai_gates; drop table ai_snapshots; drop table ai_events; drop table ai_perf;
      delete from schema_migrations where name in ('0004_network.sql','0005_hardware.sql','0006_hardware_epochs.sql','0007_local_ai.sql','0008_agents.sql','0009_business.sql','0010_resilience.sql','0011_commissioning.sql','0012_business_live.sql','0013_workflows.sql','0014_commissioning_sequence.sql','0015_workforce.sql','0016_workers.sql','0017_reviews.sql','0018_workspace.sql');
      delete from schema_migrations where name in ('0002_platform.sql','0003_ozo.sql');`);
    fixture.close();
    restoreData(host.db, old, dir);
    assert.equal(
      host.db.prepare("select enabled from platform_modules where module = 'notifications'").get()
        ?.enabled,
      1,
    );
    assert.equal((await request("state")).status, 401);
    const oldDb = new DatabaseSync(old);
    try {
      assert.deepEqual(applyMigrations(oldDb), ["0002_platform.sql", "0003_ozo.sql", "0004_network.sql", "0005_hardware.sql", "0006_hardware_epochs.sql", "0007_local_ai.sql", "0008_agents.sql", "0009_business.sql", "0010_resilience.sql", "0011_commissioning.sql", "0012_business_live.sql", "0013_workflows.sql", "0014_commissioning_sequence.sql", "0015_workforce.sql", "0016_workers.sql", "0017_reviews.sql", "0018_workspace.sql"]);
      assert.deepEqual(applyMigrations(oldDb), []);
      assert.equal(oldDb.prepare("select count(*) as total from users").get()?.total, 1);
      oldDb.prepare("insert into schema_migrations values ('future', 0)").run();
      assert.throws(() => applyMigrations(oldDb), /unsupported migrations/);
    } finally {
      oldDb.close();
    }
  });

  it("prunes expired rows and refuses optional writes past the tracked disk budget", async () => {
    await enable("notifications");
    const path = `${platform}notifications/fixture`;
    await request(path, "POST", { key: crypto.randomUUID(), severity: "warning" });
    host.db.exec(
      "update platform_events set received_at = 0; update platform_notifications set updated_at = 0;",
    );
    createPlatformStore(host.db, dir).maintain();
    assert.equal(host.db.prepare("select count(*) as total from platform_events").get()?.total, 0);
    assert.equal(
      host.db.prepare("select count(*) as total from platform_notifications").get()?.total,
      0,
    );
    assert.ok(Number(host.db.prepare("select count(*) as total from audit_log").get()?.total) > 0);
    const sparse = join(dir, "pre-restore.sqlite");
    closeSync(openSync(sparse, "w", 0o600));
    truncateSync(sparse, limits.stopBytes);
    const report = await (await request(`${platform}resources`)).json();
    assert.equal(report.disk.preRestoreBytes, limits.stopBytes);
    assert.equal(report.storageStatus, "blocked");
    assert.ok(report.memory.rssBytes > 0);
    assert.equal(
      (await request(path, "POST", { key: crypto.randomUUID(), severity: "warning" })).status,
      507,
    );
  });

  it("bounds total event rows and preserves the original event on duplicate at capacity", () => {
    host.db
      .exec(`with recursive seq(i) as (select 1 union all select i+1 from seq where i < ${limits.events})
      insert into platform_events select 'id-' || i, 'home', 'fixture.measurement', 'fixture', 'info', ${Date.now()},
      ${Date.now()}, 'fixture', 'source-' || i, 1, '{}' from seq`);
    const store = createPlatformStore(host.db, dir);
    const event = {
      workspace: workspace as typeof workspace,
      type: "fixture.measurement" as const,
      source: "fixture" as const,
      severity: "info" as const,
      observedAt: Date.now(),
      correlationId: "fixture",
      dedupKey: "source-1",
      payload: { subject: "fixture", message: "fixture" },
    };
    assert.deepEqual(store.recordEvent(event), { id: "id-1", duplicate: true });
    assert.throws(() => store.recordEvent({ ...event, dedupKey: "new" }), /event_budget/);
    assert.equal(
      host.db.prepare("select count(*) as total from platform_events").get()?.total,
      limits.events,
    );
  });
});

it("does not invoke a disabled adapter and caps unresolved work after timeout", async () => {
  let calls = 0;
  let finish: (() => void) | undefined;
  const adapter: IntegrationAdapter = {
    id: "fixture-test",
    label: "Fixture test",
    module: "network",
    simulated: true,
    timeoutMs: 10,
    capabilities: ["measurement"],
    operations: {
      measure: {
        permission: "platform.fixture.measure",
        run: () =>
          new Promise((resolve) => {
            calls += 1;
            finish = () => resolve({ value: 5, measuredAt: Date.now() });
          }),
      },
    },
  };
  const runner = createIntegrationRunner(adapter);
  assert.equal(await runner.measure(false), "disabled");
  assert.equal(calls, 0);
  assert.equal(await runner.measure(true), "failed");
  assert.equal(await runner.measure(true), "busy");
  assert.equal(calls, 1);
  finish?.();
  await Promise.resolve();
  assert.equal(runner.describe(true).reading, null);
});
