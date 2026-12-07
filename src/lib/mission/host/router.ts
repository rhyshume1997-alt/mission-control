import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { sanitizeDocument } from "../snapshot.ts";
import {
  authenticate,
  createLoginLimiter,
  createUser,
  destroySession,
  ensureOperator,
  ensurePreviewUser,
  openSession,
  sessionFromToken,
  writeAudit,
  type SessionUser,
} from "./auth.ts";
import { clearSessionCookie, hashToken, newToken, readCookie, sessionCookie } from "./crypto.ts";
import { loadConfig, type HostConfig } from "./config.ts";
import { openDatabase, restoreData, writeBackupFile } from "./db.ts";
import { readState, writeState } from "./state.ts";
import { linkState, normalizeTelemetry, parseCollectedAt, readingFreshness } from "./telemetry.ts";
import { ingestMonitoring, latestMonitoring } from "./monitoring-store.ts";
import { ingestWindowsSecurity, latestWindowsSecurity } from "./windows-security-store.ts";

import { createPlatform } from "./platform-router.ts";
import { hardwareDevices, hardwareHistory, ingestHardware, type HardwareOutcome, type HistoryQuery } from "./hardware.ts";
import { metrics } from "../hardware.ts";
import { hardwareDemo } from "../hardware-demo.ts";
import { memoryEvidence } from "../ai/explain.ts";
import { currentObservation } from "../hardware-explain.ts";
import { createCommissioning, noteDevice, type HardwareView } from "./commissioning-router.ts";
import { createNetwork } from "./network-router.ts";
import { createAi } from "./ai-router.ts";
import { createAgents } from "./agents-router.ts";
import { createWorkerRouter, workerAuthPaths } from "./worker-router.ts";
import { createWorkerStore } from "./worker-store.ts";
import { createInferenceLease, type InferenceLease } from "./inference-lease.ts";
import { createBusiness } from "./business-router.ts";
import { createResilience } from "./resilience-router.ts";
import { createRelease } from "./release-router.ts";
import { createOzo, type OzoOptions } from "./ozo-router.ts";
import { pressureReason } from "../ozo/pressure.ts";
import { configuredOllama } from "./ozo-provider.ts";
import { createWorkspace } from "./workspace-router.ts";
import { createViewerDevices } from "./viewer-devices.ts";
import { companionActor, createCompanionCredentials, companionScopes } from "./companion-credentials.ts";
import { companionApprovals, decideForCompanion } from "./companion-approvals.ts";
import { officeState, type OfficeSnapshot } from "../characters/office-state.ts";
import { companionFeed } from "../characters/companion-view.ts";
import { anthropicAdapter, anthropicPrices, loopbackOllama, ollamaAdapter } from "./workspace-adapters.ts";

const COOKIE = "mc_session";
const REQUEST_HEADER = "x-mc-request";

type Ctx = { db: DatabaseSync; config: HostConfig; allowLogin: ReturnType<typeof createLoginLimiter>; backupRunning: boolean; platform: ReturnType<typeof createPlatform>; ozo: ReturnType<typeof createOzo>; network: ReturnType<typeof createNetwork>; ai: ReturnType<typeof createAi>; agents: ReturnType<typeof createAgents>; business: ReturnType<typeof createBusiness>; resilience: ReturnType<typeof createResilience>; release: ReturnType<typeof createRelease>; commissioning: ReturnType<typeof createCommissioning>; inference: InferenceLease; workers: ReturnType<typeof createWorkerRouter>; workerStore: ReturnType<typeof createWorkerStore>; workspace: ReturnType<typeof createWorkspace>; viewerDevices: ReturnType<typeof createViewerDevices>; companion: ReturnType<typeof createCompanionCredentials> };

export type MissionHost = Pick<Ctx, "db" | "config" | "inference"> & {
  handle: (request: Request) => Promise<Response>;
  close: () => void;
};

