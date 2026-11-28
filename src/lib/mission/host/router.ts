import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sanitizeDocument } from "../snapshot.ts";
import {
  authenticate,
  clearLoginFailures,
  createUser,
  destroySession,
  ensureOperator,
  ensurePreviewUser,
  loginAllowed,
  openSession,
  recordLoginFailure,
  sessionFromToken,
  writeAudit,
  type SessionUser,
} from "./auth.ts";
import { clearSessionCookie, hashToken, newToken, readCookie, sessionCookie } from "./crypto.ts";
import { loadConfig, type HostConfig } from "./config.ts";
import { integrityOk, openDatabase, replaceDatabaseFile, writeBackupFile } from "./db.ts";
import { readState, writeState } from "./state.ts";
import { linkState, normalizeTelemetry, parseCollectedAt, readingFreshness } from "./telemetry.ts";

const COOKIE = "mc_session";
const REQUEST_HEADER = "x-mc-request";

type Ctx = { db: DatabaseSync; config: HostConfig };

export type MissionHost = Ctx & {
  handle: (request: Request) => Promise<Response>;
  close: () => void;
};

export function createMissionHost(config: HostConfig = loadConfig()): MissionHost {
  const ctx: Ctx = { db: openDatabase(config), config };
  ensureOperator(ctx.db, config);
  return {
    get db() {
      return ctx.db;
    },
    set db(value: DatabaseSync) {
      ctx.db = value;
    },
    config,
    handle: (request) => dispatch(ctx, request),
    close: () => ctx.db.close(),
  };
}

let singleton: MissionHost | null = null;

export function getMissionHost(): MissionHost {
  singleton ??= createMissionHost();
  return singleton;
}

export function handleMissionRequest(request: Request): Promise<Response> {
  return getMissionHost().handle(request);
}

/** Test hook. Does not affect a host created with createMissionHost. */
export function resetMissionHostForTests(): void {
  singleton?.close();
  singleton = null;
}

function secureRequest(request: Request): boolean {
  const proto = request.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0]?.trim() === "https";
  return new URL(request.url).protocol === "https:";
}

function json(body: unknown, status = 200, headers?: Headers): Response {
  const responseHeaders = headers ?? new Headers();
  responseHeaders.set("content-type", "application/json; charset=utf-8");
  responseHeaders.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim().slice(0, 80) || "local";
}

function wantsCookieMutation(request: Request): boolean {
  const method = request.method.toUpperCase();
  return method !== "GET" && method !== "HEAD";
}

function csrfOk(request: Request): boolean {
  if (!wantsCookieMutation(request)) return true;
  const auth = request.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return true;
  return request.headers.get(REQUEST_HEADER) === "1";
}

async function readJson(request: Request, max = 256_000): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > max) throw new PayloadError();
  const text = await request.text();
  if (text.length > max) throw new PayloadError();
  if (!text) return {};
  return JSON.parse(text) as unknown;
}

class PayloadError extends Error {}

function userFromRequest(ctx: Ctx, request: Request): SessionUser | null {
  return sessionFromToken(ctx.db, readCookie(request.headers.get("cookie"), COOKIE));
}

function bearer(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const [scheme, token] = header.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) return null;
  return token.trim();
}

async function dispatch(ctx: Ctx, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  if (!path.startsWith("/api/v1")) return json({ error: "not_found" }, 404);
  if (!csrfOk(request)) return json({ error: "csrf" }, 403);
  try {
    if (method === "GET" && path === "/api/v1/health") return health(ctx);
    if (method === "POST" && path === "/api/v1/auth/login") return login(ctx, request);
    if (method === "POST" && path === "/api/v1/auth/logout") return logout(ctx, request);
    if (method === "POST" && path === "/api/v1/auth/preview") return preview(ctx, request);
    if (method === "GET" && path === "/api/v1/auth/session") return session(ctx, request);
    if (method === "GET" && path === "/api/v1/state") return getState(ctx, request, url);
    if (method === "PUT" && path === "/api/v1/state") return putState(ctx, request);
    if (method === "GET" && path === "/api/v1/fleet") return fleet(ctx, request);
    if (method === "POST" && path === "/api/v1/collectors") return registerCollector(ctx, request);
    if (method === "POST" && path === "/api/v1/collectors/revoke") return revokeCollector(ctx, request);
    if (method === "POST" && path === "/api/v1/telemetry") return ingest(ctx, request, false);
    if (method === "POST" && path === "/api/v1/heartbeat") return ingest(ctx, request, true);
    if (method === "GET" && path === "/api/v1/admin/backup") return downloadBackup(ctx, request);
    if (method === "POST" && path === "/api/v1/admin/restore") return restoreBackup(ctx, request);
    if (method === "POST" && path === "/api/v1/admin/viewers") return createViewer(ctx, request);
    return json({ error: "not_found" }, 404);
  } catch (error) {
    if (error instanceof PayloadError) return json({ error: "payload_too_large" }, 413);
    if (error instanceof SyntaxError) return json({ error: "invalid_json" }, 400);
    console.error("[mission] request failed", error);
    return json({ error: "server" }, 500);
  }
}

