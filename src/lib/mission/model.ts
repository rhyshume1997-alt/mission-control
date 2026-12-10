import { z } from "zod";

/** The browser-side command check never sees a live infrastructure integration: Wake on LAN has no sender. */
export const PHASE1_INTEGRATION_LIVE = false as const;

export const VRAM_TOTAL_GB = 16;
export const STALE_AFTER_MS = 10 * 60 * 1000;

export const widgetIds = [
  "fleet",
  "compute",
  "memory",
  "network",
  "storage",
  "models",
  "automations",
  "sites",
  "github",
  "deploys",
  "alerts",
  "health",
] as const;

export type WidgetId = (typeof widgetIds)[number];
export type WidgetSpan = 1 | 2;

export type WidgetLayoutItem = {
  id: WidgetId;
  visible: boolean;
  span: WidgetSpan;
};

export type Origin = "demonstration" | "browser" | "record" | "collector" | "none";
export type Freshness = "current" | "stale" | "none";

export type CapabilityStatus =
  | "simulated"
  | "unavailable"
  | "manual"
  | "unsupported"
  | "local_only"
  | "live_browser"
  | "implemented";

export type Capability = {
  id: string;
  area: string;
  name: string;
  phase: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  status: CapabilityStatus;
  control: "none" | "locked";
  summary: string;
};

export type DeviceKind = "desktop" | "server" | "tablet" | "phone" | "nas" | "pi" | "other";

export type DeviceProvision =
  | "collector_missing"
  | "not_provisioned"
  | "unpaired"
  | "recorded";

export type DeviceRecord = {
  id: string;
  name: string;
  kind: DeviceKind;
  os: string;
  hardware: string;
  memoryNote: string;
  storageNote: string;
  role: string;
  provision: DeviceProvision;
  protected: boolean;
};

export type BusinessRecord = {
  id: string;
  name: string;
  website: string;
  notes: string;
};

export type ShortcutRecord = {
  id: string;
  businessId: string;
  label: string;
  href: string;
};

export type BackupResult = "success" | "failed" | "untested";

export type BackupRecord = {
  id: string;
  target: string;
  result: BackupResult;
  note: string;
  recordedAt: number;
};

export type AgentNote = {
  id: string;
  agent: string;
  text: string;
  recordedAt: number;
};

export type AuditRecord = {
  id: string;
  action: string;
  detail: string;
  at: number;
};

export type DataMode = "demo" | "actual";

const defaultSpan: Record<WidgetId, WidgetSpan> = {
  fleet: 2,
  compute: 2,
  memory: 1,
  network: 1,
  storage: 1,
  models: 1,
  automations: 1,
  sites: 1,
  github: 1,
  deploys: 1,
  alerts: 1,
  health: 2,
};

export const widgetLabels: Record<WidgetId, string> = {
  fleet: "Fleet",
  compute: "Compute",
  memory: "Memory",
  network: "Network",
  storage: "Storage",
  models: "Models",
  automations: "Automations",
  sites: "Sites",
  github: "GitHub",
  deploys: "Deploys",
  alerts: "Alerts",
  health: "Health history",
};

export function defaultLayout(): WidgetLayoutItem[] {
  return widgetIds.map((id) => ({
    id,
    visible: true,
    span: defaultSpan[id],
  }));
}

export function sanitizeLayout(input: unknown): WidgetLayoutItem[] {
  const defaults = defaultLayout();
  if (!Array.isArray(input)) return defaults;
  const known = new Set<string>(widgetIds);
  const seen = new Set<string>();
  const next: WidgetLayoutItem[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") continue;
    const row = item as { id?: unknown; visible?: unknown; span?: unknown };
    if (typeof row.id !== "string" || !known.has(row.id) || seen.has(row.id)) continue;
    const id = row.id as WidgetId;
    seen.add(id);
    const span: WidgetSpan = row.span === 1 ? 1 : row.span === 2 ? 2 : defaultSpan[id];
    next.push({ id, visible: row.visible !== false, span });
  }
  for (const item of defaults) {
    if (!seen.has(item.id)) next.push(item);
  }
  return next;
}

export function moveItem(
  items: WidgetLayoutItem[],
  id: WidgetId,
  direction: -1 | 1,
): WidgetLayoutItem[] {
  const list = sanitizeLayout(items);
  const index = list.findIndex((item) => item.id === id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= list.length) return list;
  const next = list.slice();
  const current = next[index];
  const swap = next[target];
  if (!current || !swap) return list;
  next[index] = swap;
  next[target] = current;
  return next;
}

