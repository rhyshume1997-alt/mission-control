import { parseEnergyConfig } from "../energy/config-file.ts";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkUrl } from "./integration-http.ts";
import { homeConfigSchema } from "../integrations/home.ts";

export type HostConfig = {
  dataDir: string;
  /** Sandbox only. Production Docker must leave this false. */
  previewSession: boolean;
  sessionMs: number;
  operatorEmail: string;
  operatorPassword: string | null;
  publicOrigin?: string;
  platformSimulation?: boolean;
  networkLive?: boolean;
  hardwareGrants?: ReadonlySet<string>;
  /** Emails of viewer accounts the owner has authorised for the tablet feed (MC_TABLET_VIEWERS). An ordinary viewer is refused. */
  tabletViewers?: ReadonlySet<string>;
  /** Test and replay hooks only. Production leaves both unset. */
  hardwareLimits?: Partial<import("./hardware.ts").HardwareLimits>;
  now?: () => number;
  /** Local AI runtime probing and controlled actions. Both default off and are never on in preview or simulation. */
  aiRuntimeLive?: boolean;
  aiActionsLive?: boolean;
  /** Test hook only: a local test double for the runtime transport. */
  /** Non-fixture agent adapters. Default off and never on in preview or simulation. */
  agentsLive?: boolean;
  /** Live read-only business integrations. Default off and never on in preview or simulation. */
  businessLive?: boolean;
  /** Directory of owner-placed credential files, one per workspace and integration. Never inside an API. */
  integrationSecretDir?: string;
  /** A loopback Ollama for the AI workspace when Mission Control runs on the same machine (http://127.0.0.1:11434). */
  workspaceOllama?: string;
  /** Test seam: the heavy-app check for Ozo's small local model. Production lists running processes. */
  ozoHeavyApp?: () => Promise<string | null> | string | null;
  /** Names of the Ozo projects whose chats count as creative (MC_OZO_CREATIVE_PROJECTS, comma separated). Default: RDH Coaching. */
  creativeProjects?: string[];
  /** Test hook only: replaces which tools are cleared for companion work, to exercise the reviewed-chain mechanics. Never set from the environment. */
  /** Test hook only: switches on next steps from device work, which are off in this version. */
  companionHops?: boolean;
  companionClearance?: Record<string, { ok: true; basis: string } | { ok: false; why: string }>;
  /** Test seam: the render check for creative hand-offs. Production looks for a Remotion render in the process list. */
  creativeRenderBusy?: () => Promise<string | null> | string | null;
  /**
   * Delegated work from chats: the agent that receives it (MC_EXEC_AGENT) and the repositories it may name
   * (MC_EXEC_REPOS, "id:project,id:project"). The desktop worker still decides the paths; these are ids only.
   */
  execAgent?: string;
  execRepos?: { id: string; project: string }[];
  /** Develop access (agents editing a branch). Off unless MC_EXEC_DEVELOP=1, and never in preview or simulation. */
  execDevelop?: boolean;
  /** Test hook only: replaces the guarded network client with a local double. */
  businessFetcher?: import("./integration-http.ts").Fetcher;
  /** Test hook only: memory evidence for local-model dispatch. Production derives it from authorised hardware observations. */
  agentsMemory?: () => import("../ai/estimator.ts").MemoryEvidence | null;
  aiTransport?: (endpoint: string, timeoutMs: number) => import("../ai/ollama.ts").Transport;
  /** Cloud model providers for agents (v1.5). Default off, never on in preview or simulation, and needs agentsLive as well. */
  agentsCloudLive?: boolean;
  /** Desktop worker execution (v1.6). Default off, never on in preview or simulation, and needs agentsLive as well. */
  agentsWorkerLive?: boolean;
  /** Test hook only: replaces the guarded client for cloud model requests with a local double. */
  agentsCloudFetcher?: import("./integration-http.ts").Fetcher;
  /**
   * The n8n automation centre: n8n's address and a read-only API key. The key comes from a file (preferred) or the
   * environment, is read on the server only, and is never returned or logged. Unset means "not configured".
   */
  n8n?: import("./n8n-client.ts").N8nConfig;
  /** Test hook only: replaces the guarded network client for n8n with a local double. */
  n8nFetcher?: import("./integration-http.ts").Fetcher;
  /**
   * Home Assistant (read only): its address, which entities mean what, and the owner's tariff, from a JSON file
   * (MC_HOME_CONFIG_FILE); and a long-lived token from a file (MC_HA_TOKEN_FILE). Unset means "not configured".
   */
  home?: import("./home-client.ts").HomeServerConfig;
  /** Test hooks only: a local double for the Home Assistant client, or recorded-shape fixture states (never real). */
  homeFetcher?: import("./integration-http.ts").Fetcher;
  homeFixtureStates?: unknown;
  /** The owner's energy file (MC_ENERGY_CONFIG_FILE): tariff, computer power assumptions, battery what-if, notification switches. A bad file is reported, never half-used. */
  energyConfig?: { ok: true; config: import("../energy/config-file.ts").EnergyConfig } | { ok: false; error: string };
  /** Allow the clearly labelled energy demonstration preview. Only ever on in a preview or simulated host (MC_ENERGY_DEMO=1). */
  energyDemo?: boolean;
  /** Run the agent scheduler and dispatcher ticker. On in a production build only; tests opt in explicitly. */
  agentsTicker?: boolean;
};