function health(ctx: Ctx): Response {
  const users = ctx.db.prepare("select count(*) as count from users").get() as { count: number };
  return json({
    ok: true,
    configured: users.count > 0,
    previewSession: ctx.config.previewSession,
    auth: "sqlite-session",
    persistence: "sqlite",
  });
}

function attachSession(request: Request, token: string, config: HostConfig): Headers {
  const headers = new Headers();
  headers.append(
    "set-cookie",
    sessionCookie(token, Math.floor(config.sessionMs / 1000), secureRequest(request)),
  );
  return headers;
}

async function login(ctx: Ctx, request: Request): Promise<Response> {
  const body = (await readJson(request)) as { email?: unknown; password?: unknown };
  const email = typeof body.email === "string" ? body.email : "";
  const password = typeof body.password === "string" ? body.password : "";
  const bucket = `${email.trim().toLowerCase()}|${clientIp(request)}`;
  if (!loginAllowed(bucket)) return json({ error: "rate_limited" }, 429);
  const result = authenticate(ctx.db, email, password);
  if (!result.ok) {
    recordLoginFailure(bucket);
    writeAudit(ctx.db, email.trim().toLowerCase().slice(0, 120) || "unknown", "Sign-in failed", "Rejected");
    return json({ error: "unauthorized" }, 401);
  }
  clearLoginFailures(bucket);
  const opened = openSession(ctx.db, result.user.id, ctx.config.sessionMs, request.headers.get("user-agent") ?? "");
  writeAudit(ctx.db, result.user.email, "Sign-in", result.user.role);
  return json(
    {
      email: result.user.email,
      role: result.user.role,
      expiresAt: opened.expiresAt,
      preview: false,
    },
    200,
    attachSession(request, opened.token, ctx.config),
  );
}

function preview(ctx: Ctx, request: Request): Response {
  if (!ctx.config.previewSession) return json({ error: "not_found" }, 404);
  const user = ensurePreviewUser(ctx.db);
  const opened = openSession(ctx.db, user.id, ctx.config.sessionMs, request.headers.get("user-agent") ?? "");
  writeAudit(ctx.db, user.email, "Preview session", "Sandbox only");
  return json(
    {
      email: user.email,
      role: user.role,
      expiresAt: opened.expiresAt,
      preview: true,
    },
    200,
    attachSession(request, opened.token, ctx.config),
  );
}

function logout(ctx: Ctx, request: Request): Response {
  const user = userFromRequest(ctx, request);
  if (user) {
    destroySession(ctx.db, user.sessionId);
    writeAudit(ctx.db, user.email, "Sign-out", "Session ended");
  }
  const headers = new Headers();
  headers.append("set-cookie", clearSessionCookie(secureRequest(request)));
  return json({ ok: true }, 200, headers);
}

function session(ctx: Ctx, request: Request): Response {
  const user = userFromRequest(ctx, request);
  if (!user) return json({ authenticated: false });
  return json({
    authenticated: true,
    email: user.email,
    role: user.role,
    expiresAt: user.expiresAt,
    preview: user.preview,
  });
}

function requireUser(ctx: Ctx, request: Request): SessionUser | Response {
  const user = userFromRequest(ctx, request);
  if (!user) return json({ error: "unauthorized" }, 401);
  return user;
}

function isResponse(value: SessionUser | Response): value is Response {
  return value instanceof Response;
}

function getState(ctx: Ctx, request: Request, url: URL): Response {
  const user = requireUser(ctx, request);
  if (isResponse(user)) return user;
  const state = readState(ctx.db);
  const since = Number(url.searchParams.get("ifRevision") ?? "");
  if (Number.isFinite(since) && since === state.revision) {
    return json({ revision: state.revision, unchanged: true });
  }
  return json({ revision: state.revision, document: state.document, unchanged: false });
}