export function toggleVisible(items: WidgetLayoutItem[], id: WidgetId): WidgetLayoutItem[] {
  return sanitizeLayout(items).map((item) =>
    item.id === id ? { ...item, visible: !item.visible } : item,
  );
}

export function cycleSpan(items: WidgetLayoutItem[], id: WidgetId): WidgetLayoutItem[] {
  return sanitizeLayout(items).map((item) =>
    item.id === id ? { ...item, span: item.span === 1 ? 2 : 1 } : item,
  );
}

export type LayoutPreset = "command" | "telemetry" | "business" | "compact";

const presetVisibility: Record<LayoutPreset, WidgetId[]> = {
  command: [...widgetIds],
  telemetry: ["fleet", "compute", "memory", "network", "storage", "health"],
  business: ["sites", "github", "deploys", "alerts", "automations"],
  compact: ["fleet", "alerts", "models", "health"],
};

export function applyPreset(preset: LayoutPreset): WidgetLayoutItem[] {
  const visible = new Set(presetVisibility[preset]);
  return defaultLayout()
    .map((item) => ({ ...item, visible: visible.has(item.id) }))
    .sort((a, b) => {
      const ai = presetVisibility[preset].indexOf(a.id);
      const bi = presetVisibility[preset].indexOf(b.id);
      if (ai === -1 && bi === -1) return 0;
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });
}

/** Unit wave in 0..1, deterministic. */
export function wave(tick: number, salt: number): number {
  const mixed = Math.sin(tick * 0.55 + salt) * 0.5 + Math.sin(tick * 0.17 + salt * 1.7) * 0.5;
  return (mixed + 1) / 2;
}

export type WorkstationDemo = {
  cpu: number;
  cpuTemp: number;
  gpu: number;
  gpuTemp: number;
  vram: number;
  ram: number;
  netIn: number;
  netOut: number;
};

export function demoWorkstation(tick: number): WorkstationDemo {
  return {
    cpu: Math.round(18 + wave(tick, 1) * 44),
    cpuTemp: Math.round(48 + wave(tick, 2) * 22),
    gpu: Math.round(6 + wave(tick, 3) * 42),
    gpuTemp: Math.round(42 + wave(tick, 4) * 24),
    vram: Math.round((5.1 + wave(tick, 5) * 4.6) * 10) / 10,
    ram: Math.round(28 + wave(tick, 6) * 24),
    netIn: Math.round(wave(tick, 7) * 80 * 10) / 10,
    netOut: Math.round(wave(tick, 8) * 18 * 10) / 10,
  };
}

export function demoHealth(tick: number): { index: number; score: number }[] {
  return Array.from({ length: 24 }, (_, index) => ({
    index,
    score: Math.round(78 + wave(tick + index, 2.2) * 18),
  }));
}

export function demoModelTps(tick: number): number {
  return Math.round(42 + wave(tick, 4.2) * 28);
}

export type DemoAutomation = {
  id: string;
  name: string;
  state: "ok" | "failed" | "idle";
  duration: string;
  schedule: string;
};

export function demoAutomations(tick: number): DemoAutomation[] {
  const failed = wave(tick, 9) > 0.92;
  return [
    {
      id: "sample-export",
      name: "sample: nightly export",
      state: "ok",
      duration: "2m",
      schedule: "02:00",
    },
    {
      id: "sample-digest",
      name: "sample: status digest",
      state: failed ? "failed" : "ok",
      duration: "40s",
      schedule: "Hourly",
    },
    {
      id: "sample-inbox",
      name: "sample: inbox sort",
      state: "idle",
      duration: "—",
      schedule: "Manual",
    },
  ];
}

export function classifyFreshness(observedAt: number | null, now: number): Freshness {
  if (observedAt == null || now <= 0) return "none";
  if (now - observedAt > STALE_AFTER_MS) return "stale";
  return "current";
}

export function markLabel(origin: Origin, freshness: Freshness): string {
  if (origin === "none" || freshness === "none") return "Unavailable";
  if (freshness === "stale" && origin === "demonstration") return "Stale · simulated";
  if (freshness === "stale" && origin === "collector") return "Stale · collector";
  if (freshness === "stale") return "Stale";
  if (origin === "demonstration") return "Simulated";
  if (origin === "browser") return "Live";
  if (origin === "collector") return "Collector";
  return "Recorded";
}