export function createMissionHost(config: HostConfig = loadConfig(), ozoOptions: OzoOptions = {}): MissionHost {
  const db = openDatabase(config);
  /** One local-inference lease per host, shared by Ozo and every agent. */
  const inference = createInferenceLease(config.now);
  let platform: ReturnType<typeof createPlatform>;
  let ozo: ReturnType<typeof createOzo>;
  let network: ReturnType<typeof createNetwork>;
  let ai: ReturnType<typeof createAi>;
  let agents: ReturnType<typeof createAgents>;
  let business: ReturnType<typeof createBusiness>;
  let resilience: ReturnType<typeof createResilience>;
  let release: ReturnType<typeof createRelease>;
  let commissioning: ReturnType<typeof createCommissioning>;
  let workers: ReturnType<typeof createWorkerRouter>;
  let workerStore: ReturnType<typeof createWorkerStore> | undefined;
  let workerSweep: ReturnType<typeof setInterval> | null = null;
  let workspace: ReturnType<typeof createWorkspace>;
  try {
    ensureOperator(db, config);
    platform = createPlatform(db, config.dataDir, config.platformSimulation === true);
    ozo = createOzo(db, config.dataDir, {
      inference,
      /** Unload Ozo's warm model at once when a current desktop sample shows memory pressure. Called later, never during setup. */
      pressure: () => {
        if (config.platformSimulation === true || config.previewSession) return null;
        try {
          return pressureReason(hardwareView().memory, config.now?.() ?? Date.now());
        } catch {
          return null;
        }
      },
      /** Agent activity for Ozo to summarise. Read-only; the agents host is created below and read only when asked. */
      agentActivity: () => (agents ? agents.activity() : null),
      ...ozoOptions,
    });
    network = createNetwork(db, config.dataDir, config.platformSimulation === true);
    ai = createAi(db, {
      runtimeLive: config.aiRuntimeLive === true && config.platformSimulation !== true && !config.previewSession,
      actionsLive: config.aiActionsLive === true && config.platformSimulation !== true && !config.previewSession,
      transport: config.aiTransport,
      clock: config.now,
    });
    const production = config.platformSimulation !== true && !config.previewSession;
    /**
     * Same-sample dedicated VRAM and RAM from a current, authorised hardware observation. If several devices report VRAM and none is
     * named in MC_AI_HARDWARE_DEVICE, the answer is ambiguous and evidence is withheld.
     */
    const hardwareView = (): HardwareView => {
      const now = config.now?.() ?? Date.now();
      if (config.agentsMemory) return { memory: config.agentsMemory(), ambiguous: false, readings: [] };
      const named = process.env.MC_AI_HARDWARE_DEVICE;
      const current = hardwareDevices(db, (id) => hardwareAllowed(ctx, id), now, undefined, config.hardwareLimits).filter((d) => d.state === "current");
      const found = current.map((d) => ({ d, memory: memoryEvidence(d, now) })).filter((x) => x.memory !== null && x.memory.vramTotal !== null);
      const chosen = named ? found.find((x) => x.d.id === named) : found.length === 1 ? found[0] : undefined;
      const readings = current.flatMap((d) => (currentObservation(d, now)?.sample.readings ?? []).filter((r) => typeof r.value === "number").map((r) => ({ device: String(d.id), metric: String(r.metric), resource: String(r.resource), value: Number(r.value) }))).slice(0, 60);
      return { memory: chosen?.memory ?? null, ambiguous: !named && found.length > 1, readings };
    };
    commissioning = createCommissioning(db, config, { clock: config.now, hardware: hardwareView });
    business = createBusiness(db, { clock: config.now, live: config.businessLive === true && production, secretsDir: config.integrationSecretDir ?? join(config.dataDir, "integration-secrets"), fetcher: config.businessFetcher });
    agents = createAgents(db, {
      live: config.agentsLive === true && production,
      developLive: config.execDevelop === true && production,
      inferenceLive: config.agentsLive === true && config.aiRuntimeLive === true && config.aiActionsLive === true && production,
      clock: config.now,
      transport: config.aiTransport,
      business: (business as unknown as { live: import("./business-live.ts").BusinessLive }).live,
      /**
       * Memory evidence for dispatch: the same-sample VRAM and RAM from a current, authorised hardware observation. If several
       * devices report VRAM and none is named in MC_AI_HARDWARE_DEVICE, the answer is ambiguous and evidence is withheld.
       */
      memory: () => { const m = hardwareView().memory; return m ? { ...m, source: m.source ?? "hardware" } : null; },
      inference,
      cloudLive: config.agentsCloudLive === true && config.agentsLive === true && production,
      workerLive: config.agentsWorkerLive === true && config.agentsLive === true && production,
      cloudFetcher: config.agentsCloudFetcher,
      secretsDir: config.integrationSecretDir ?? join(config.dataDir, "integration-secrets"),
      // Read-only: what enrolled workers last reported, for the capability registry. Bound late because workers start after agents.
      workerInfo: () => (workerStore ? workerStore.list().filter((w) => w.revokedAt === null).map((w) => ({ online: w.online, executors: (w.executors as { id: string; verified: boolean; models: string[] }[] | null) ?? [] })) : []),
    });
    // The scheduler and dispatcher run on their own only in a production build. Each step still needs its gate to be open.
    if (production && config.agentsTicker === true) agents.start();
    // The desktop worker pulls jobs; this host never connects out to it. Leases expire on a timer even when no worker calls in.
    workerStore = createWorkerStore(db, { queue: agents.workerQueue, clock: config.now });
    workers = createWorkerRouter(workerStore);
    workerSweep = setInterval(() => { try { workers.sweep(); } catch { /* the next sweep retries */ } }, 20_000);
    workerSweep.unref?.();
    resilience = createResilience(db, config, { clock: config.now });
    release = createRelease(db, config, { clock: config.now });
    // The AI workspace (chat, projects, memory, missions). No provider is reachable in a preview session or a simulation.
    const reachable = config.platformSimulation !== true && !config.previewSession;
    const localRuntime = ozoOptions.provider ?? (reachable && config.workspaceOllama ? loopbackOllama(config.workspaceOllama) : undefined);
    const secretsDir = config.integrationSecretDir ?? join(config.dataDir, "integration-secrets");
    workspace = createWorkspace(db, {
      secretsDir,
      prices: () => anthropicPrices,
      clock: config.now,
      executions: {
        delegate: (user, input) => agents.delegate(user, input),
        chain: (rootTaskId) => agents.chain(rootTaskId),
        cancel: (user, rootTaskId) => agents.cancelChain(user, rootTaskId),
        note: (user, rootTaskId, text) => agents.noteChain(user, rootTaskId, text),
        logs: (taskId) => workerStore?.logs(taskId, null, 2000) ?? [],
        stopped: () => agents.stopped(),
        targets: () => ({
          agentId: config.execAgent ?? null,
          repos: config.execRepos ?? [],
          develop: config.execDevelop === true,
          // Installed and runnable on an online worker. Being signed in is only known once a job runs.
          installed: [...new Set((workerStore?.list() ?? []).filter((w) => w.revokedAt === null && w.online).flatMap((w) => ((w.executors as { id: string; verified: boolean }[] | null) ?? []).filter((x) => x.verified).map((x) => x.id)))],
          // Models each verified executor offers on an online worker (OpenCode needs one: it runs a local model).
          models: Object.fromEntries((workerStore?.list() ?? []).filter((w) => w.revokedAt === null && w.online).flatMap((w) => ((w.executors as { id: string; verified: boolean; models: string[] }[] | null) ?? []).filter((x) => x.verified && x.models.length).map((x) => [x.id, x.models]))),
        }),
      },
      workers: () => workerStore ? workerStore.list().filter((w) => w.revokedAt === null).map((w) => ({ online: w.online, executors: (w.executors as { id: string; verified: boolean; models: string[] }[] | null) ?? [] })) : [],
      adapters: reachable
        ? [
            anthropicAdapter({ secretsDir, prices: () => anthropicPrices }),
            ollamaAdapter({
              provider: () => localRuntime,
              via: ozoOptions.provider ? "the private relay to your desktop" : "this computer",
              // Interactive, like Ozo, but it never interrupts a generation that is already running.
              lease: { acquire: (id) => { if (inference.busy()) return false; inference.acquireOzo(id); return true; }, release: (id) => inference.release(id) },
            }),
          ]
        : [],
    });
  } catch (error) {
    db.close();
    throw error;
  }
  const ctx: Ctx = { db, config, allowLogin: createLoginLimiter(), backupRunning: false, platform, ozo, network, ai, agents, business, resilience, release, commissioning, inference, workers, workerStore: workerStore!, workspace: workspace!, viewerDevices: createViewerDevices(db, { clock: config.now }), companion: createCompanionCredentials(db, { dataDir: config.dataDir, clock: config.now }) };
  return {
    get db() {
      return ctx.db;
    },
    config,
    inference,
    handle: (request) => dispatch(ctx, request),
    close: () => { if (workerSweep) clearInterval(workerSweep); ctx.workspace.close(); ctx.agents.stop(); ctx.ozo.close(); ctx.platform.close(); ctx.db.close(); },
  };
}

