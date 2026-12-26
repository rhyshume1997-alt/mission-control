import { authoriseVoice } from "./voice-authorise.ts";
import { site as voiceSite } from "../voice-ticket.ts";
import { desktopBusy, lowRam, voiceService, windowsSpeech } from "./voice.ts";
import { missing, type VoiceRequest, type VoiceService } from "../characters/voices.ts";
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
  renewSession,
  sessionFromToken,
  writeAudit,
  type SessionUser,
} from "./auth.ts";
import { isTablet, removeTabletLogin, setTabletLogin, tabletLogin, tabletMay } from "./tablet-login.ts";
import { TABLET_ACCOUNT } from "../tablet/login.ts";
import { clearSessionCookie, hashToken, newToken, readCookie, sessionCookie } from "./crypto.ts";
import { loadConfig, type HostConfig } from "./config.ts";
import { openDatabase, restoreData, writeBackupFile } from "./db.ts";
import { readState, writeState } from "./state.ts";
import { linkState, normalizeTelemetry, parseCollectedAt, readingFreshness } from "./telemetry.ts";
import { ingestMonitoring, latestMonitoring } from "./monitoring-store.ts";
import { ingestWindowsSecurity, latestWindowsSecurity } from "./windows-security-store.ts";
import { createRefusalCounter, createSysStore, ingestSysSources } from "./sys-store.ts";
import { createSysRouter } from "./sys-router.ts";
import { createAskSys } from "./sys-ask.ts";
import { combineActivity, noticeDigest } from "../sys/notices.ts";
import type { OzoProvider } from "./ozo-provider.ts";
import { kioskCounts } from "./kiosk-counts.ts";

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
import { createOzoAskStore } from "./ozo-ask-store.ts";
import { createOzoAskRouter, ozoAskPrefix } from "./ozo-ask-router.ts";
import { createOzoChatStore } from "./ozo-chat-store.ts";
import { createOzoChatRouter, ozoChatPrefix } from "./ozo-chat-router.ts";
import { createWorkerStore } from "./worker-store.ts";
import { createInferenceLease, type InferenceLease } from "./inference-lease.ts";
import { createBusiness } from "./business-router.ts";
import { createResilience } from "./resilience-router.ts";
import { createIntegrations } from "./integrations-router.ts";
import { createEnergy } from "./energy-router.ts";
import { createTimeline } from "./timeline-router.ts";
import { createN8nClient } from "./n8n-client.ts";
import { createHomeClient } from "./home-client.ts";
import { createHealthWatch, readHealthFacts } from "./health-host.ts";
import { healthCheck } from "../resilience/health-watch.ts";
import { createRelease } from "./release-router.ts";
import { createOzo, type OzoOptions } from "./ozo-router.ts";
import { pressureReason } from "../ozo/pressure.ts";
import { configuredOllama } from "./ozo-provider.ts";
import { createWorkspace } from "./workspace-router.ts";
import { createOzoUpdates, type OzoUpdates } from "./ozo-updates.ts";
import { createBriefingRouter } from "./ozo-updates-router.ts";
import { workerRefusal } from "./workspace-executions.ts";
import { planStoppedFor } from "./workspace-plans.ts";
import { createViewerDevices } from "./viewer-devices.ts";
import { createTabletFeed, type TabletFeedBuilder } from "./tablet-feed-host.ts";
import { companionActor, companionScopesFor, createCompanionCredentials } from "./companion-credentials.ts";
import { deviceTools, policyFingerprint } from "./companion-work.ts";
import { isRestricted } from "../workers/delegation-clearance.ts";
import { companionApprovals, decideForCompanion } from "./companion-approvals.ts";
import { officeState, type OfficeSnapshot } from "../characters/office-state.ts";
import { companionFeed, companionSys, companionWork } from "../characters/companion-view.ts";
import { createHeavyDetector, createOzoLocal, createRenderDetector, type OzoLocal } from "./ozo-local.ts";
import { anthropicAdapter, anthropicPrices, loopbackOllama, ollamaAdapter } from "./workspace-adapters.ts";

const COOKIE = "mc_session";
const REQUEST_HEADER = "x-mc-request";