export function markKind(
  origin: Origin,
  freshness: Freshness,
): "unavailable" | "stale" | "simulated" | "live" | "recorded" {
  if (origin === "none" || freshness === "none") return "unavailable";
  if (freshness === "stale") return "stale";
  if (origin === "demonstration") return "simulated";
  if (origin === "browser" || origin === "collector") return "live";
  return "recorded";
}

export function commandAllowed(input: {
  adminUnlocked: boolean;
  integrationLive: boolean;
  explicitlyConfirmed: boolean;
}): boolean {
  return input.adminUnlocked && input.integrationLive && input.explicitlyConfirmed;
}

export function cpuAlert(
  cpu: number | null,
  threshold: number,
  origin: Origin,
): { fired: boolean; message: string } {
  if (cpu == null || origin === "none") {
    return { fired: false, message: "No signal to evaluate." };
  }
  if (cpu >= threshold) {
    const prefix = origin === "demonstration" ? "Demonstration only. " : "";
    return { fired: true, message: `${prefix}CPU ${cpu}% is at or above ${threshold}%.` };
  }
  return {
    fired: false,
    message:
      origin === "demonstration"
        ? "Demonstration CPU is under the threshold."
        : "Under the threshold.",
  };
}

export function canRemoveDevice(device: { protected: boolean }): boolean {
  return !device.protected;
}

export function safeHttpUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 300) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return url.toString();
}

export function endpointReminderOk(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.length > 160) return false;
  if (/[@\s]|token|key=|secret|bearer|password/i.test(trimmed)) return false;
  return /^(https?:\/\/)?[a-z0-9.-]+(:\d+)?(\/[a-z0-9._~:/?#[\]@!$&'()*+,;=%-]*)?$/i.test(
    trimmed,
  );
}

export const deviceDraftSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(60),
  kind: z.enum(["desktop", "server", "tablet", "phone", "nas", "pi", "other"]),
  os: z.string().trim().max(80),
  hardware: z.string().trim().max(160),
  memoryNote: z.string().trim().max(80),
  storageNote: z.string().trim().max(80),
  role: z.string().trim().max(160),
});

export const backupDraftSchema = z.object({
  target: z.string().trim().min(1, "Target is required").max(80),
  result: z.enum(["success", "failed", "untested"]),
  note: z.string().trim().max(240),
});

export const noteDraftSchema = z.object({
  agent: z.string().trim().min(1).max(40),
  text: z.string().trim().min(1, "Note is required").max(280),
});

export const shortcutDraftSchema = z.object({
  label: z.string().trim().min(1, "Label is required").max(40),
  href: z.string().trim().min(1),
});

export function defaultDevices(): DeviceRecord[] {
  return [
    {
      id: "workstation",
      name: "Workstation",
      kind: "desktop",
      os: "Windows 11",
      hardware: "AMD Ryzen · NVIDIA RTX 5080 16GB · two 4K displays",
      memoryNote: "Not recorded",
      storageNote: "Not recorded",
      role: "Gaming, editing, development, local AI",
      provision: "collector_missing",
      protected: true,
    },
    {
      id: "lenovo",
      name: "Lenovo IdeaPad 3",
      kind: "server",
      os: "Ubuntu Server — not installed",
      hardware: "Intel Core i5-1235U",
      memoryNote: "8GB DDR4",
      storageNote: "256GB SSD",
      role: "Planned always-on host for this dashboard",
      provision: "not_provisioned",
      protected: true,
    },
    {
      id: "tab-a8",
      name: "Galaxy Tab A8",
      kind: "tablet",
      os: "Android",
      hardware: "10.5 in · 1920×1200 · landscape panel",
      memoryNote: "Not recorded",
      storageNote: "Not recorded",
      role: "Touch dashboard. Does not run models or collectors.",
      provision: "unpaired",
      protected: true,
    },
    {
      id: "iphone",
      name: "iPhone",
      kind: "phone",
      os: "iOS",
      hardware: "Model not recorded",
      memoryNote: "Not recorded",
      storageNote: "Not recorded",
      role: "Remote access planned through Tailscale",
      provision: "unpaired",
      protected: true,
    },
  ];
}

export function defaultBusinesses(): BusinessRecord[] {
  return [
    { id: "rdh", name: "RDH Coaching", website: "", notes: "" },
    { id: "build-ai-here", name: "Build AI Here", website: "", notes: "" },
    { id: "tolra", name: "Tolra", website: "", notes: "" },
    { id: "jnr", name: "JNR Engineering", website: "", notes: "" },
    { id: "marpet", name: "Marpet Fabrications", website: "", notes: "" },
    {
      id: "clients",
      name: "Client websites",
      website: "",
      notes:
        "Keep client production separate from the homelab. Future monitoring stays read-only.",
    },
  ];
}