let singleton: MissionHost | null = null;

/**
 * Model-backed Ozo replies, only when MC_OZO_INFERENCE=1 outside preview and simulation.
 * A configuration that fails validation leaves Ozo offline (saved history still works)
 * rather than stopping the dashboard; the reason is logged without any configured values.
 */
export function ozoProvider(config: HostConfig, env: NodeJS.ProcessEnv) {
  if (config.previewSession || env.MC_PLATFORM_SIMULATION === "1") return undefined;
  try {
    return configuredOllama(env);
  } catch (error) {
    console.error(`Ozo inference stays offline: ${error instanceof Error ? error.message : "invalid configuration"}`);
    return undefined;
  }
}

export function getMissionHost(): MissionHost {
  if (!singleton) {
    const config = loadConfig();
    singleton = createMissionHost(config, {
      admission: () => process.env.MC_OZO_PAUSED === "1" ? "manual_pause" : null,
      provider: ozoProvider(config, process.env),
    });
  }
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

function secureRequest(request: Request, config: HostConfig): boolean {
  return Boolean(config.publicOrigin) || new URL(request.url).protocol === "https:";
}

function json(body: unknown, status = 200, headers?: Headers): Response {
  const responseHeaders = headers ?? new Headers();
  responseHeaders.set("content-type", "application/json; charset=utf-8");
  responseHeaders.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

const BACKUP_LIMIT = 32_000_000;

function csrfOk(request: Request, path: string, config: HostConfig): boolean {
  if (request.method === "GET" || request.method === "HEAD") return true;
  if (path === "/api/v1/heartbeat" || path === "/api/v1/telemetry" || (request.method === "POST" && ["/api/v1/network/reports", "/api/v1/network/speed-admission"].includes(path))) return true;
  // The desktop worker authenticates with its own bearer credential, never a session cookie, on exactly these paths.
  if (request.method === "POST" && workerAuthPaths.includes(path)) return true;
  const origin = request.headers.get("origin");
  return request.headers.get(REQUEST_HEADER) === "1" &&
    (!origin || origin === (config.publicOrigin ?? new URL(request.url).origin));
}

async function readBytes(request: Request, max: number): Promise<Buffer> {
  if (Number(request.headers.get("content-length") ?? 0) > max) throw new PayloadError();
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return Buffer.concat(chunks, bytes);
      bytes += chunk.value.byteLength;
      if (bytes > max) {
        void reader.cancel().catch(() => {});
        throw new PayloadError();
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
}

async function readJson(request: Request, max = 32_000): Promise<Record<string, unknown>> {
  const bytes = await readBytes(request, max);
  const value = bytes.length ? JSON.parse(bytes.toString("utf8")) : {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new SyntaxError();
  return value;
}

class PayloadError extends Error {}

function userFromRequest(ctx: Ctx, request: Request): SessionUser | null {
  const user = sessionFromToken(ctx.db, readCookie(request.headers.get("cookie"), COOKIE));
  return user?.preview && !ctx.config.previewSession ? null : user;
}

function bearer(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  return /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header)?.[1] ?? null;
}

async function dispatch(ctx: Ctx, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  if (!path.startsWith("/api/v1")) return json({ error: "not_found" }, 404);
  if (!csrfOk(request, path, ctx.config)) return json({ error: "csrf" }, 403);
  try {
    if (path === "/api/v1/hardware-policy" && method === "GET") {
      const collector = collectorFromBearer(ctx, request);
      if (!collector) return json({error:"unauthorized"},401);
      if (collector.revoked_at !== null) return json({error:"revoked"},403);
      return json({enabled: hardwareAllowed(ctx,collector.id)});
    }
    if (path === "/api/v1/hardware" && method === "GET") {
      const user = userFromRequest(ctx,request);
      if (user?.role !== "operator" || !ctx.platform.allowed("fleet",user)) return json({error:"not_found"},404);
      const selected = url.searchParams.get("device") ?? undefined;
      const demo = ctx.config.platformSimulation === true && url.searchParams.get("mode") === "demo";
      const now = ctx.config.now?.() ?? Date.now();
      return json({ mode:demo ? "demo" : "actual", asOf: now, devices: demo ? hardwareDemo(now) :
        hardwareDevices(ctx.db,(id)=>hardwareAllowed(ctx,id),now,selected,ctx.config.hardwareLimits) });
    }
    if (path === "/api/v1/hardware/history" && method === "GET") {
      const user = userFromRequest(ctx,request);
      if (user?.role !== "operator" || !ctx.platform.allowed("fleet",user)) return json({error:"not_found"},404);
      const query = hardwareHistoryQuery(ctx, url.searchParams);
      if ("error" in query) return json({ error: query.error }, 400);
      const now = ctx.config.now?.() ?? Date.now();
      // Retained observations stay readable after a grant or token is withdrawn, as in the snapshot.
      const view = hardwareHistory(ctx.db, query, now, ctx.config.hardwareLimits);
      if ("error" in view) return json({ error: view.error }, 400);
      // "active" means the source may produce current evidence: granted AND not revoked. Retained history
      // stays readable either way, and the flag lets the UI label a stopped source.
      const row = ctx.db.prepare("select revoked_at from collectors where id=?").get(query.collector);
      const active = row !== undefined && row.revoked_at === null && hardwareAllowed(ctx, query.collector);
      return json({ asOf: now, active, history: view });
    }
    if (path.startsWith("/api/v1/ai/")) {
      return await ctx.ai({
        request, path, json, read: () => readJson(request, 16 * 1024),
        operator: () => {
          const session = userFromRequest(ctx, request);
          return session?.role === "operator" ? session : null;
        },
        moduleEnabled: () => ctx.platform.enabled("models"),
      });
    }
    if (path === "/api/v1/office/state") {
      // The Digital Office: read-only records (ids, states, times, routes, titles, costs). No prompts, inputs or outputs.
      const session = userFromRequest(ctx, request);
      if (!session || session.role !== "operator" || !ctx.platform.enabled("agents")) return json({ error: "not_found" }, 404);
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
      return json(officeSnapshot(ctx));
    }
    if (path === "/api/v1/office/companion") {
      // A viewer device's only route: presence and status words, and the number of pending approvals. Nothing else.
      // Only a viewer-device bearer credential is accepted here; a session cookie is not, and nothing opens CORS.
      if (method !== "GET") return json({ error: "method_not_allowed" }, 405);
      const auth = ctx.viewerDevices.authenticate(request.headers.get("authorization"));
      if (!auth.ok) {
        const headers = new Headers();
        if (auth.status === 429) headers.set("retry-after", "60");
        return json({ error: auth.status === 429 ? "rate_limited" : "unauthorised" }, auth.status, headers);
      }
      if (!ctx.platform.enabled("agents")) return json({ error: "not_found" }, 404);
      const snapshot = officeSnapshot(ctx);
      return json(companionFeed(snapshot.at, officeState(snapshot), snapshot.approvals));
    }
    if (path === "/api/v1/viewer-devices" || path.startsWith("/api/v1/viewer-devices/")) return await viewerDevices(ctx, request, path, method);
    if (path === "/api/v1/companion-credentials" || path.startsWith("/api/v1/companion-credentials/")) return await companionCredentials(ctx, request, path, method);
    if (path.startsWith("/api/v1/companion/")) return await companionRoute(ctx, request, url, path, method);
    if (path === "/api/v1/workers" || path.startsWith("/api/v1/workers/")) {
      return await ctx.workers.handle({
        request, path, json,
        operator: () => {
          const session = userFromRequest(ctx, request);
          return session?.role === "operator" && ctx.platform.enabled("agents") ? session : null;
        },
      });
    }
    if (path.startsWith("/api/v1/agents/")) {
      return await ctx.agents({
        request, path, json, read: () => readJson(request, 64 * 1024),
        operator: () => {
          const session = userFromRequest(ctx, request);
          return session?.role === "operator" ? session : null;
        },
        moduleEnabled: () => ctx.platform.enabled("agents"),
      });
    }
    if (path.startsWith("/api/v1/business/")) {
      return await ctx.business({
        request, path, json, read: () => readJson(request, 16 * 1024),
        operator: () => {
          const session = userFromRequest(ctx, request);
          return session?.role === "operator" ? session : null;
        },
        moduleEnabled: () => ctx.platform.enabled("business"),
      });
    }
    if (path.startsWith("/api/v1/resilience/")) {
      const busy = { get current() { return ctx.backupRunning; }, set current(v: boolean) { ctx.backupRunning = v; } };
      return await ctx.resilience({
        request, path, json, read: () => readJson(request, 8 * 1024), busy,
        operator: () => {
          const session = userFromRequest(ctx, request);
          return session?.role === "operator" ? session : null;
        },
        moduleEnabled: () => ctx.platform.enabled("backups"),
      });
    }
    if (path.startsWith("/api/v1/commissioning/")) {
      return await ctx.commissioning({
        request, path, json, read: () => readJson(request, 8 * 1024),
        operator: () => {
          const session = userFromRequest(ctx, request);
          return session?.role === "operator" ? session : null;
        },
      });
    }
    if (path.startsWith("/api/v1/release/")) {
      return await ctx.release({
        request, path, json, read: () => readJson(request, 4 * 1024),
        operator: () => {
          const session = userFromRequest(ctx, request);
          return session?.role === "operator" ? session : null;
        },
      });
    }
    if (path.startsWith("/api/v1/network/")) {
      return await ctx.network({
        request, path, url, json, read: () => readJson(request, 16 * 1024),
        live: () => ctx.config.networkLive === true && ctx.platform.enabled("network") && ctx.platform.enabled("fleet"),
        operator: () => {
          const session = userFromRequest(ctx, request);
          return session?.role === "operator" && ctx.platform.allowed("network", session) ? session : null;
        },
        collector: () => collectorFromBearer(ctx, request),
      });
    }
    if (path.startsWith("/api/v1/workspace/")) {
      return await ctx.workspace.handle({ request, path, url, json, user: () => userFromRequest(ctx, request),
        allowed: (user) => ctx.platform.allowed("assistant", user), read: () => readJson(request, path === "/api/v1/workspace/imports" ? 2_000_000 : 256_000) });
    }
    if (path.startsWith("/api/v1/ozo/")) {
      return await ctx.ozo.handle({ request, path, url, json, user: () => userFromRequest(ctx, request),
        allowed: (user) => ctx.platform.allowed("assistant", user), read: () => readJson(request, 32768) });
    }
    if (path.startsWith("/api/v1/platform/")) {
      return await ctx.platform.handle({ request, path, url, json,
        user: () => userFromRequest(ctx, request), read: () => readJson(request, 4096) });
    }
    if (path === "/api/v1/fleet" && method === "GET") {
      const user = userFromRequest(ctx, request);
      if (user && !ctx.platform.allowed("fleet", user)) return json({ error: "not_found" }, 404);
    }
    if ((path === "/api/v1/collectors" || path === "/api/v1/telemetry" || path === "/api/v1/heartbeat") &&
        !ctx.platform.enabled("fleet")) return json({ error: "not_found" }, 404);
    if (method === "GET" && path === "/api/v1/health") return health(ctx);
    if (method === "POST" && path === "/api/v1/auth/login") return await login(ctx, request);
    if (method === "POST" && path === "/api/v1/auth/logout") return logout(ctx, request);
    if (method === "POST" && path === "/api/v1/auth/preview") return preview(ctx, request);
    if (method === "GET" && path === "/api/v1/auth/session") return session(ctx, request);
    if (method === "GET" && path === "/api/v1/state") return getState(ctx, request, url);
    if (method === "PUT" && path === "/api/v1/state") return await putState(ctx, request);
    if (method === "GET" && path === "/api/v1/fleet") return fleet(ctx, request);
    if (method === "POST" && path === "/api/v1/collectors") return await registerCollector(ctx, request);
    if (method === "POST" && path === "/api/v1/collectors/revoke") return await revokeCollector(ctx, request);
    if (method === "POST" && path === "/api/v1/telemetry") return await ingest(ctx, request, false);
    if (method === "POST" && path === "/api/v1/heartbeat") return await ingest(ctx, request, true);
    if (method === "GET" && path === "/api/v1/admin/backup") return await downloadBackup(ctx, request);
    if (method === "POST" && path === "/api/v1/admin/restore") return await restoreBackup(ctx, request);
    if (method === "POST" && path === "/api/v1/admin/viewers") return await createViewer(ctx, request);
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
    sessionCookie(token, Math.floor(config.sessionMs / 1000), secureRequest(request, config)),
  );
  return headers;
}

async function login(ctx: Ctx, request: Request): Promise<Response> {
  const body = (await readJson(request)) as { email?: unknown; password?: unknown };
  const email = typeof body.email === "string" ? body.email : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || email.length > 120 || !password || password.length > 200) {
    return json({ error: "invalid" }, 400);
  }
  if (!ctx.allowLogin(email.trim().toLowerCase())) return json({ error: "rate_limited" }, 429);
  const result = authenticate(ctx.db, email, password);
  if (!result.ok) {
    writeAudit(ctx.db, email.trim().toLowerCase().slice(0, 120) || "unknown", "Sign-in failed", "Rejected");
    return json({ error: "unauthorized" }, 401);
  }
  const opened = openSession(ctx.db, result.user.id, ctx.config.sessionMs, request.headers.get("user-agent") ?? "");
  noteDevice(ctx.db, request.headers.get("user-agent") ?? "", ctx.config.now?.() ?? Date.now());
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
  headers.append("set-cookie", clearSessionCookie(secureRequest(request, ctx.config)));
  return json({ ok: true }, 200, headers);
}

function session(ctx: Ctx, request: Request): Response {
  const user = userFromRequest(ctx, request);
  if (!user) return json({ authenticated: false, modules: ctx.platform.manifest(null).filter((module) => module.canRead) });
  return json({
    authenticated: true,
    modules: ctx.platform.manifest(user),
    platformSimulation: ctx.config.platformSimulation === true,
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
  const since = Number(url.searchParams.get("ifRevision") ?? NaN);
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
  if (userFromRequest(ctx, request)?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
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
  if (userFromRequest(ctx, request)?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
  if (!ctx.platform.enabled("fleet")) return json({ error: "not_found" }, 404);
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
  const platform = body.platform === "windows" || body.platform === "ubuntu" ? body.platform : null;
  const interval = typeof body.intervalSec === "number" ? Math.round(body.intervalSec) : 30;
  if (!name || !platform) return json({ error: "invalid" }, 400);
  if (interval < 5 || interval > 300) return json({ error: "invalid_interval" }, 400);
  const inventoryId = typeof body.inventoryId === "string" ? body.inventoryId.trim().slice(0, 80) : "";
  const count = ctx.db.prepare("select count(*) as count from collectors").get();
  if (Number(count?.count) >= 16) return json({ error: "collector_capacity" }, 409);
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
  if (userFromRequest(ctx, request)?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
  if (typeof body.id !== "string") return json({ error: "invalid" }, 400);
  const result = ctx.db
    .prepare("update collectors set revoked_at = ? where id = ? and revoked_at is null")
    .run(Date.now(), body.id);
  if (result.changes === 0) return json({ error: "not_found" }, 404);
  writeAudit(ctx.db, user.email, "Collector revoked", body.id);
  return json({ ok: true });
}

type Collector = { id: string; platform: string; revoked_at: number | null; last_heartbeat_at: number | null };

function collectorFromBearer(ctx: Ctx, request: Request): Collector | undefined {
  const token = bearer(request);
  if (!token) return undefined;
  return ctx.db.prepare("select id, platform, revoked_at, last_heartbeat_at from collectors where token_hash = ?")
    .get(hashToken(token)) as Collector | undefined;
}

function hardwareHistoryQuery(ctx: Ctx, params: URLSearchParams): HistoryQuery | { error: string } {
  const allowed = new Set(["device", "range", "metric", "resource", "source", "epoch", "from", "to"]);
  for (const key of params.keys()) if (!allowed.has(key)) return { error: "invalid_query" };
  const device = params.get("device") ?? "";
  const range = params.get("range") ?? "7d";
  const names = (params.get("metric") ?? "").split(",").filter(Boolean);
  const resource = params.get("resource") ?? undefined;
  const source = params.get("source") ?? undefined;
  const epoch = params.get("epoch");
  const exists = ctx.db.prepare("select 1 as x from collectors where id=?").get(device);
  if (
    !/^[a-f0-9-]{36}$/.test(device) || !exists ||
    !["24h", "7d", "90d", "custom"].includes(range) ||
    !names.length || names.length > 4 || names.some((name) => !Object.hasOwn(metrics, name)) ||
    (resource !== undefined && !/^(system|cpu(-[0-9]{1,3})?|gpu-[0-9a-f]{1,16}|drive-[0-9a-f]{1,16}|volume-[0-9a-f]{1,16})$/.test(resource)) ||
    (source !== undefined && !/^[a-z_]{1,24}$/.test(source)) ||
    (epoch !== null && !/^[0-9]{1,6}$/.test(epoch)) ||
    (range === "custom" && !/^[0-9]{10,14}$/.test((params.get("from") ?? "") + "") ) ||
    (range === "custom" && !/^[0-9]{10,14}$/.test(params.get("to") ?? ""))
  ) return { error: "invalid_query" };
  return {
    collector: device, range: range as HistoryQuery["range"], metrics: names as HistoryQuery["metrics"],
    resource, source, epoch: epoch === null ? undefined : Number(epoch),
    from: range === "custom" ? Number(params.get("from")) : undefined,
    to: range === "custom" ? Number(params.get("to")) : undefined,
  };
}

function hardwareAllowed(ctx: Ctx, id: string) {
  return !ctx.config.previewSession && !ctx.config.platformSimulation &&
    ctx.platform.enabled("fleet") && ctx.config.hardwareGrants?.has(id) === true;
}

async function ingest(ctx: Ctx, request: Request, heartbeatOnly: boolean): Promise<Response> {
  const initial = collectorFromBearer(ctx, request);
  if (!initial) return json({ error: "unauthorized" }, 401);
  if (initial.revoked_at != null) return json({ error: "revoked" }, 403);
  const body = heartbeatOnly ? null : await readJson(request);
  if (!ctx.platform.enabled("fleet")) return json({ error: "not_found" }, 404);
  const collector = heartbeatOnly ? initial : collectorFromBearer(ctx, request);
  if (!collector || collector.revoked_at != null) return json({ error: "revoked" }, 403);
  const now = ctx.config.now?.() ?? Date.now();
  const normalized = body ? normalizeTelemetry(body) : null;
  const payload = JSON.stringify(normalized);
  if (Buffer.byteLength(payload) > 8_000) return json({ error: "payload_too_large" }, 413);
  if (collector.last_heartbeat_at != null && now - collector.last_heartbeat_at < 2_000) {
    return json({ error: "rate_limited" }, 429);
  }
  // Core device monitoring is one unit of work. Nothing optional can roll it back.
  ctx.db.exec("begin immediate");
  try {
    ctx.db.prepare("update collectors set last_heartbeat_at = ? where id = ?").run(now, collector.id);
    if (normalized) {
      ctx.db.prepare(
        "insert into telemetry (collector_id, received_at, collected_at, payload) values (?, ?, ?, ?)",
      ).run(collector.id, now, parseCollectedAt(body, now), payload);
      ctx.db.prepare(
        `delete from telemetry where collector_id = ? and id in (
           select id from telemetry where collector_id = ? order by received_at desc, id desc limit -1 offset 200
         )`,
      ).run(collector.id, collector.id);
    }
    ctx.db.exec("commit");
  } catch (error) {
    ctx.db.exec("rollback");
    throw error;
  }
  // Optional hardware is a separate unit of work with its own savepoint. It cannot throw, and a
  // rejection (malformed data, cadence, storage exhaustion) never reaches the legacy rows above.
  let hardware: HardwareOutcome | undefined;
  if (body && Object.hasOwn(body, "hardware") && hardwareAllowed(ctx, collector.id)) {
    const measured =
      typeof body.collectedAt === "string" &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(body.collectedAt)
        ? Date.parse(body.collectedAt)
        : NaN;
    hardware = Number.isFinite(measured)
      ? ingestHardware(ctx.db, ctx.config.dataDir, collector.id, body.hardware, measured, now, ctx.config.hardwareLimits)
      : { stored: false, error: "hardware_time" };
  }
  // Sys's monitoring (Uptime Kuma) is optional too, with its own savepoint: a refused or failed report never
  // reaches the rows above. Only an Ubuntu collector reports it, and never from a preview or a simulation.
  let monitoring: { stored: boolean; error?: string } | undefined;
  if (body && Object.hasOwn(body, "monitoring")) {
    monitoring = collector.platform === "ubuntu" && !ctx.config.previewSession && !ctx.config.platformSimulation
      ? ingestMonitoring(ctx.db, collector.id, body.monitoring, now)
      : { stored: false, error: "not_accepted" };
  }
  // Sys's Windows security reading likewise: its own savepoint, only from a Windows collector, never from a preview.
  let windowsSecurity: { stored: boolean; error?: string } | undefined;
  if (body && Object.hasOwn(body, "windowsSecurity")) {
    windowsSecurity = collector.platform === "windows" && !ctx.config.previewSession && !ctx.config.platformSimulation
      ? ingestWindowsSecurity(ctx.db, collector.id, body.windowsSecurity, now)
      : { stored: false, error: "not_accepted" };
  }
  return json({
    ok: true,
    stored: Boolean(normalized),
    ...(monitoring && { monitoring }),
    ...(windowsSecurity && { windowsSecurity }),
    ...(hardware && { hardware: hardware.duplicate ? { stored: false, duplicate: true } : hardware.error ? { stored: false, error: hardware.error } : { stored: true } }),
    ...(normalized && { errors: normalized.errors }),
  });
}

async function downloadBackup(ctx: Ctx, request: Request): Promise<Response> {
  const user = requireUser(ctx, request);
  if (isResponse(user)) return user;
  if (user.role !== "operator") return json({ error: "forbidden" }, 403);
  if (ctx.backupRunning) return json({ error: "backup_busy" }, 409);
  const dir = mkdtempSync(join(tmpdir(), "mc-backup-"));
  ctx.backupRunning = true;
  const file = join(dir, "mission.sqlite");
  try {
    await writeBackupFile(ctx.db, file);
    if (statSync(file).size > BACKUP_LIMIT) return json({ error: "backup_too_large" }, 413);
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
    ctx.backupRunning = false;
    rmSync(dir, { recursive: true, force: true });
  }
}

async function restoreBackup(ctx: Ctx, request: Request): Promise<Response> {
  const user = requireUser(ctx, request);
  if (isResponse(user)) return user;
  if (user.role !== "operator") return json({ error: "forbidden" }, 403);
  if (request.headers.get("x-mc-confirm") !== "RESTORE") return json({ error: "confirm" }, 400);
  const bytes = await readBytes(request, BACKUP_LIMIT);
  if (userFromRequest(ctx, request)?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
  if (bytes.subarray(0, 16).toString() !== "SQLite format 3\0") {
    return json({ error: "invalid_database" }, 400);
  }
  if (ctx.backupRunning) return json({ error: "backup_busy" }, 409);
  const dir = mkdtempSync(join(tmpdir(), "mc-restore-"));
  const incoming = join(dir, "incoming.sqlite");
  try {
    writeFileSync(incoming, bytes, { mode: 0o600 });
    try {
      restoreData(ctx.db, incoming, ctx.config.dataDir);
    } catch {
      return json({ error: "invalid_database" }, 400);
    }
    writeAudit(ctx.db, user.email, "Database restored", "Profile and telemetry imported");
    const headers = new Headers({ "set-cookie": clearSessionCookie(secureRequest(request, ctx.config)) });
    return json({ ok: true }, 200, headers);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function createViewer(ctx: Ctx, request: Request): Promise<Response> {
  const user = requireUser(ctx, request);
  if (isResponse(user)) return user;
  if (user.role !== "operator") return json({ error: "forbidden" }, 403);
  const body = (await readJson(request)) as { email?: unknown; password?: unknown };
  if (userFromRequest(ctx, request)?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
  if (typeof body.email !== "string" || typeof body.password !== "string") {
    return json({ error: "invalid" }, 400);
  }
  const created = createUser(ctx.db, body.email, body.password, "viewer");
  if (!created.ok) return json({ error: created.error }, 400);
  writeAudit(ctx.db, user.email, "Viewer created", body.email.trim().toLowerCase());
  return json({ id: created.id, role: "viewer" });
}

/** The Digital Office: read-only records (ids, states, times, routes, titles, costs). No prompts, inputs or outputs. */
function officeSnapshot(ctx: Ctx): OfficeSnapshot {
  const now = (ctx.config.now ?? Date.now)();
  return {
    at: now,
    ozo: ctx.ozo.snapshot(),
    workers: ctx.workerStore.list().filter((w) => w.revokedAt === null).map((w) => ({ id: w.id, name: w.name, online: w.online, lastSeen: w.lastSeen, resources: w.resources, executors: w.executors ?? [] })),
    ...mergeOffice(ctx.agents.office(), ctx.workspace.office()),
    monitoring: latestMonitoring(ctx.db, now),
    windowsSecurity: latestWindowsSecurity(ctx.db, now),
  } as unknown as OfficeSnapshot;
}

/**
 * The guard in front of every method on the device-credential management routes, reads included: a signed-in operator
 * that is not a preview session, the request header, and proof the request comes from this origin. A foreign Origin is
 * refused; with no Origin, the browser's Sec-Fetch-Site must say same-origin or none. A client that sends neither header
 * is refused here, unlike the general operator write check (csrfOk), which accepts a missing Origin. That wider gap in
 * csrfOk is left as it is; it is noted in docs/SECURITY.md.
 */
function deviceAdmin(ctx: Ctx, request: Request): SessionUser | Response {
  const user = userFromRequest(ctx, request);
  if (user?.role !== "operator") return json({ error: "not_found" }, 404);
  if (user.preview) return json({ error: "preview" }, 403);
  if (request.headers.get(REQUEST_HEADER) !== "1") return json({ error: "csrf" }, 403);
  const origin = request.headers.get("origin");
  if (origin !== null) {
    if (origin !== (ctx.config.publicOrigin ?? new URL(request.url).origin)) return json({ error: "csrf" }, 403);
  } else {
    const site = request.headers.get("sec-fetch-site");
    if (site !== "same-origin" && site !== "none") return json({ error: "csrf" }, 403);
  }
  return user;
}

/** Operator only, behind deviceAdmin: list, create and revoke viewer devices. Not tied to a module, so a device can always be revoked. */
async function viewerDevices(ctx: Ctx, request: Request, path: string, method: string): Promise<Response> {
  const user = deviceAdmin(ctx, request);
  if (isResponse(user)) return user;
  if (path === "/api/v1/viewer-devices" && method === "GET") return json({ devices: ctx.viewerDevices.list() });
  if (method !== "POST") return json({ error: "not_found" }, 404);
  const body = (await readJson(request, 2048)) as { name?: unknown };
  if (userFromRequest(ctx, request)?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
  if (path === "/api/v1/viewer-devices") {
    const created = ctx.viewerDevices.create(typeof body.name === "string" ? body.name : "", user.email);
    if ("error" in created) return json({ error: created.error }, created.error === "capacity" ? 409 : 400);
    return json(created, 201);
  }
  const revoke = /^\/api\/v1\/viewer-devices\/(vd-[0-9a-f]{16})\/revoke$/.exec(path);
  if (revoke) return ctx.viewerDevices.revoke(revoke[1]!, user.email) ? json({ ok: true }) : json({ error: "not_found" }, 404);
  return json({ error: "not_found" }, 404);
}

/** Operator only, behind deviceAdmin: list, create, rotate and revoke interactive companion credentials. */
async function companionCredentials(ctx: Ctx, request: Request, path: string, method: string): Promise<Response> {
  const user = deviceAdmin(ctx, request);
  if (isResponse(user)) return user;
  if (path === "/api/v1/companion-credentials" && method === "GET") return json({ hostId: ctx.companion.hostId(), credentials: ctx.companion.list(user.id) });
  if (method !== "POST") return json({ error: "not_found" }, 404);
  const body = (await readJson(request, 2048)) as { name?: unknown; expiresInDays?: unknown };
  if (userFromRequest(ctx, request)?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
  if (path === "/api/v1/companion-credentials") {
    if (body.expiresInDays !== undefined && typeof body.expiresInDays !== "number") return json({ error: "invalid_expiry" }, 400);
    const created = ctx.companion.create({ name: typeof body.name === "string" ? body.name : "", expiresInDays: body.expiresInDays as number | undefined }, user);
    if ("error" in created) return json({ error: created.error }, created.error === "capacity" ? 409 : created.error === "unavailable" ? 503 : 400);
    return json(created, 201);
  }
  const action = /^\/api\/v1\/companion-credentials\/(cc-[0-9a-f]{16})\/(rotate|revoke)$/.exec(path);
  if (action?.[2] === "rotate") {
    const rotated = ctx.companion.rotate(action[1]!, user);
    if ("error" in rotated) return json({ error: rotated.error }, { not_found: 404, not_creator: 403, expired: 409, unavailable: 503 }[rotated.error]);
    return json(rotated);
  }
  if (action?.[2] === "revoke") return ctx.companion.revoke(action[1]!, user.email) ? json({ ok: true }) : json({ error: "not_found" }, 404);
  return json({ error: "not_found" }, 404);
}

/** The Ozo routes an interactive companion credential may reach: chat and the prompt. Not memory, settings or deletion. */
const companionOzo: { method: string; pattern: RegExp }[] = [
  { method: "GET", pattern: /^status$/ },
  { method: "GET", pattern: /^models$/ },
  { method: "GET", pattern: /^conversations$/ },
  { method: "POST", pattern: /^conversations$/ },
  { method: "GET", pattern: /^conversations\/[A-Za-z0-9_-]{1,80}$/ },
  { method: "POST", pattern: /^conversations\/[A-Za-z0-9_-]{1,80}\/(generate|cancel)$/ },
];

/**
 * The interactive companion: chat with Ozo, send a prompt, list and decide pending approvals. Only an interactive
 * companion credential is accepted (never a session cookie, a viewer-device token, a collector or a worker), and it acts
 * as the operator who created it, with the device named in every decision it records.
 */
async function companionRoute(ctx: Ctx, request: Request, url: URL, path: string, method: string): Promise<Response> {
  const auth = ctx.companion.authenticate(request.headers.get("authorization"));
  if (!auth.ok) {
    const headers = new Headers();
    if (auth.status === 429) headers.set("retry-after", "60");
    return json({ error: auth.status === 429 ? "rate_limited" : "unauthorised" }, auth.status, headers);
  }
  const header = request.headers.get("authorization");
  const sessionId = `companion:${auth.credential.id}`;
  // The operator it acts for, re-checked on every call a handler makes, so a revocation mid-request takes effect. The
  // device id always survives in the recorded name, however long the operator's address.
  const acting = (): SessionUser | null => {
    const again = ctx.companion.authenticate(header, { touch: false });
    return again.ok ? { id: again.user.id, email: companionActor(again.user.email, again.credential.id), role: "operator", sessionId, expiresAt: again.credential.expiresAt, preview: false } : null;
  };
  const route = path.slice("/api/v1/companion/".length);
  if (route === "session" && method === "GET") {
    return json({ hostId: ctx.companion.hostId(), credential: { id: auth.credential.id, name: auth.credential.name, expiresAt: auth.credential.expiresAt }, scopes: companionScopes });
  }
  if (route === "approvals" && method === "GET") {
    if (!ctx.platform.enabled("agents")) return json({ error: "not_found" }, 404);
    return json({ approvals: companionApprovals(ctx.db, (ctx.config.now ?? Date.now)()) });
  }
  const decide = /^approvals\/(ap-[a-z0-9-]{1,40})\/decide$/.exec(route);
  if (decide && method === "POST") {
    if (!ctx.platform.enabled("agents")) return json({ error: "not_found" }, 404);
    const body = await readJson(request, 1024);
    if (typeof body.grant !== "boolean" || typeof body.version !== "string" || !/^[0-9a-f]{64}$/.test(body.version) || Object.keys(body).some((k) => k !== "grant" && k !== "version"))
      return json({ error: "invalid" }, 400);
    // Checked again after the body arrived, with no await between this check and the decision's transaction.
    const user = acting();
    if (!user) return json({ error: "unauthorised" }, 401);
    const decided = decideForCompanion(ctx.db, { approvalId: decide[1]!, grant: body.grant, version: body.version, actor: user.email, credentialId: auth.credential.id, now: (ctx.config.now ?? Date.now)() });
    return decided.ok ? json({ ok: true }) : json({ error: decided.error }, decided.status);
  }
  if (route.startsWith("ozo/")) {
    const sub = route.slice("ozo/".length);
    if (!companionOzo.some((r) => r.method === method && r.pattern.test(sub))) return json({ error: "not_found" }, 404);
    // The companion's own rules, applied before Ozo sees the request (so before any duplicate lookup, preflight or write):
    // it never reads saved memory, and a conversation it creates never uses memory.
    let body: Record<string, unknown> | undefined;
    if (method === "POST") {
      body = await readJson(request, 32768);
      if (sub === "conversations") body = { ...body, useMemory: false };
      if (sub.endsWith("/generate") && body.memories !== undefined && !(Array.isArray(body.memories) && body.memories.length === 0))
        return json({ error: "memory_not_allowed" }, 400);
    }
    const forwarded = body ?? {};
    return await ctx.ozo.handle({ request, path: `/api/v1/ozo/${sub}`, url, json, user: acting,
      allowed: (user) => ctx.platform.allowed("assistant", user), read: async () => forwarded });
  }
  return json({ error: "not_found" }, 404);
}

/** The office shows agent tasks and AI workspace activity together. Both are real records; neither is invented. */
function mergeOffice<T extends { tasks: unknown[]; runs: unknown[]; reviews: unknown[] }>(agents: T, workspace: { tasks: object[]; runs: object[]; reviews: object[] }): T {
  return { ...agents, tasks: [...agents.tasks, ...workspace.tasks], runs: [...agents.runs, ...workspace.runs], reviews: [...agents.reviews, ...workspace.reviews] };
}