async function putState(ctx: Ctx, request: Request): Promise<Response> {
  const user = requireUser(ctx, request);
  if (isResponse(user)) return user;
  if (user.role !== "operator") return json({ error: "forbidden" }, 403);
  const body = (await readJson(request, 512_000)) as { baseRevision?: unknown; document?: unknown };
  const baseRevision = typeof body.baseRevision === "number" ? body.baseRevision : -1;
  const document = sanitizeDocument(body.document);
  const result = writeState(ctx.db, baseRevision, document);
  if (!result.ok) {
    return json({ error: "conflict", revision: result.revision, document: result.document }, 409);
  }
  return json({ revision: result.revision });
}

function fleet(ctx: Ctx, request: Request): Response {
  const user = requireUser(ctx, request);
  if (isResponse(user)) return user;
  const now = Date.now();
  const collectors = ctx.db
    .prepare(
      `select id, name, platform, inventory_id, interval_sec, created_at, last_heartbeat_at, revoked_at
       from collectors order by created_at asc`,
    )
    .all() as {
    id: string;
    name: string;
    platform: string;
    inventory_id: string;
    interval_sec: number;
    created_at: number;
    last_heartbeat_at: number | null;
    revoked_at: number | null;
  }[];
  const latest = ctx.db.prepare(
    `select payload, collected_at from telemetry
     where collector_id = ? order by received_at desc limit 1`,
  );
  const history = ctx.db.prepare(
    `select collected_at, payload from telemetry
     where collector_id = ? order by received_at desc limit 24`,
  );
  return json({
    now,
    collectors: collectors.map((row) => {
      const sample = latest.get(row.id) as { payload: string; collected_at: number } | undefined;
      let payload: unknown = null;
      if (sample) {
        try {
          payload = JSON.parse(sample.payload);
        } catch {
          payload = null;
        }
      }
      const points = (history.all(row.id) as { collected_at: number; payload: string }[])
        .map((point) => {
          let cpu: number | null = null;
          try {
            const parsed = JSON.parse(point.payload) as { cpu?: { percent?: number | null } };
            cpu = typeof parsed.cpu?.percent === "number" ? parsed.cpu.percent : null;
          } catch {
            cpu = null;
          }
          return { at: point.collected_at, cpu };
        })
        .filter((point) => point.cpu != null)
        .reverse();
      const offlineAfterMs = Math.max(15_000, row.interval_sec * 3 * 1000);
      return {
        id: row.id,
        name: row.name,
        platform: row.platform,
        inventoryId: row.inventory_id,
        intervalSec: row.interval_sec,
        revoked: row.revoked_at != null,
        lastHeartbeatAt: row.last_heartbeat_at,
        collectedAt: sample?.collected_at ?? null,
        link: row.revoked_at != null ? "disconnected" : linkState(row.last_heartbeat_at, now, offlineAfterMs),
        freshness: readingFreshness(sample?.collected_at ?? null, now),
        payload,
        cpuHistory: points,
      };
    }),
  });
}

async function registerCollector(ctx: Ctx, request: Request): Promise<Response> {
  const user = requireUser(ctx, request);
  if (isResponse(user)) return user;
  if (user.role !== "operator") return json({ error: "forbidden" }, 403);
  const body = (await readJson(request)) as {
    name?: unknown;
    platform?: unknown;
    inventoryId?: unknown;
    intervalSec?: unknown;
  };
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
  const platform = body.platform === "windows" || body.platform === "ubuntu" ? body.platform : null;
  const interval = typeof body.intervalSec === "number" ? Math.round(body.intervalSec) : 30;
  if (!name || !platform) return json({ error: "invalid" }, 400);
  if (interval < 5 || interval > 300) return json({ error: "invalid_interval" }, 400);
  const inventoryId = typeof body.inventoryId === "string" ? body.inventoryId.trim().slice(0, 80) : "";
  const id = crypto.randomUUID();
  const token = newToken();
  ctx.db
    .prepare(
      `insert into collectors
        (id, name, platform, inventory_id, token_hash, interval_sec, created_at, created_by, last_heartbeat_at, revoked_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, null, null)`,
    )
    .run(id, name, platform, inventoryId, hashToken(token), interval, Date.now(), user.email);
  writeAudit(ctx.db, user.email, "Collector registered", `${platform} ${name}`);
  return json({ id, token, intervalSec: interval, inventoryId });
}

async function revokeCollector(ctx: Ctx, request: Request): Promise<Response> {
  const user = requireUser(ctx, request);
  if (isResponse(user)) return user;
  if (user.role !== "operator") return json({ error: "forbidden" }, 403);
  const body = (await readJson(request)) as { id?: unknown };
  if (typeof body.id !== "string") return json({ error: "invalid" }, 400);
  const result = ctx.db
    .prepare("update collectors set revoked_at = ? where id = ? and revoked_at is null")
    .run(Date.now(), body.id);
  if (result.changes === 0) return json({ error: "not_found" }, 404);
  writeAudit(ctx.db, user.email, "Collector revoked", body.id);
  return json({ ok: true });
}