export const provisionLabel: Record<DeviceProvision, string> = {
  collector_missing: "Collector not installed",
  not_provisioned: "Not provisioned",
  unpaired: "Not paired",
  recorded: "Recorded only",
};

export const capabilityRegister: Capability[] = [
  {
    id: "local-profile",
    area: "Security",
    name: "Operator profile",
    phase: 1,
    status: "local_only",
    control: "none",
    summary: "Name, theme, and layout stay in this browser until a session syncs them to SQLite. The operator name is still not an identity by itself.",
  },
  {
    id: "browser-link",
    area: "Network",
    name: "This browser link",
    phase: 1,
    status: "live_browser",
    control: "none",
    summary: "Online or offline is read from this browser only. It is not homelab reachability.",
  },
  {
    id: "wake-lock",
    area: "Tablet",
    name: "Screen wake lock",
    phase: 1,
    status: "live_browser",
    control: "none",
    summary: "Uses the browser Wake Lock API when the device allows it. Fully Kiosk can keep the panel awake if the API is refused.",
  },
  {
    id: "widget-layout",
    area: "Overview",
    name: "Widget layout",
    phase: 1,
    status: "implemented",
    control: "none",
    summary: "Visibility, order, width, and presets sync with the signed-in profile. This browser keeps a copy if the server is unreachable.",
  },
  {
    id: "authentication",
    area: "Security",
    name: "Authentication",
    phase: 2,
    status: "implemented",
    control: "none",
    summary:
      "SQLite sessions use scrypt passwords, httpOnly cookies, expiry, and an operator or viewer role. Google, X, and other external accounts are not connected. A sandbox preview session exists only when MC_PREVIEW_SESSION=1.",
  },
  {
    id: "audit-log",
    area: "Security",
    name: "Audit log",
    phase: 2,
    status: "implemented",
    control: "none",
    summary:
      "Sign-in, collector registration, backup, and restore are written to the server audit log. The browser notebook is still a local copy and is not tamper-evident.",
  },
  {
    id: "secret-storage",
    area: "Security",
    name: "Secret storage",
    phase: 4,
    status: "unavailable",
    control: "locked",
    summary:
      "Operator passwords are stored as scrypt hashes. Third-party API keys are still refused. There is no general secret vault.",
  },
  {
    id: "admin-commands",
    area: "Security",
    name: "Administrative commands",
    phase: 5,
    status: "unavailable",
    control: "locked",
    summary: "Wake-on-LAN, workflow runs, and other mutations stay refused. Unlocking the preference cannot authorise them.",
  },
  {
    id: "device-registry",
    area: "Fleet",
    name: "Device registry",
    phase: 2,
    status: "implemented",
    control: "none",
    summary:
      "Machines are explicit records and sync with the session. Collectors are separate and use a one-time token. Nothing is discovered on the network.",
  },
  {
    id: "windows-collector",
    area: "Fleet",
    name: "Windows collector",
    phase: 2,
    status: "implemented",
    control: "none",
    summary:
      "The Windows collector can report CPU, RAM, storage, network, and NVIDIA SMI fields when those commands succeed. Missing sensors stay null. It is not installed on a machine from this environment.",
  },
  {
    id: "ubuntu-collector",
    area: "Fleet",
    name: "Ubuntu collector",
    phase: 2,
    status: "implemented",
    control: "none",
    summary:
      "The Ubuntu collector reads /proc, sysfs temperatures, and optional docker ps output. It is not running on the Lenovo, which is still not provisioned.",
  },
  {
    id: "nvidia-smi",
    area: "Local AI",
    name: "NVIDIA GPU telemetry",
    phase: 2,
    status: "implemented",
    control: "none",
    summary:
      "The Windows collector shells out to nvidia-smi for temperature, utilisation, power, and VRAM. This environment did not query a GPU. Absent output stays null.",
  },
  {
    id: "docker",
    area: "Fleet",
    name: "Docker",
    phase: 2,
    status: "unsupported",
    control: "locked",
    summary:
      "The dashboard container does not receive the Docker socket, and there is no management API. Container health, if any, comes from the host collector.",
  },
  {
    id: "docker-health",
    area: "Fleet",
    name: "Docker container health",
    phase: 2,
    status: "implemented",
    control: "none",
    summary:
      "The Ubuntu collector may run docker ps on the host. If the CLI is missing or refused, the field is omitted. The dashboard never mounts the socket.",
  },
  {
    id: "netdata",
    area: "Fleet",
    name: "Netdata",
    phase: 2,
    status: "manual",
    control: "none",
    summary: "Not the default. An 8GB host is better served by a small psutil agent than a full Netdata stack.",
  },
  {
    id: "ollama",
    area: "Local AI",
    name: "Ollama",
    phase: 3,
    status: "unavailable",
    control: "locked",
    summary: "No local endpoint is contacted. Chat stays disabled so this UI cannot pretend to answer.",
  },
  {
    id: "lm-studio",
    area: "Local AI",
    name: "LM Studio",
    phase: 3,
    status: "manual",
    control: "locked",
    summary: "Documented as a future localhost API. Not connected.",
  },
  {
    id: "open-webui",
    area: "Local AI",
    name: "Open WebUI",
    phase: 3,
    status: "manual",
    control: "none",
    summary: "Shortcut only, once you record a private URL. The URL is not fetched.",
  },
  {
    id: "comfyui",
    area: "Local AI",
    name: "ComfyUI",
    phase: 3,
    status: "unavailable",
    control: "none",
    summary: "Image history is empty because no generation service is connected.",
  },
  {
    id: "whisper",
    area: "Local AI",
    name: "Whisper",
    phase: 3,
    status: "unavailable",
    control: "none",
    summary: "Transcription history is empty. No audio is uploaded.",
  },
  {
    id: "litellm",
    area: "Local AI",
    name: "LiteLLM",
    phase: 3,
    status: "manual",
    control: "locked",
    summary: "A proxy in front of local and hosted models is a later option. Not configured.",
  },
  {
    id: "model-catalog",
    area: "Local AI",
    name: "Model catalog",
    phase: 1,
    status: "simulated",
    control: "none",
    summary: "Example models that can fit in 16GB VRAM. They are not an inventory of installed weights.",
  },
  {
    id: "claude-code",
    area: "Agents",
    name: "Claude Code",
    phase: 3,
    status: "unsupported",
    control: "none",
    summary: "No official telemetry API for desktop sessions. Use a manual note if you want a local log.",
  },
  {
    id: "codex",
    area: "Agents",
    name: "OpenAI Codex",
    phase: 3,
    status: "unsupported",
    control: "none",
    summary: "No session telemetry is available to this dashboard.",
  },
  {
    id: "chatgpt",
    area: "Agents",
    name: "ChatGPT",
    phase: 4,
    status: "manual",
    control: "none",
    summary: "Usage and limits stay in the vendor account. Not linked.",
  },
  {
    id: "grok",
    area: "Agents",
    name: "Grok",
    phase: 4,
    status: "manual",
    control: "locked",
    summary: "The xAI API is not called from this app. Local notes only.",
  },
  {
    id: "gemini",
    area: "Agents",
    name: "Gemini",
    phase: 4,
    status: "manual",
    control: "none",
    summary: "Not linked. No token or cost figures are invented.",
  },
  {
    id: "custom-agents",
    area: "Agents",
    name: "Custom agent notes",
    phase: 1,
    status: "local_only",
    control: "none",
    summary: "You can append a note. It is not an execution and no agent is running.",
  },
  {
    id: "workspaces",
    area: "Business",
    name: "Business workspaces",
    phase: 1,
    status: "local_only",
    control: "none",
    summary: "Names, notes, and optional website URLs are configuration. URLs are not monitored.",
  },
  {
    id: "uptime",
    area: "Business",
    name: "Website uptime",
    phase: 4,
    status: "unavailable",
    control: "none",
    summary: "No probe runs. Customer sites stay unread until you add a read-only check.",
  },
  {
    id: "domain-ssl",
    area: "Business",
    name: "Domain and SSL expiry",
    phase: 4,
    status: "unavailable",
    control: "none",
    summary: "Expiry dates are not looked up.",
  },
  {
    id: "github",
    area: "Business",
    name: "GitHub",
    phase: 4,
    status: "unavailable",
    control: "locked",
    summary: "No token is stored. Pull requests, commits, and checks are unavailable.",
  },
  {
    id: "vercel",
    area: "Business",
    name: "Vercel",
    phase: 4,
    status: "unavailable",
    control: "locked",
    summary: "Deployments are not read. Sample rows in demonstration mode use example.invalid.",
  },
  {
    id: "cloudflare",
    area: "Business",
    name: "Cloudflare",
    phase: 4,
    status: "unavailable",
    control: "locked",
    summary: "Not connected. Planned as read-only.",
  },
  {
    id: "supabase",
    area: "Business",
    name: "Supabase",
    phase: 4,
    status: "unavailable",
    control: "locked",
    summary: "Not connected. Keep project credentials off this device.",
  },
  {
    id: "neon",
    area: "Business",
    name: "Neon",
    phase: 4,
    status: "unavailable",
    control: "locked",
    summary: "Not connected.",
  },
  {
    id: "analytics",
    area: "Business",
    name: "Google Analytics",
    phase: 4,
    status: "unavailable",
    control: "locked",
    summary: "Not connected.",
  },
  {
    id: "stripe",
    area: "Business",
    name: "Stripe",
    phase: 4,
    status: "unavailable",
    control: "locked",
    summary: "Billing stays separate from the homelab. If it is ever connected, access stays read-only.",
  },
  {
    id: "shortcuts",
    area: "Business",
    name: "Application shortcuts",
    phase: 1,
    status: "local_only",
    control: "none",
    summary: "http and https links you save open in a new tab. They are not integrations.",
  },
  {
    id: "n8n-read",
    area: "Automation",
    name: "n8n history",
    phase: 4,
    status: "unavailable",
    control: "none",
    summary: "Workflows, failures, and schedules are not read from an n8n instance.",
  },
  {
    id: "n8n-run",
    area: "Automation",
    name: "n8n execution",
    phase: 5,
    status: "unavailable",
    control: "locked",
    summary: "Run and approval controls are disabled. A future command needs an explicit grant and still defaults to deny.",
  },
  {
    id: "tailscale",
    area: "Network",
    name: "Tailscale",
    phase: 5,
    status: "unavailable",
    control: "none",
    summary: "Private HTTPS setup through Tailscale Serve is documented. Tailnet access is pending on the Lenovo.",
  },
  {
    id: "wol",
    area: "Network",
    name: "Wake-on-LAN",
    phase: 5,
    status: "unavailable",
    control: "locked",
    summary: "No magic packet is sent. Hardware support on the workstation is not confirmed.",
  },
  {
    id: "remote-notes",
    area: "Network",
    name: "Remote desktop notes",
    phase: 1,
    status: "local_only",
    control: "none",
    summary: "You can store a reminder. This app does not launch RDP or a remote client.",
  },
  {
    id: "disk-usage",
    area: "Storage",
    name: "Disk usage",
    phase: 2,
    status: "unavailable",
    control: "none",
    summary:
      "Collector storage samples show in Actual mode when a device has posted them. Typed capacities stay records. No disk was read in this environment.",
  },
  {
    id: "nas",
    area: "Storage",
    name: "NAS",
    phase: 6,
    status: "unavailable",
    control: "none",
    summary: "No NAS is registered. Add one later as a device record before any protocol is enabled.",
  },
  {
    id: "backup-log",
    area: "Storage",
    name: "Backup log",
    phase: 1,
    status: "local_only",
    control: "none",
    summary: "Manual entries you write. They do not prove a backup ran.",
  },
  {
    id: "backup-automation",
    area: "Storage",
    name: "Backup automation",
    phase: 6,
    status: "unavailable",
    control: "locked",
    summary: "No scheduled copy of Windows or the Lenovo disks, and no machine restore test, runs from this app.",
  },
  {
    id: "sqlite-backup",
    area: "Storage",
    name: "Mission Control database backup",
    phase: 2,
    status: "implemented",
    control: "none",
    summary:
      "An operator can download a SQLite snapshot or restore the profile and telemetry for enrolled collectors. Restore signs out all sessions and keeps current accounts and collector permissions.",
  },
];

const liveBrowserIds = new Set(["browser-link", "wake-lock"]);

export function registerInvariantErrors(entries: Capability[]): string[] {
  const allowed = new Set<CapabilityStatus>([
    "simulated",
    "unavailable",
    "manual",
    "unsupported",
    "local_only",
    "live_browser",
    "implemented",
  ]);
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.id)) errors.push(`duplicate id ${entry.id}`);
    ids.add(entry.id);
    if (!allowed.has(entry.status)) errors.push(`${entry.id} has illegal status`);
    if (entry.status === "live_browser" && !liveBrowserIds.has(entry.id)) {
      errors.push(`${entry.id} is marked live without being a browser signal`);
    }
    if (entry.control === "locked" && entry.status === "local_only") {
      errors.push(`${entry.id} locks a local-only feature`);
    }
  }
  return errors;
}
