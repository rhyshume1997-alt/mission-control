import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { createMissionHost, type MissionHost } from "./router.ts";
import { normalizeTelemetry, linkState, readingFreshness } from "./telemetry.ts";
import { hashPassword, verifyPassword } from "./crypto.ts";
import type { HostConfig } from "./config.ts";

function config(dataDir: string, patch: Partial<HostConfig> = {}): HostConfig {
  return {
    dataDir,
    previewSession: false,
    sessionMs: 60 * 60 * 1000,
    operatorEmail: "operator@localhost",
    operatorPassword: "correct-horse",
    ...patch,
  };
}

function cookieFrom(response: Response): string {
  const raw = response.headers.get("set-cookie") ?? "";
  return raw.split(";")[0] ?? "";
}

async function api(
  host: MissionHost,
  path: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.method && init.method !== "GET" && !headers.has("authorization")) {
    headers.set("x-mc-request", "1");
  }
  return host.handle(
    new Request(`http://127.0.0.1${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body,
    }),
  );
}

describe("sqlite host", { concurrency: 1 }, () => {
  let dir = "";
  let host: MissionHost;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "mc-host-"));
    host = createMissionHost(config(dir));
  });

  after(() => {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("hashes passwords and rejects a wrong one", () => {
    const stored = hashPassword("correct-horse");
    assert.equal(verifyPassword("correct-horse", stored), true);
    assert.equal(verifyPassword("wrong-horse", stored), false);
  });

  it("refuses unauthenticated state and accepts a session", async () => {
    const denied = await api(host, "/api/v1/state");
    assert.equal(denied.status, 401);
    const missingHeader = await host.handle(
      new Request("http://127.0.0.1/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "operator@localhost", password: "correct-horse" }),
      }),
    );
    assert.equal(missingHeader.status, 403);
    const bad = await api(host, "/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "operator@localhost", password: "nope-nope-no" }),
    });
    assert.equal(bad.status, 401);
    const good = await api(host, "/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "operator@localhost", password: "correct-horse" }),
    });
    assert.equal(good.status, 200);
    const cookie = cookieFrom(good);
    const state = await api(host, "/api/v1/state", { cookie });
    assert.equal(state.status, 200);
    const body = (await state.json()) as { revision: number };
    assert.equal(body.revision, 0);
  });

  it("keeps a sign-in alive while it is used, and leaves a fresh one alone", async () => {
    const good = await api(host, "/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "operator@localhost", password: "correct-horse" }),
    });
    const cookie = cookieFrom(good);
    // Fresh: more than half its life left, so no renewal and no new cookie.
    const fresh = await api(host, "/api/v1/state", { cookie });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers.get("set-cookie"), null);
    // Ten minutes left of an hour: the next request renews it for a full hour, with the same token in a fresh cookie.
    const db = new DatabaseSync(join(dir, "mission.sqlite"));
    try {
      const latest = "(select id from sessions order by created_at desc, rowid desc limit 1)";
      db.prepare(`update sessions set expires_at = ? where id = ${latest}`).run(Date.now() + 10 * 60 * 1000);
      const used = await api(host, "/api/v1/state", { cookie });
      assert.equal(used.status, 200);
      const set = used.headers.get("set-cookie") ?? "";
      assert.equal(set.split(";")[0], cookie);
      assert.match(set, /Max-Age=3600/);
      const row = db.prepare(`select expires_at from sessions where id = ${latest}`).get() as { expires_at: number };
      assert.ok(row.expires_at > Date.now() + 59 * 60 * 1000);
      // An expired session is never revived.
      db.prepare(`update sessions set expires_at = ? where id = ${latest}`).run(Date.now() - 1000);
      const gone = await api(host, "/api/v1/state", { cookie });
      assert.equal(gone.status, 401);
      assert.equal(gone.headers.get("set-cookie"), null);
    } finally {
      db.close();
    }
  });

  it("persists state across a reopened database", async () => {
    const session = await api(host, "/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "operator@localhost", password: "correct-horse" }),
    });
    const cookie = cookieFrom(session);
    const current = (await (await api(host, "/api/v1/state", { cookie })).json()) as {
      revision: number;
      document: Record<string, unknown>;
    };
    const saved = await api(host, "/api/v1/state", {
      method: "PUT",
      cookie,
      body: JSON.stringify({
        baseRevision: current.revision,
        document: { ...current.document, operatorName: "Ada", theme: "light" },
      }),
    });
    assert.equal(saved.status, 200);
    host.close();
    host = createMissionHost(config(dir));
    const again = await api(host, "/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "operator@localhost", password: "correct-horse" }),
    });
    const next = (await (await api(host, "/api/v1/state", { cookie: cookieFrom(again) })).json()) as {
      document: { operatorName: string; theme: string };
    };
    assert.equal(next.document.operatorName, "Ada");
    assert.equal(next.document.theme, "light");
  });

  it("rejects collector telemetry without a token and keeps missing sensors null", async () => {
    const anonymous = await api(host, "/api/v1/telemetry", {
      method: "POST",
      headers: { authorization: "Bearer nope" },
      body: JSON.stringify({ cpu: { percent: 10 } }),
    });
    assert.equal(anonymous.status, 401);
    const session = await api(host, "/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "operator@localhost", password: "correct-horse" }),
    });
    const cookie = cookieFrom(session);
    const registered = await api(host, "/api/v1/collectors", {
      method: "POST",
      cookie,
      body: JSON.stringify({
        name: "Workstation",
        platform: "windows",
        inventoryId: "workstation",
        intervalSec: 30,
      }),
    });
    assert.equal(registered.status, 200);
    const issued = (await registered.json()) as { token: string; id: string };
    const posted = await api(host, "/api/v1/telemetry", {
      method: "POST",
      headers: { authorization: `Bearer ${issued.token}` },
      body: JSON.stringify({
        hostname: "desktop",
        cpu: { percent: 140, tempC: null },
        gpu: { utilPercent: 12, tempC: 55, powerW: 80, vramUsedBytes: 4e9, vramTotalBytes: 16e9, source: "nvidia-smi" },
        memory: { usedBytes: null, totalBytes: null },
        errors: ["cpu temperature unavailable"],
      }),
    });
    assert.equal(posted.status, 200);
    const stored = (await posted.json()) as { errors: string[] };
    assert.ok(stored.errors.some((error) => error.includes("cpu.percent")));
    const fleet = (await (await api(host, "/api/v1/fleet", { cookie })).json()) as {
      collectors: { link: string; payload: { cpu: { percent: number | null; tempC: number | null }; gpu: { utilPercent: number | null } } }[];
    };
    assert.equal(fleet.collectors[0]?.link, "online");
    assert.equal(fleet.collectors[0]?.payload.cpu.percent, null);
    assert.equal(fleet.collectors[0]?.payload.cpu.tempC, null);
    assert.equal(fleet.collectors[0]?.payload.gpu.utilPercent, 12);
  });

  it("marks a silent collector disconnected and keeps the last sample stale", async () => {
    const row = host.db.prepare("select id from collectors limit 1").get() as { id: string };
    host.db.prepare("update collectors set last_heartbeat_at = ? where id = ?").run(Date.now() - 120_000, row.id);
    host.db.prepare("update telemetry set collected_at = ? where collector_id = ?").run(Date.now() - 11 * 60_000, row.id);
    const session = await api(host, "/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "operator@localhost", password: "correct-horse" }),
    });
    const fleet = (await (await api(host, "/api/v1/fleet", { cookie: cookieFrom(session) })).json()) as {
      collectors: { link: string; freshness: string; payload: { gpu: { utilPercent: number | null } } }[];
    };
    assert.equal(fleet.collectors[0]?.link, "disconnected");
    assert.equal(fleet.collectors[0]?.freshness, "stale");
    assert.equal(fleet.collectors[0]?.payload.gpu.utilPercent, 12);
  });

  it("blocks a viewer from backup and blocks preview sessions when disabled", async () => {
    const session = await api(host, "/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "operator@localhost", password: "correct-horse" }),
    });
    const cookie = cookieFrom(session);
    const viewer = await api(host, "/api/v1/admin/viewers", {
      method: "POST",
      cookie,
      body: JSON.stringify({ email: "wall@localhost", password: "viewer-password" }),
    });
    assert.equal(viewer.status, 200);
    const viewerSession = await api(host, "/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "wall@localhost", password: "viewer-password" }),
    });
    const backup = await api(host, "/api/v1/admin/backup", { cookie: cookieFrom(viewerSession) });
    assert.equal(backup.status, 403);
    const preview = await api(host, "/api/v1/auth/preview", { method: "POST", body: "{}" });
    assert.equal(preview.status, 404);
  });

  it("restores a backup and drops an expired session", async () => {
    const session = await api(host, "/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "operator@localhost", password: "correct-horse" }),
    });
    const cookie = cookieFrom(session);
    const backup = await api(host, "/api/v1/admin/backup", { cookie });
    assert.equal(backup.status, 200);
    const bytes = Buffer.from(await backup.arrayBuffer());
    const before = (await (await api(host, "/api/v1/state", { cookie })).json()) as {
      revision: number;
      document: Record<string, unknown>;
    };
    const changed = await api(host, "/api/v1/state", {
      method: "PUT",
      cookie,
      body: JSON.stringify({
        baseRevision: before.revision,
        document: { ...before.document, operatorName: "Changed" },
      }),
    });
    assert.equal(changed.status, 200);
    const restored = await api(host, "/api/v1/admin/restore", {
      method: "POST",
      cookie,
      headers: { "x-mc-confirm": "RESTORE", "content-type": "application/octet-stream" },
      body: bytes,
    });
    assert.equal(restored.status, 200);
    const afterLogin = await api(host, "/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "operator@localhost", password: "correct-horse" }),
    });
    const after = (await (await api(host, "/api/v1/state", { cookie: cookieFrom(afterLogin) })).json()) as {
      document: { operatorName: string };
    };
    assert.equal(after.document.operatorName, "Ada");
    host.db.prepare("update sessions set expires_at = ?").run(Date.now() - 1000);
    const expired = await api(host, "/api/v1/state", { cookie: cookieFrom(afterLogin) });
    assert.equal(expired.status, 401);
  });
});

describe("telemetry normalisation", () => {
  it("does not invent gpu or docker readings", () => {
    const sample = normalizeTelemetry({
      cpu: { percent: 4 },
      gpu: null,
      docker: null,
      storage: null,
    });
    assert.ok(sample);
    assert.equal(sample?.gpu, null);
    assert.equal(sample?.docker, null);
    assert.equal(sample?.storage, null);
    assert.equal(sample?.cpu.tempC, null);
    assert.equal(linkState(null, 1_000, 90_000), "never");
    assert.equal(linkState(1_000, 1_000 + 120_000, 90_000), "disconnected");
    assert.equal(readingFreshness(null, 1), "none");
  });
});

describe("deployment safeguards", () => {
  let dir = "";
  let host: MissionHost;

  function fixture(patch: Partial<HostConfig> = {}) {
    dir = mkdtempSync(join(tmpdir(), "mc-audit-"));
    host = createMissionHost(config(dir, patch));
  }

  afterEach(() => {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const credentials = JSON.stringify({ email: "operator@localhost", password: "correct-horse" });
  async function signIn() {
    return api(host, "/api/v1/auth/login", { method: "POST", body: credentials });
  }

  it("rejects foreign origins and applies Secure from the configured origin", async () => {
    fixture({ publicOrigin: "https://mission.test" });
    for (const headers of [
      { authorization: "Bearer fixture" },
      { "x-mc-request": "1", origin: "https://foreign.test" },
    ]) {
      const response = await host.handle(new Request("http://127.0.0.1/api/v1/auth/login", {
        method: "POST",
        headers: new Headers(Object.entries(headers)),
        body: credentials,
      }));
      assert.equal(response.status, 403);
    }
    const good = await api(host, "/api/v1/auth/login", {
      method: "POST",
      headers: { origin: "https://mission.test", "x-forwarded-proto": "http" },
      body: credentials,
    });
    assert.equal(good.status, 200);
    assert.match(good.headers.get("set-cookie") ?? "", /; Secure$/);
    assert.equal((await api(host, "/api/v1/state", { cookie: "mc_session=%" })).status, 401);
    const initial = await (await api(host, "/api/v1/state", { cookie: cookieFrom(good) })).json();
    assert.equal(initial.revision, 0);
    assert.equal(initial.unchanged, false);
    assert.ok(initial.document);
  });

  it("limits logins independently of caller-supplied forwarded headers", async () => {
    fixture();
    for (let attempt = 0; attempt < 9; attempt += 1) {
      const response = await api(host, "/api/v1/auth/login", {
        method: "POST",
        headers: { "x-forwarded-for": `192.0.2.${attempt + 1}` },
        body: JSON.stringify({ email: "operator@localhost", password: "incorrect" }),
      });
      assert.equal(response.status, attempt < 8 ? 401 : 429);
    }
  });

  it("rejects oversized streamed JSON and missing credentials without throwing", async () => {
    fixture();
    const response = await api(host, "/api/v1/auth/login", { method: "POST", body: " ".repeat(33_000) });
    assert.equal(response.status, 413);
    const malformed = await api(host, "/api/v1/auth/login", { method: "POST", body: "null" });
    assert.equal(malformed.status, 400);
  });

  async function enroll(cookie: string) {
    const response = await api(host, "/api/v1/collectors", {
      method: "POST",
      cookie,
      body: JSON.stringify({ name: "Fixture", platform: "ubuntu" }),
    });
    assert.equal(response.status, 200);
    return response.json() as Promise<{ token: string; id: string }>;
  }

  it("bounds collector history and reuses SQLite pages during fixed-size churn", async () => {
    fixture();
    const cookie = cookieFrom(await signIn());
    const collector = await enroll(cookie);
    const post = () => api(host, "/api/v1/telemetry", {
      method: "POST",
      headers: { authorization: `Bearer ${collector.token}` },
      body: JSON.stringify({ collectedAt: Number.MAX_SAFE_INTEGER, cpu: { percent: 40 }, errors: ["a".repeat(190)] }),
    });
    assert.equal((await post()).status, 200);
    assert.equal((await post()).status, 429);
    const sample = host.db.prepare("select collected_at, received_at from telemetry").get();
    assert.equal(sample?.collected_at, sample?.received_at);
    const resetHeartbeat = host.db.prepare("update collectors set last_heartbeat_at = null where id = ?");
    // The inactive extension allocates empty root pages for its tables and indexes. Keep the
    // original page budget for the legacy test workload after accounting for these.
    const emptyHardwareRoots = Number(host.db.prepare(
      "select count(*) as n from sqlite_schema where name like 'hardware\\_%' escape '\\' and rootpage>0",
    ).get()?.n);
    assert.equal(emptyHardwareRoots, 11); // 7 tables and 4 indexes
    // Local AI allocates five tables, their indexes and two primary-key autoindexes, all inactive here.
    const emptyAiRoots = Number(host.db.prepare(
      "select count(*) as n from sqlite_schema where (name like 'ai\\_%' escape '\\' or name like 'sqlite\\_autoindex\\_ai\\_%' escape '\\') and rootpage>0",
    ).get()?.n);
    assert.equal(emptyAiRoots, 10);
    // More schema definitions push sqlite_schema onto further pages. That is a one-time fixed cost of the
    // module, not telemetry growth, so it is accounted for here rather than loosening the churn bound.
    // Agent orchestration adds 13 tables, 3 indexes and their autoindexes, again inactive here.
    const emptyAgentRoots = Number(host.db.prepare(
      "select count(*) as n from sqlite_schema where (name like 'agent\\_%' escape '\\' or name='agents' or name like 'sqlite\\_autoindex\\_agent%' escape '\\') and rootpage>0",
    ).get()?.n);
    assert.ok(emptyAgentRoots >= 16, String(emptyAgentRoots));
    const emptyBusinessRoots = Number(host.db.prepare(
      "select count(*) as n from sqlite_schema where (name like 'business\\_%' escape '\\' or name like 'sqlite\\_autoindex\\_business%' escape '\\') and rootpage>0",
    ).get()?.n);
    assert.ok(emptyBusinessRoots >= 5, String(emptyBusinessRoots));
    const emptyResilienceRoots = Number(host.db.prepare(
      "select count(*) as n from sqlite_schema where (name like 'resilience\\_%' escape '\\' or name like 'sqlite\\_autoindex\\_resilience%' escape '\\') and rootpage>0",
    ).get()?.n);
    assert.ok(emptyResilienceRoots >= 5, String(emptyResilienceRoots));
    const emptyCommissioningRoots = Number(host.db.prepare("select count(*) as n from sqlite_schema where (name='commissioning_records' or name like 'sqlite\\_autoindex\\_commissioning\\_records%' escape '\\') and rootpage>0").get()?.n);
    assert.equal(emptyCommissioningRoots, 2);
    const emptyBusinessLiveRoots = Number(host.db.prepare("select count(*) as n from sqlite_schema where (name='business_live' or name='business_snapshots' or name like 'sqlite\\_autoindex\\_business\\_live%' escape '\\' or name like 'sqlite\\_autoindex\\_business\\_snapshots%' escape '\\') and rootpage>0").get()?.n);
    assert.equal(emptyBusinessLiveRoots, 4);
    const emptyWorkflowRoots = Number(host.db.prepare("select count(*) as n from sqlite_schema where (name like 'agent\\_actions%' escape '\\') and rootpage>0").get()?.n);
    assert.equal(emptyWorkflowRoots, 2);
    const emptyCommissioningSeqRoots = Number(host.db.prepare("select count(*) as n from sqlite_schema where (name like 'commissioning\\_events%' escape '\\' or name like 'commissioning\\_signoffs%' escape '\\' or name like 'sqlite\\_autoindex\\_commissioning\\_signoffs%' escape '\\') and rootpage>0").get()?.n);
    assert.equal(emptyCommissioningSeqRoots, 4);
    // The desktop worker (v1.6) adds 5 tables, 2 indexes and their autoindexes, inactive here.
    const emptyWorkerRoots = Number(host.db.prepare("select count(*) as n from sqlite_schema where (name='workers' or name like 'worker\\_%' escape '\\' or name like 'sqlite\\_autoindex\\_worker%' escape '\\') and rootpage>0").get()?.n);
    assert.ok(emptyWorkerRoots >= 7, String(emptyWorkerRoots));
    // The AI workspace (0018) adds its tables, indexes, autoindexes and the full-text index's shadow tables, all empty here.
    const emptyWorkspaceRoots = Number(host.db.prepare("select count(*) as n from sqlite_schema where (name like 'ws\\_%' escape '\\' or name like 'sqlite\\_autoindex\\_ws\\_%' escape '\\') and rootpage>0").get()?.n);
    assert.ok(emptyWorkspaceRoots >= 14, String(emptyWorkspaceRoots));
    // Sys's monitoring (0023) and Windows security (0024) each add a table and two indexes, empty here.
    const emptySysRoots = Number(host.db.prepare("select count(*) as n from sqlite_schema where (name like 'monitoring\\_observations%' escape '\\' or name like 'windows\\_security%' escape '\\') and rootpage>0").get()?.n);
    assert.equal(emptySysRoots, 6);
    // Sys's incidents (0029) add their tables, indexes and autoindexes, plus one index on worker_logs, all empty here.
    const emptySysIncidentRoots = Number(host.db.prepare("select count(*) as n from sqlite_schema where (name like 'sys\\_%' escape '\\' or name like 'sqlite\\_autoindex\\_sys\\_%' escape '\\' or name='worker_logs_at') and rootpage>0").get()?.n);
    assert.ok(emptySysIncidentRoots >= 19, String(emptySysIncidentRoots));
    // Sys's 0029 definitions are about 4 KB of schema text, one more sqlite_schema page with RC3's (measured: 4,083 bytes,
    // 16 schema pages in all). A fixed cost of the schema, so it is counted here and the churn bound stays as it was.
    // Ozo's updates and briefing tables (0038) are empty here too: one root page per table and index.
    const emptyOzoRoots = Number(host.db.prepare("select count(*) as n from sqlite_schema where (name like 'ozo\\_%' escape '\\' or name like 'sqlite\\_autoindex\\_ozo\\_%' escape '\\') and rootpage>0").get()?.n);
    assert.ok(emptyOzoRoots >= 4, String(emptyOzoRoots));
    // Viewer devices (0031) and companion credentials (0045) add two tables with primary-key autoindexes, empty here, and
    // the one-row host identity table.
    const emptyViewerRoots = Number(host.db.prepare("select count(*) as n from sqlite_schema where (name in ('viewer_devices', 'companion_credentials', 'host_identity') or name like 'sqlite\\_autoindex\\_viewer\\_devices%' escape '\\' or name like 'sqlite\\_autoindex\\_companion\\_credentials%' escape '\\') and rootpage>0").get()?.n);
    assert.equal(emptyViewerRoots, 5);
    // The time machine adds 23 empty indexes (migration 0048); each takes one empty root page.
    const emptyTimelineRoots = Number(host.db.prepare("select count(*) as n from sqlite_schema where name like 'timeline\\_%' escape '\\' and rootpage>0").get()?.n);
    assert.equal(emptyTimelineRoots, 23);
    const schemaSpill = 4;
    for (const table of ["hardware_samples", "hardware_hourly", "hardware_state", "hardware_buckets", "hardware_epochs", "hardware_events"])
      assert.equal(host.db.prepare(`select count(*) as n from ${table}`).get()?.n, 0, table);
    assert.deepEqual({ ...host.db.prepare("select raw_count,raw_bytes,hourly_rows from hardware_meta").get() },
      { raw_count: 0, raw_bytes: 0, hourly_rows: 0 });
    const pages = () => Number(host.db.prepare("pragma page_count").get()?.page_count) - emptyTimelineRoots - emptyHardwareRoots - emptyAiRoots - emptyAgentRoots - emptyBusinessRoots - emptyResilienceRoots - emptyCommissioningRoots - emptyBusinessLiveRoots - emptyWorkflowRoots - emptyCommissioningSeqRoots - emptyWorkerRoots - emptyWorkspaceRoots - emptySysRoots - emptySysIncidentRoots - emptyOzoRoots - emptyViewerRoots - schemaSpill;
    for (let i = 0; i < 500; i += 1) {
      resetHeartbeat.run(collector.id);
      assert.equal((await post()).status, 200);
      if (i === 249) assert.ok(pages() < 100);
    }
    assert.equal(host.db.prepare("select count(*) as count from telemetry").get()?.count, 200);
    assert.ok(pages() < 100);
  });

  it("verifies WAL snapshots and restores profile data without reviving credentials", async () => {
    fixture();
    const cookie = cookieFrom(await signIn());
    const collector = await enroll(cookie);
    const sample = await api(host, "/api/v1/telemetry", {
      method: "POST",
      headers: { authorization: `Bearer ${collector.token}` },
      body: JSON.stringify({ cpu: { percent: 7 } }),
    });
    assert.equal(sample.status, 200);
    const backup = await api(host, "/api/v1/admin/backup", { cookie });
    assert.equal(backup.status, 200);
    const bytes = await backup.arrayBuffer();
    const snapshot = join(dir, "test-backup.sqlite");
    writeFileSync(snapshot, new Uint8Array(bytes));
    const check = new DatabaseSync(snapshot, { readOnly: true });
    try {
      assert.equal(check.prepare("pragma integrity_check").get()?.integrity_check, "ok");
      assert.equal(check.prepare("select count(*) as count from telemetry").get()?.count, 1);
    } finally {
      check.close();
    }
    const revoked = await api(host, "/api/v1/collectors/revoke", {
      method: "POST",
      cookie,
      body: JSON.stringify({ id: collector.id }),
    });
    assert.equal(revoked.status, 200);
    const restore = (body: ArrayBuffer | string) => api(host, "/api/v1/admin/restore", {
      method: "POST",
      headers: { "x-mc-confirm": "RESTORE" },
      cookie,
      body,
    });
    assert.equal((await restore("SQLite format 3\0corrupt")).status, 400);
    assert.equal((await api(host, "/api/v1/state", { cookie })).status, 200);
    // Record the real chmod and identify the file across the staging rename.
    const chmod = fs.chmodSync;
    const modes = new Map<bigint, fs.Mode>();
    fs.chmodSync = (path, mode) => {
      chmod(path, mode);
      modes.set(statSync(path, { bigint: true }).ino, mode);
    };
    syncBuiltinESMExports();
    try {
      assert.equal((await restore(bytes)).status, 200);
    } finally {
      fs.chmodSync = chmod;
      syncBuiltinESMExports();
    }
    assert.equal((await api(host, "/api/v1/state", { cookie })).status, 401);
    assert.equal((await api(host, "/api/v1/heartbeat", {
      method: "POST",
      headers: { authorization: `Bearer ${collector.token}` },
    })).status, 403);
    const previous = join(dir, "pre-restore.sqlite");
    assert.equal(modes.get(statSync(previous, { bigint: true }).ino), 0o600);
    if (process.platform !== "win32") assert.equal(statSync(previous).mode & 0o777, 0o600);
    const previousDb = new DatabaseSync(previous, { readOnly: true });
    try {
      assert.equal(previousDb.prepare("pragma integrity_check").get()?.integrity_check, "ok");
      assert.ok(previousDb.prepare("select revoked_at from collectors where id = ?").get(collector.id)?.revoked_at);
    } finally {
      previousDb.close();
    }
  });
});