type Ctx = { voice?: VoiceService; db: DatabaseSync; config: HostConfig; allowLogin: ReturnType<typeof createLoginLimiter>; backupRunning: boolean; platform: ReturnType<typeof createPlatform>; ozo: ReturnType<typeof createOzo>; network: ReturnType<typeof createNetwork>; ai: ReturnType<typeof createAi>; agents: ReturnType<typeof createAgents>; business: ReturnType<typeof createBusiness>; resilience: ReturnType<typeof createResilience>; release: ReturnType<typeof createRelease>; integrations: ReturnType<typeof createIntegrations>; energy: ReturnType<typeof createEnergy>; timeline: ReturnType<typeof createTimeline>; commissioning: ReturnType<typeof createCommissioning>; inference: InferenceLease; workers: ReturnType<typeof createWorkerRouter>; workerStore: ReturnType<typeof createWorkerStore>; workspace: ReturnType<typeof createWorkspace>; sysStore: ReturnType<typeof createSysStore>; sys: ReturnType<typeof createSysRouter>; updates: OzoUpdates; briefing: ReturnType<typeof createBriefingRouter>; viewerDevices: ReturnType<typeof createViewerDevices>; companion: ReturnType<typeof createCompanionCredentials>; ozoAsk: ReturnType<typeof createOzoAskRouter>; ozoChat: ReturnType<typeof createOzoChatRouter> };