function collectorFromBearer(ctx: Ctx, request: Request): { id: string; revoked_at: number | null } | null {
  const token = bearer(request);
  if (!token) return null;
  return (
    (ctx.db.prepare("select id, revoked_at from collectors where token_hash = ?").get(hashToken(token)) as
      | { id: string; revoked_at: number | null }
      | undefined) ?? null
  );
}

async function ingest(ctx: Ctx, request: Request, heartbeatOnly: boolean): Promise<Response> {
  const collector = collectorFromBearer(ctx, request);
  if (!collector) return json({ error: "unauthorized" }, 401);
  if (collector.revoked_at != null) return json({ error: "revoked" }, 403);
  const now = Date.now();
  ctx.db.prepare("update collectors set last_heartbeat_at = ? where id = ?").run(now, collector.id);
  if (heartbeatOnly) {
    return json({ ok: true, stored: false });
  }
  const body = await readJson(request);
  const normalized = normalizeTelemetry(body);
  if (!normalized) return json({ error: "invalid" }, 400);
  const collectedAt = parseCollectedAt(body, now);
  ctx.db
    .prepare(
      "insert into telemetry (collector_id, received_at, collected_at, payload) values (?, ?, ?, ?)",
    )
    .run(collector.id, now, collectedAt, JSON.stringify(normalized));
  ctx.db
    .prepare(
      `delete from telemetry where collector_id = ? and id not in (
         select id from telemetry where collector_id = ? order by received_at desc limit 200
       )`,
    )
    .run(collector.id, collector.id);
  return json({ ok: true, stored: true, errors: normalized.errors });
}

async function downloadBackup(ctx: Ctx, request: Request): Promise<Response> {
  const user = requireUser(ctx, request);
  if (isResponse(user)) return user;
  if (user.role !== "operator") return json({ error: "forbidden" }, 403);
  const dir = mkdtempSync(join(tmpdir(), "mc-backup-"));
  const file = join(dir, "mission.sqlite");
  try {
    await writeBackupFile(ctx.db, file);
    const bytes = readFileSync(file);
    writeAudit(ctx.db, user.email, "Backup downloaded", `${bytes.length} bytes`);
    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": "application/vnd.sqlite3",
        "content-disposition": "attachment; filename=mission-control.sqlite",
        "cache-control": "no-store",
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function restoreBackup(ctx: Ctx, request: Request): Promise<Response> {
  const user = requireUser(ctx, request);
  if (isResponse(user)) return user;
  if (user.role !== "operator") return json({ error: "forbidden" }, 403);
  if (request.headers.get("x-mc-confirm") !== "RESTORE") return json({ error: "confirm" }, 400);
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > 32_000_000) return json({ error: "payload_too_large" }, 413);
  const bytes = Buffer.from(await request.arrayBuffer());
  if (bytes.length < 16 || bytes.length > 32_000_000) return json({ error: "invalid" }, 400);
  const dir = mkdtempSync(join(tmpdir(), "mc-restore-"));
  const incoming = join(dir, "incoming.sqlite");
  try {
    writeFileSync(incoming, bytes);
    const probe = new DatabaseSync(incoming, { readOnly: true });
    let ok = false;
    try {
      ok = integrityOk(probe);
      const migrated = probe.prepare("select name from schema_migrations where name = ?").get("0001_init.sql");
      ok = ok && !!migrated;
    } finally {
      probe.close();
    }
    if (!ok) return json({ error: "invalid_database" }, 400);
    ctx.db.close();
    replaceDatabaseFile(ctx.config, incoming);
    ctx.db = openDatabase(ctx.config);
    writeAudit(ctx.db, user.email, "Database restored", "Operator confirmed RESTORE");
    return json({ ok: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function createViewer(ctx: Ctx, request: Request): Promise<Response> {
  const user = requireUser(ctx, request);
  if (isResponse(user)) return user;
  if (user.role !== "operator") return json({ error: "forbidden" }, 403);
  const body = (await readJson(request)) as { email?: unknown; password?: unknown };
  if (typeof body.email !== "string" || typeof body.password !== "string") {
    return json({ error: "invalid" }, 400);
  }
  const created = createUser(ctx.db, body.email, body.password, "viewer");
  if (!created.ok) return json({ error: created.error }, 400);
  writeAudit(ctx.db, user.email, "Viewer created", body.email.trim().toLowerCase());
  return json({ id: created.id, role: "viewer" });
}
