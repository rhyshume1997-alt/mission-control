import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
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
    staleAfterMs: 10 * 60 * 1000,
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