export type MissionHost = Pick<Ctx, "db" | "config" | "inference"> & {
  handle: (request: Request) => Promise<Response>;
  /** Start queued creative hand-offs now (the host does this on a timer). Returns how many started. */
  creativeDrain: () => Promise<number>;
  /** A short label while a creative job is running, or null. The local model's gate reads it. */
  creativeActive: () => string | null;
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
  let ozoAskStore: ReturnType<typeof createOzoAskStore> | undefined;
  let ozoChatStore: ReturnType<typeof createOzoChatStore> | undefined;
  let voice: VoiceService | undefined;
  let workspace: ReturnType<typeof createWorkspace>;
  let sysStore: ReturnType<typeof createSysStore>;
  // The desktop's local model runtime, if any. Ask Sys uses it and nothing else.
  let localModels: OzoProvider | undefined;
  let ozoLocalHandle: OzoLocal | undefined;
  let sysTimer: ReturnType<typeof setInterval> | null = null;
  let updates: OzoUpdates;
  let updatesTimer: ReturnType<typeof setInterval> | null = null;
  let healthTimer: ReturnType<typeof setInterval> | null = null;
  let creativeActive: () => string | null = () => null;
  // Refused bearer credentials are counted in memory and written by Sys's evaluation timer, never per request.
  const refusals = createRefusalCounter(() => config.now?.() ?? Date.now());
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
      // Agent activity plus Sys's notices to Ozo (closed fields only), attached to a turn only when the owner asks.
      agentActivity: () => combineActivity(agents ? agents.activity() : null, sysStore ? noticeDigest(sysStore.notices("ozo", 30), config.now?.() ?? Date.now(), 700) : null),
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
      devicePolicy: () => policyFingerprint({ ...deviceTools, ...(config.companionClearance as object | undefined) } as never),
      toolRestricted: (tool) => isRestricted(tool, config.companionClearance as never),
      deviceToolCleared: (tool) => { const c = (config.companionClearance as Record<string, { ok: boolean }> | undefined)?.[tool]; return c ? c.ok : tool === "claude_code"; },
      cloudFetcher: config.agentsCloudFetcher,
      secretsDir: config.integrationSecretDir ?? join(config.dataDir, "integration-secrets"),
      // Read-only: what enrolled workers last reported, for the capability registry. Bound late because workers start after agents.
      workerInfo: () => (workerStore ? workerStore.list().filter((w) => w.revokedAt === null).map((w) => ({ online: w.online, executors: (w.executors as { id: string; verified: boolean; models: string[] }[] | null) ?? [] })) : []),
    });
    // The scheduler and dispatcher run on their own only in a production build. Each step still needs its gate to be open.
    if (production && config.agentsTicker === true) agents.start();
    // The desktop worker pulls jobs; this host never connects out to it. Leases expire on a timer even when no worker calls in.
    // A step of a stopped plan counts as cancelled for the worker routes (start, heartbeat, log, checkpoint, result), even
    // if its chain was created concurrently with the stop.
    const agentQueue = agents.workerQueue;
    workerStore = createWorkerStore(db, { queue: { ...agentQueue, cancelled: (taskId, attempt) => agentQueue.cancelled(taskId, attempt) || planStoppedFor(db, taskId) }, clock: config.now });
    // Ozo Ask: tool-less questions the desktop worker answers. Its own queue, never an execution.
    ozoAskStore = createOzoAskStore(db, { clock: config.now });
    ozoChatStore = createOzoChatStore(db, ozoAskStore, { clock: config.now });
    workers = createWorkerRouter(workerStore, { refused: () => refusals.note("worker_credential_refused"), ask: () => ozoAskStore ?? null });
    workerSweep = setInterval(() => { try { workers.sweep(); ozoAskStore?.sweep(); } catch { /* the next sweep retries */ } }, 20_000);
    workerSweep.unref?.();
    // The maintenance report includes the health watch's current problems, read fresh on each request.
    resilience = createResilience(db, config, { clock: config.now, health: () => {
      // The inbox and the readings are read apart, so a failure in one does not hide the other.
      let held: ReturnType<typeof platform.healthInbox> = [];
      const missing: { scope: string; reason: string }[] = [];
      try { held = platform.healthInbox(); } catch { missing.push({ scope: "health.", reason: "The open health notices could not be read." }); }
      try {
        const check = healthCheck(readHealthFacts(db, config.dataDir, () => platform.storageStatus(), (config.now ?? Date.now)()));
        return { ...check, unchecked: [...check.unchecked, ...missing], held };
      } catch {
        return { conditions: [], unchecked: [{ scope: "health.", reason: "The health readings could not be taken." }, ...missing], held };
      }
    } });
    release = createRelease(db, config, { clock: config.now });
    // The AI workspace (chat, projects, memory, missions). No provider is reachable in a preview session or a simulation.
    const reachable = config.platformSimulation !== true && !config.previewSession;
    const localRuntime = ozoOptions.provider ?? (reachable && config.workspaceOllama ? loopbackOllama(config.workspaceOllama) : undefined);
    localModels = localRuntime;
    const secretsDir = config.integrationSecretDir ?? join(config.dataDir, "integration-secrets");
    // Ozo's small local brain. The mode is the agents' operating mode; nothing is loaded or polled until it is used.
    // While a creative job (Claude Code in the owner's video project) is running, the local model stays off, whatever else is seen.
    const baseHeavy = config.ozoHeavyApp ?? createHeavyDetector({ extra: (process.env.MC_OZO_HEAVY_APPS ?? "").split(",") });
    const heavyOrCreative = async () => (await baseHeavy()) ?? creativeActive();
    if (reachable && process.platform === "win32" && process.env.MC_VOICE_DIR) {
      voice = voiceService(windowsSpeech(process.env.MC_VOICE_DIR, process.env.MC_VOICE_TTS), {
        mode: () => agents.controlMode(), lease: inference,
        heavy: async () => !!(await desktopBusy() || await config.ozoHeavyApp?.() || creativeActive()),
        pressure: () => lowRam() || !!pressureReason(hardwareView().memory, config.now?.() ?? Date.now()),
      });
    }
    const ozoLocal = reachable && localRuntime?.complete
      ? createOzoLocal({
          provider: () => localRuntime, mode: () => agents.controlMode(),
          heavyApp: heavyOrCreative,
          pressure: () => { try { return pressureReason(hardwareView().memory, config.now?.() ?? Date.now()); } catch { return null; } },
          lease: { acquire: (id) => { if (inference.busy()) return false; inference.acquireOzo(id); return true; }, release: (id) => inference.release(id) },
          clock: config.now, audit: (action, detail) => writeAudit(db, "ozo", action, detail),
        })
      : undefined;
    ozoLocalHandle = ozoLocal;
    workspace = createWorkspace(db, {
      ozoLocal,
      ...(config.companionClearance ? { companionClearance: config.companionClearance } : {}),
      ...(config.companionHops ? { companionHops: true } : {}),
      creative: { projects: config.creativeProjects ?? ["RDH Coaching"], renderBusy: config.creativeRenderBusy ?? createRenderDetector() },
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
          unavailable: Object.fromEntries((workerStore?.list() ?? []).filter((w) => w.revokedAt === null && w.online).flatMap((w) => ((w.executors as { id: string; verified: boolean; reason?: string }[] | null) ?? []).filter((x) => !x.verified && x.reason).map((x) => [x.id, x.reason!]))),
          online: (workerStore?.list() ?? []).some((w) => w.revokedAt === null && w.online),
          // The owner's per-agent setting: how many delegated steps may run at once (1 unless raised to 2).
          parallel: config.execAgent ? agents.workerSteps(config.execAgent) : 1,
          // The worker's own admission rule on what it last reported, for the step's own tool and model (memory, GPU, job limit).
          refusal: workerRefusal(workerStore?.list() ?? [], config.now?.() ?? Date.now()),
        }),
        holder: (taskId) => {
          const lease = workerStore?.leaseFor(taskId) ?? null;
          if (!lease) return null;
          const w = workerStore!.list().find((x) => x.id === lease.workerId);
          return { online: Boolean(w && w.revokedAt === null && w.online), stale: lease.expiresAt <= (config.now?.() ?? Date.now()) };
        },
        measured: () => agents.measured(),
        briefs: (input) => agents.previewBriefs(input),
        budgetFor: (agentId) => agents.budgetFor(agentId),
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
    // Sys: deterministic rules over what Mission Control already records. Genuine incidents reach the owner's
    // notifications inbox and Ozo's notices automatically (the owner's standing authority); nothing here acts on any system.
    sysStore = createSysStore(db, {
      clock: config.now,
      backupsEnabled: () => platform.enabled("backups"),
      refusals,
      // Preview and simulated hosts hold fixtures: they never notify anyone or queue an investigation.
      fixture: config.previewSession || config.platformSimulation === true,
      provenance: config.platformSimulation === true ? "simulated" : config.previewSession ? "fixture" : "real",
      // Called only for incidents Sys's automation chose (genuine, medium or above or a confirmed threat, within the
      // hourly cap). Title and summary are Sys's own words; collector text stays in the evidence.
      notify: (incident, kind) => {
        try {
          platform.notifySys({ incidentId: incident.id, occurrence: incident.occurrences, severity: incident.severity === "critical" ? "critical" : "warning", title: `Sys: ${incident.title}`, message: kind === "returned" ? `Seen again. ${incident.summary}` : incident.summary, observedAt: Math.min(incident.lastSeen, Date.now()) });
        } catch { /* a full inbox never stops Sys recording the incident */ }
      },
    });
    // The only evaluator: the timer (and the owner's rate-limited refresh). Reading Sys's pages never evaluates.
    sysTimer = setInterval(() => { try { sysStore.run(); } catch (error) { console.error(`[sys] evaluation failed: ${error instanceof Error ? error.constructor.name : "unknown"}`); } }, 60_000);
    sysTimer.unref?.();
    // Ozo's progress updates and the morning briefing: read from the records above, posted to the inbox, no model involved.
    updates = createOzoUpdates(db, {
      clock: config.now ?? Date.now,
      chain: (rootTaskId) => agents.chain(rootTaskId),
      // Preview and simulated hosts hold fixtures: nothing is posted for them.
      post: (n) => (config.previewSession || config.platformSimulation === true ? false : platform.notifyOzo(n)),
      incidents: () => (sysStore.state().at === null ? null : sysStore.incidents({ state: "live", limit: 100 }).map((i) => ({ id: i.id, title: i.title, severity: i.severity, state: i.state, classification: i.classification, lastSeen: i.lastSeen }))),
      services: () => {
        const v = latestMonitoring(db, (config.now ?? Date.now)());
        const down = v.monitors.filter((m) => m.state !== "online");
        return { status: v.status, reason: v.reason, total: v.monitors.length, notOnline: down.map((m) => ({ name: m.name, state: m.state })), allOnline: v.status === "current" && !down.length && !v.truncated, at: v.lastReportAt };
      },
    });
    updatesTimer = setInterval(() => { updates.tick(); void workspace.creativeDrain().catch(() => undefined); }, 15_000);
    creativeActive = () => workspace.creativeActive();
    updatesTimer.unref?.();
    // Health watch: low disk, a silent Lenovo, unhealthy containers, posted to the inbox without flooding it. Preview
    // and simulated hosts hold fixtures, so they never post.
    if (!config.previewSession && config.platformSimulation !== true) {
      const health = createHealthWatch({
        clock: config.now,
        facts: (now) => readHealthFacts(db, config.dataDir, () => platform.storageStatus(), now),
        notify: (n) => platform.notifyHealth(n),
        inbox: () => platform.healthInbox(),
        postedSince: (since) => platform.healthPostsSince(since),
      });
      healthTimer = setInterval(() => { try { health.tick(); } catch (error) { console.error(`[health] check failed: ${error instanceof Error ? error.constructor.name : "unknown"}`); } }, 60_000);
      healthTimer.unref?.();
    }
  } catch (error) {
    if (healthTimer) clearInterval(healthTimer);
    if (sysTimer) clearInterval(sysTimer);
    if (updatesTimer) clearInterval(updatesTimer);
    db.close();
    throw error;
  }
  const homeClient = createHomeClient(config.home ?? null, { fetcher: config.homeFetcher, clock: config.now, fixtureStates: config.homeFixtureStates });
  const ctx: Ctx = { ozoAsk: createOzoAskRouter(ozoAskStore!), ozoChat: createOzoChatRouter(ozoChatStore!), voice, db, config, allowLogin: createLoginLimiter(), backupRunning: false, platform, ozo, network, ai, agents, business, resilience, release, energy: createEnergy(config, { home: homeClient, clock: config.now }), timeline: createTimeline(db, config), integrations: createIntegrations(db, config, { home: homeClient, n8n: createN8nClient(config.n8n ?? null, { fetcher: config.n8nFetcher, clock: config.now }), workers: workerStore!, clock: config.now }), commissioning, inference, workers, workerStore: workerStore!, workspace: workspace!, sysStore: sysStore!, updates: updates!, briefing: createBriefingRouter(updates!), sys: createSysRouter(sysStore!, {
    ask: createAskSys({
      provider: () => localModels,
      lease: inference,
      clock: config.now,
      records: () => ({ incidents: sysStore!.incidents({ limit: 60 }), briefing: sysStore!.briefing(), at: sysStore!.state().at }),
    }),
  }), viewerDevices: createViewerDevices(db, { clock: config.now }), companion: createCompanionCredentials(db, { dataDir: config.dataDir, clock: config.now }) };
  // Finish the withdrawal for any credential that was revoked while its work was still live (a start cut short before it completed).
  try { ctx.workspace.companionWork?.sweep(); } catch { /* the next start or a repeated revoke retries */ }
  return {
    get db() {
      return ctx.db;
    },
    config,
    inference,
    handle: (request) => renewing(ctx, request),
    creativeDrain: () => ctx.workspace.creativeDrain(),
    creativeActive: () => ctx.workspace.creativeActive(),
    close: () => { if (workerSweep) clearInterval(workerSweep); if (sysTimer) clearInterval(sysTimer); if (updatesTimer) clearInterval(updatesTimer); if (healthTimer) clearInterval(healthTimer); ozoLocalHandle?.close(); ctx.workspace.close(); ctx.agents.stop(); ctx.ozo.close(); ctx.platform.close(); ctx.db.close(); },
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

/**
 * Every request, then a sliding sign-in: when a signed-in browser makes a request after half its session has gone, the
 * session and its cookie are renewed for a full lifetime, so someone using Mission Control stays signed in. Sign-in and
 * sign-out set their own cookie and are left alone.
 */
async function renewing(ctx: Ctx, request: Request): Promise<Response> {
  const response = await dispatch(ctx, request);
  const token = readCookie(request.headers.get("cookie"), COOKIE);
  if (!token || response.headers.has("set-cookie")) return response;
  const user = userFromRequest(ctx, request);
  if (!user) return response;
  // The same clock as sessionFromToken, which decides expiry.
  if (renewSession(ctx.db, user.sessionId, user.expiresAt, ctx.config.sessionMs, Date.now()) === null) return response;
  const headers = new Headers(response.headers);
  headers.append("set-cookie", sessionCookie(token, Math.floor(ctx.config.sessionMs / 1000), secureRequest(request, ctx.config)));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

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
    // The tablet's own login reaches the tablet feed and its own session, and nothing else, whatever is added below.
    if (!tabletMay(method, path) && isTablet(userFromRequest(ctx, request))) return json({ error: "forbidden" }, 403);
    if (path === "/api/v1/voice/authorise" && method === "POST") {
      const user = deviceAdmin(ctx, request);
      if (user instanceof Response) return user;
      if (ctx.config.publicOrigin !== voiceSite || request.headers.get("origin") !== voiceSite ||
          process.env.MC_DESKTOP_VOICE !== "1") return json({ error: "not_found" }, 404);
      const body = await readJson(request, 1024);
      const current = deviceAdmin(ctx, request);
      if (current instanceof Response || current.sessionId !== user.sessionId || !ctx.platform.allowed("assistant", current))
        return json({ error: "unauthorized" }, 403);
      if (ctx.agents.stopped() || ctx.inference.busy()) return json({ error: "paused" }, 403);
      const proof = authoriseVoice(body, current, ctx.agents.controlMode(), chat =>
        !!ctx.db.prepare("select id from ws_chats where owner = ? and id = ? and archived = 0").get(current.id, chat));
      return proof ? json(proof, 200, new Headers({"cache-control": "no-store"})) : json({ error: "unavailable" }, 403);
    }
    if (path === "/api/v1/voice" && method === "POST") {
      const user = deviceAdmin(ctx, request);
      if (user instanceof Response) return user;
      if (!ctx.platform.allowed("assistant", user)) return json({ error: "not_found" }, 404);
      const origin = new URL(ctx.config.publicOrigin ?? request.url);
      if (!ctx.voice || !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
          || request.headers.get("origin") !== origin.origin) return json({ error: missing });
      return json(await ctx.voice(await readJson(request, 1_300_000) as VoiceRequest, request.signal));
    }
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
      // The task-to-project map is added here only: this route is the operator's. The shared snapshot (which the companion feed is built from) never carries it.
      return json({ ...officeSnapshot(ctx), taskProjects: Object.fromEntries(ctx.agents.projectsOfOpenTasks()) });
    }
    if (path === "/api/v1/office/companion") {
      // A viewer device's only route: read-only. Only a viewer-device bearer credential is accepted here; a session
      // cookie is not, and nothing opens CORS.
      if (method !== "GET") return json({ error: "method_not_allowed" }, 405);
      const auth = ctx.viewerDevices.authenticate(request.headers.get("authorization"));
      if (!auth.ok) {
        const headers = new Headers();
        if (auth.status === 429) headers.set("retry-after", "60");
        return json({ error: auth.status === 429 ? "rate_limited" : "unauthorised" }, auth.status, headers);
      }
      if (!ctx.platform.enabled("agents")) return json({ error: "not_found" }, 404);
      const snapshot = officeSnapshot(ctx);
      // The click panel's real task details: the task's title and project and the worker's own last log lines.
      const projects = ctx.agents.projectsOfOpenTasks();
      const work = companionWork(snapshot, { project: (id) => projects.get(id) ?? null, lines: (id) => ctx.workerStore.logs(id, null, 8) });
      return json(companionFeed(snapshot.at, officeState(snapshot), snapshot.approvals, work, companionSys(snapshot.sys)));
    }
    if (path === "/api/v1/tablet/feed") {
      // The restricted tablet feed: readings and counts only, read-only. The operator, the tablet login, or a viewer
      // account the owner has named in MC_TABLET_VIEWERS may read it. An ordinary viewer is refused, and so is every credential of a
      // collector, worker, companion or viewer device. It has no write counterpart.
      const user = userFromRequest(ctx, request);
      if (!user) return json({ error: "unauthorised" }, 401);
      if (user.role !== "operator" && !isTablet(user) && !ctx.config.tabletViewers?.has(user.email.toLowerCase())) return json({ error: "forbidden" }, 403);
      if (method !== "GET") return json({ error: "method_not_allowed" }, 405, new Headers({ allow: "GET" }));
      return json(await tabletFor(ctx)(), 200, new Headers({ "cache-control": "no-store" }));
    }
    if (path === "/api/v1/tablet/login" || path === "/api/v1/tablet/login/remove") return await tabletLoginRoute(ctx, request, path, method);
    if (path === "/api/v1/viewer-devices" || path.startsWith("/api/v1/viewer-devices/")) return await viewerDevices(ctx, request, path, method);
    if (path.startsWith("/api/v1/sys/")) {
      return await ctx.sys({
        request, path, json, read: () => readJson(request, 16 * 1024),
        operator: () => {
          const session = userFromRequest(ctx, request);
          return session?.role === "operator" ? session : null;
        },
      });
    }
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
    if (path === "/api/v1/timeline" || path === "/api/v1/mission-log") {
      return await ctx.timeline({ request, path, json, url, enabled: () => ctx.platform.enabled("agents"), operator: () => { const session = userFromRequest(ctx, request); return session?.role === "operator" ? session : null; } });
    }
    if (path === "/api/v1/energy" || path === "/api/v1/energy/recommendations") {
      return await ctx.energy({ request, path, json, url, operator: () => { const session = userFromRequest(ctx, request); return session?.role === "operator" ? session : null; } });
    }
    if (path.startsWith("/api/v1/integrations/")) {
      return await ctx.integrations({
        request, path, json,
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
        allowed: (user) => ctx.platform.allowed("assistant", user), read: () => readJson(request, path === "/api/v1/workspace/imports" ? 2_000_000 : /^\/api\/v1\/workspace\/manual\/[^/]+\/image$/.test(path) ? 4_500_000 : 256_000) });
    }
    if (path === ozoAskPrefix || path.startsWith(`${ozoAskPrefix}/`)) {
      return await ctx.ozoAsk({ request, path, json, user: () => userFromRequest(ctx, request), allowed: (user) => ctx.platform.allowed("assistant", user), read: () => readJson(request, 16 * 1024) });
    }
    if (path === ozoChatPrefix || path.startsWith(`${ozoChatPrefix}/`)) {
      return await ctx.ozoChat({ request, path, json, user: () => userFromRequest(ctx, request), allowed: (user) => ctx.platform.allowed("assistant", user), read: () => readJson(request, 16 * 1024) });
    }
    if (path === "/api/v1/briefing" || path.startsWith("/api/v1/briefing/")) {
      return await ctx.briefing({ request, path, json, user: () => userFromRequest(ctx, request), read: () => readJson(request, 2048) });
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
    ...(user.role === "operator" && ctx.config.energyDemo === true ? { energyDemo: true } : {}),
    email: user.email,
    role: user.role,
    ...(isTablet(user) ? { tablet: true } : {}),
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
  const refused = () => { if (request.headers.get("authorization")) ctx.sysStore.noteRefusal("collector_credential_refused"); };
  if (!initial) { refused(); return json({ error: "unauthorized" }, 401); }
  if (initial.revoked_at != null) { refused(); return json({ error: "revoked" }, 403); }
  const body = heartbeatOnly ? null : await readJson(request);
  if (!ctx.platform.enabled("fleet")) return json({ error: "not_found" }, 404);
  const collector = heartbeatOnly ? initial : collectorFromBearer(ctx, request);
  if (!collector || collector.revoked_at != null) return json({ error: "revoked" }, 403);
  const now = ctx.config.now?.() ?? Date.now();
  const normalized = body ? normalizeTelemetry(body, now) : null;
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
      // Keep the latest 200 by arrival, and always the newest sample by collection time (the one the health watch
      // reads), so a burst of late samples cannot push it out and make an older reading current again.
      ctx.db.prepare(
        `delete from telemetry where collector_id = ? and id in (
           select id from telemetry where collector_id = ? order by received_at desc, id desc limit -1 offset 200
         ) and id not in (
           select id from telemetry where collector_id = ? and collected_at <= received_at + 300000
           order by collected_at desc, received_at desc limit 1
         )`,
      ).run(collector.id, collector.id, collector.id);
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
  // Sys's network inventory (tailnet devices, listening ports) likewise, from either platform, never from a preview.
  let sysSources: { stored: boolean; error?: string } | undefined;
  if (body && Object.hasOwn(body, "sysSources")) {
    sysSources = !ctx.config.previewSession && !ctx.config.platformSimulation
      ? ingestSysSources(ctx.db, collector.id, body.sysSources, now)
      : { stored: false, error: "not_accepted" };
  }
  return json({
    ok: true,
    stored: Boolean(normalized),
    ...(monitoring && { monitoring }),
    ...(sysSources && { sysSources }),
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
  if (body.email.trim().toLowerCase() === TABLET_ACCOUNT) return json({ error: "Set the tablet login on Settings" }, 400);
  const created = createUser(ctx.db, body.email, body.password, "viewer");
  if (!created.ok) return json({ error: created.error }, 400);
  writeAudit(ctx.db, user.email, "Viewer created", body.email.trim().toLowerCase());
  return json({ id: created.id, role: "viewer" });
}

/** The Digital Office: read-only records (ids, states, times, routes, titles, costs). No prompts, inputs or outputs. */
const tabletBuilders = new WeakMap<Ctx, TabletFeedBuilder>();
function tabletFor(ctx: Ctx): TabletFeedBuilder {
  let builder = tabletBuilders.get(ctx);
  if (!builder) {
    builder = createTabletFeed({
      db: ctx.db, dataDir: ctx.config.dataDir, clock: () => ctx.config.now?.() ?? Date.now(),
      simulated: ctx.config.previewSession === true || ctx.config.platformSimulation === true,
      snapshot: () => (ctx.platform.enabled("agents") ? officeSnapshot(ctx) : null),
      overview: () => ctx.integrations.overview(),
      fleetEnabled: () => ctx.platform.enabled("fleet"),
    });
    tabletBuilders.set(ctx, builder);
  }
  return builder;
}

function officeSnapshot(ctx: Ctx): OfficeSnapshot & Record<string, unknown> {
  const now = (ctx.config.now ?? Date.now)();
  return {
    at: now,
    ozo: ctx.ozo.snapshot(),
    workers: ctx.workerStore.list().filter((w) => w.revokedAt === null).map((w) => ({ id: w.id, name: w.name, online: w.online, lastSeen: w.lastSeen, resources: w.resources, executors: w.executors ?? [] })),
    ...mergeOffice(ctx.agents.office(), ctx.workspace.office()),
    monitoring: latestMonitoring(ctx.db, now),
    windowsSecurity: latestWindowsSecurity(ctx.db, now),
    // Stable, no free text: whether a genuine open Sys incident exists and how severe. The office keys on this.
    sys: ctx.sysStore.office(),
    // Counts for the tablet kiosk: numbers only.
    kiosk: kioskCounts(ctx.db, now),
  } as unknown as OfficeSnapshot & Record<string, unknown>;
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
/** Operator only, behind deviceAdmin: whether the tablet login exists, setting its password, and removing it. */
async function tabletLoginRoute(ctx: Ctx, request: Request, path: string, method: string): Promise<Response> {
  const user = deviceAdmin(ctx, request);
  if (isResponse(user)) return user;
  const remove = path.endsWith("/remove");
  if (method === "GET" && !remove) return json(tabletLogin(ctx.db));
  if (method !== "POST") return json({ error: "not_found" }, 404);
  const body = (await readJson(request, 2048)) as { password?: unknown };
  if (userFromRequest(ctx, request)?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
  if (remove) removeTabletLogin(ctx.db, user);
  else {
    const set = setTabletLogin(ctx.db, typeof body.password === "string" ? body.password : "", user);
    if (!set.ok) return json({ error: set.error }, 400);
  }
  return json(tabletLogin(ctx.db));
}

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
  const body = (await readJson(request, 2048)) as { name?: unknown; expiresInDays?: unknown; work?: unknown };
  if (userFromRequest(ctx, request)?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
  if (path === "/api/v1/companion-credentials") {
    if (body.expiresInDays !== undefined && typeof body.expiresInDays !== "number") return json({ error: "invalid_expiry" }, 400);
    // The work scope is set here and nowhere else: rotating keeps it, and nothing can add it to a credential later.
    if (body.work !== undefined && typeof body.work !== "boolean") return json({ error: "invalid_work" }, 400);
    const created = ctx.companion.create({ name: typeof body.name === "string" ? body.name : "", expiresInDays: body.expiresInDays as number | undefined, work: body.work === true }, user);
    if ("error" in created) return json({ error: created.error }, created.error === "capacity" ? 409 : created.error === "unavailable" ? 503 : 400);
    return json(created, 201);
  }
  const action = /^\/api\/v1\/companion-credentials\/(cc-[0-9a-f]{16})\/(rotate|revoke)$/.exec(path);
  if (action?.[2] === "rotate") {
    const rotated = ctx.companion.rotate(action[1]!, user);
    if ("error" in rotated) return json({ error: rotated.error }, { not_found: 404, not_creator: 403, expired: 409, unavailable: 503 }[rotated.error]);
    return json(rotated);
  }
  if (action?.[2] === "revoke") {
    const id = action[1]!;
    if (!ctx.companion.list().some((c) => c.id === id)) return json({ error: "not_found" }, 404);
    // The revocation and the withdrawal of what the credential started (running chains, waiting proposals and next steps) are
    // one transaction: both happen or neither does. Repeating the revoke of an already revoked credential runs the withdrawal
    // again (it only acts on what is still live), so a cut-short earlier attempt can be finished.
    const db = ctx.db;
    const own = !db.isTransaction;
    if (own) db.exec("begin immediate");
    let fresh = false;
    // The marker (revoked_at) is durable whatever happens to the withdrawal: a failure to stop running work is reported, never
    // hidden, and the worker routes refuse every step of the chain while the marker stands.
    let stillRunning = 0;
    let withdrawalError: string | null = null;
    try {
      fresh = ctx.companion.revoke(id, user.email);
      try { stillRunning = ctx.workspace.companionWork?.revoked(id, user.email).failed ?? 0; } catch (error) {
        withdrawalError = error instanceof Error ? error.message : "unknown";
        writeAudit(db, user.email, "Companion work could not be fully withdrawn", `${id}: ${withdrawalError}. Revoke it again to finish.`);
      }
      if (own) db.exec("commit");
    } catch (error) { if (own && db.isTransaction) db.exec("rollback"); throw error; }
    if (stillRunning > 0 || withdrawalError !== null) {
      return json({ error: "withdrawal_incomplete", revoked: true, stillRunning, message: "The device is revoked, but not all of its work could be stopped. Every step of that work is refused from now on. Revoke it again to finish stopping it." }, 503);
    }
    return json(fresh ? { ok: true } : { ok: true, repeated: true });
  }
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
    return json({ hostId: ctx.companion.hostId(), credential: { id: auth.credential.id, name: auth.credential.name, expiresAt: auth.credential.expiresAt }, scopes: companionScopesFor(auth.credential) });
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
  if (route.startsWith("work/")) {
    // Without the work scope every work route is simply not there. Then the same gates the workspace applies.
    if (!auth.credential.canWork || !ctx.platform.enabled("agents")) return json({ error: "not_found" }, 404);
    const worker = acting();
    if (!worker || !ctx.platform.allowed("assistant", worker)) return json({ error: "not_found" }, 404);
    const work = ctx.workspace.companionWork;
    if (!work) return json({ error: "not_available", message: "Delegated execution is switched off on this host." }, 409);
    // Checked again after the body has been read and inside each transaction that starts, stops or approves anything.
    const gates = () => { if (!ctx.platform.enabled("agents")) return false; const u = acting(); return u !== null && ctx.platform.allowed("assistant", u); };
    return await work.handle({ route: route.slice("work/".length), method, url, credentialId: auth.credential.id, acting, gates, json, body: () => (method === "POST" ? readJson(request, 16384) : Promise.resolve({})) });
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
    return await ctx.ozo.handle({ request, path: `/api/v1/ozo/${sub}`, url, json, user: acting, device: true,
      allowed: (user) => ctx.platform.allowed("assistant", user), read: async () => forwarded });
  }
  return json({ error: "not_found" }, 404);
}

/** The office shows agent tasks and AI workspace activity together. Both are real records; neither is invented. */
function mergeOffice<T extends { tasks: unknown[]; runs: unknown[]; reviews: unknown[] }>(agents: T, workspace: { tasks: object[]; runs: object[]; reviews: object[] }): T {
  return { ...agents, tasks: [...agents.tasks, ...workspace.tasks], runs: [...agents.runs, ...workspace.runs], reviews: [...agents.reviews, ...workspace.reviews] };
}