function n8nFromEnv(env: NodeJS.ProcessEnv, live: boolean): HostConfig["n8n"] {
  const url = env.MC_N8N_URL?.trim();
  if (!live || !url) return undefined;
  const checked = checkUrl({ url, rule: "owner_service" }, []);
  if (!checked.ok) throw new Error(`MC_N8N_URL is not accepted: ${checked.reason}`);
  const file = env.MC_N8N_API_KEY_FILE?.trim();
  const key = env.MC_N8N_API_KEY?.trim();
  return { baseUrl: url.replace(/\/+$/, ""), ...(file ? { apiKeyFile: file } : key ? { apiKey: key } : {}) };
}

function homeFromEnv(env: NodeJS.ProcessEnv, live: boolean): HostConfig["home"] {
  const file = env.MC_HOME_CONFIG_FILE?.trim();
  if (!live || !file) return undefined;
  const parsed = homeConfigSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
  if (!parsed.success) throw new Error("MC_HOME_CONFIG_FILE is not a valid home configuration");
  const checked = checkUrl({ url: parsed.data.haUrl, rule: "owner_service" }, []);
  if (!checked.ok) throw new Error(`The Home Assistant address is not accepted: ${checked.reason}`);
  const tokenFile = env.MC_HA_TOKEN_FILE?.trim();
  return { home: { ...parsed.data, haUrl: parsed.data.haUrl.replace(/\/+$/, "") }, ...(tokenFile ? { tokenFile } : {}) };
}

function energyConfigFromEnv(env: NodeJS.ProcessEnv, live: boolean): HostConfig["energyConfig"] {
  const file = env.MC_ENERGY_CONFIG_FILE?.trim();
  if (!live || !file) return undefined;
  try { return parseEnergyConfig(JSON.parse(readFileSync(file, "utf8"))); } catch { return { ok: false, error: "The energy file could not be read as JSON." }; }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): HostConfig {
  const hours = Number(env.MC_SESSION_HOURS ?? 12);
  const sessionHours = Number.isFinite(hours) ? Math.min(168, Math.max(1, hours)) : 12;
  const password = (env.MC_OPERATOR_PASSWORD_FILE
    ? readFileSync(env.MC_OPERATOR_PASSWORD_FILE, "utf8").replace(/\r?\n$/, "")
    : env.MC_OPERATOR_PASSWORD) || null;
  const previewSession = env.MC_PREVIEW_SESSION === "1";
  if (previewSession && env.NODE_ENV === "production") {
    throw new Error("Preview sessions are disabled in production");
  }
  if (password && (password.length < 10 || password.length > 200)) {
    throw new Error("Bootstrap password must be 10 to 200 characters");
  }
  const origin = env.MC_PUBLIC_ORIGIN ? new URL(env.MC_PUBLIC_ORIGIN) : undefined;
  if (origin && (origin.protocol !== "https:" || origin.origin !== env.MC_PUBLIC_ORIGIN)) {
    throw new Error("MC_PUBLIC_ORIGIN must be an HTTPS origin without a trailing slash");
  }
  return {
    dataDir: env.MC_DATA_DIR?.trim() || join(process.cwd(), "data"),
    previewSession,
    sessionMs: sessionHours * 60 * 60 * 1000,
    operatorEmail: (env.MC_OPERATOR_EMAIL?.trim() || "operator@localhost").toLowerCase(),
    operatorPassword: password,
    publicOrigin: origin?.origin,
    platformSimulation: env.NODE_ENV !== "production" && env.MC_PLATFORM_SIMULATION === "1",
    tabletViewers: new Set((env.MC_TABLET_VIEWERS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter((e) => /^[^\s@,]{1,64}@[^\s@,]{1,120}$/.test(e)).slice(0, 8)),
    hardwareGrants: new Set(!previewSession && env.MC_PLATFORM_SIMULATION !== "1" && env.MC_HARDWARE_LIVE === "1"
      ? (env.MC_HARDWARE_COLLECTORS ?? "").split(",").map((id) => id.trim()).filter((id) => /^[a-f0-9-]{36}$/.test(id)).slice(0,16)
      : []),
    agentsLive: !previewSession && env.MC_PLATFORM_SIMULATION !== "1" && env.MC_AGENTS_LIVE === "1",
    agentsTicker: env.NODE_ENV === "production" && !previewSession && env.MC_PLATFORM_SIMULATION !== "1",
    agentsCloudLive: !previewSession && env.MC_PLATFORM_SIMULATION !== "1" && env.MC_AGENTS_LIVE === "1" && env.MC_AGENTS_CLOUD_LIVE === "1",
    agentsWorkerLive: !previewSession && env.MC_PLATFORM_SIMULATION !== "1" && env.MC_AGENTS_LIVE === "1" && env.MC_AGENTS_WORKER_LIVE === "1",
    businessLive: !previewSession && env.MC_PLATFORM_SIMULATION !== "1" && env.MC_BUSINESS_LIVE === "1",
    integrationSecretDir: env.MC_INTEGRATION_SECRET_DIR?.trim() || undefined,
    workspaceOllama: env.MC_WS_OLLAMA_LOOPBACK?.trim() || undefined,
    execAgent: /^[a-z0-9][a-z0-9-]{2,39}$/.test(env.MC_EXEC_AGENT?.trim() ?? "") ? env.MC_EXEC_AGENT!.trim() : undefined,
    execRepos: (env.MC_EXEC_REPOS ?? "").split(",").map((p) => p.trim().split(":")).filter((p) => p.length === 2 && /^[a-z][a-z0-9-]{1,31}$/.test(p[0]!) && /^[a-z][a-z0-9-]{1,31}$/.test(p[1]!)).map(([id, project]) => ({ id: id!, project: project! })),
    creativeProjects: (env.MC_OZO_CREATIVE_PROJECTS ?? "RDH Coaching").split(",").map((p) => p.trim()).filter(Boolean),
    execDevelop: !previewSession && env.MC_PLATFORM_SIMULATION !== "1" && env.MC_EXEC_DEVELOP === "1",
    aiRuntimeLive: !previewSession && env.MC_PLATFORM_SIMULATION !== "1" && env.MC_AI_RUNTIME_LIVE === "1",
    aiActionsLive: !previewSession && env.MC_PLATFORM_SIMULATION !== "1" && env.MC_AI_RUNTIME_LIVE === "1" && env.MC_AI_ACTIONS_LIVE === "1",
    energyConfig: energyConfigFromEnv(env, !previewSession && env.MC_PLATFORM_SIMULATION !== "1"),
    home: homeFromEnv(env, !previewSession && env.MC_PLATFORM_SIMULATION !== "1"),
    energyDemo: env.MC_ENERGY_DEMO === "1" && (previewSession || env.MC_PLATFORM_SIMULATION === "1"),
    n8n: n8nFromEnv(env, !previewSession && env.MC_PLATFORM_SIMULATION !== "1"),
    networkLive: !previewSession && env.MC_PLATFORM_SIMULATION !== "1" && env.MC_NETWORK_LIVE === "1",
  };
}

export function ensureDataDir(config: HostConfig): void {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
}
