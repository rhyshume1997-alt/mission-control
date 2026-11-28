import {
  defaultBusinesses,
  defaultDevices,
  defaultLayout,
  deviceDraftSchema,
  sanitizeLayout,
  type AuditRecord,
  type BackupRecord,
  type BusinessRecord,
  type DataMode,
  type DeviceRecord,
  type ShortcutRecord,
  type AgentNote,
  type WidgetLayoutItem,
} from "./model.ts";

export type TabletDocument = {
  dim: number;
  rotate: boolean;
  rotateSeconds: number;
  minimalMotion: boolean;
  previewOffline: boolean;
  refreshSeconds: number;
  preferLandscape: boolean;
};

export type MissionDocument = {
  theme: "dark" | "light";
  dataMode: DataMode;
  operatorName: string;
  onboarded: boolean;
  adminUnlocked: boolean;
  chrome: "standard" | "compact";
  layout: WidgetLayoutItem[];
  devices: DeviceRecord[];
  businesses: BusinessRecord[];
  shortcuts: ShortcutRecord[];
  backups: BackupRecord[];
  agentNotes: AgentNote[];
  endpointNotes: Record<string, string>;
  remoteNote: string;
  alertCpuPct: number;
  audit: AuditRecord[];
  tablet: TabletDocument;
};

export function defaultTablet(): TabletDocument {
  return {
    dim: 0,
    rotate: false,
    rotateSeconds: 30,
    minimalMotion: true,
    previewOffline: false,
    refreshSeconds: 15,
    preferLandscape: false,
  };
}

export function defaultDocument(): MissionDocument {
  return {
    theme: "dark",
    dataMode: "demo",
    operatorName: "Operator",
    onboarded: false,
    adminUnlocked: false,
    chrome: "standard",
    layout: defaultLayout(),
    devices: defaultDevices(),
    businesses: defaultBusinesses(),
    shortcuts: [],
    backups: [],
    agentNotes: [],
    endpointNotes: {},
    remoteNote: "",
    alertCpuPct: 85,
    audit: [],
    tablet: defaultTablet(),
  };
}

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function sanitizeTablet(input: unknown): TabletDocument {
  const base = defaultTablet();
  if (!input || typeof input !== "object") return base;
  const row = input as Partial<TabletDocument>;
  return {
    dim: clamp(row.dim, 0, 0.7, base.dim),
    rotate: row.rotate === true,
    rotateSeconds: Math.round(clamp(row.rotateSeconds, 10, 120, base.rotateSeconds)),
    minimalMotion: row.minimalMotion !== false,
    previewOffline: row.previewOffline === true,
    refreshSeconds: Math.round(clamp(row.refreshSeconds, 5, 120, base.refreshSeconds)),
    preferLandscape: row.preferLandscape === true,
  };
}

function sanitizeDevices(input: unknown): DeviceRecord[] {
  const defaults = defaultDevices();
  const protectedIds = new Set(defaults.filter((device) => device.protected).map((device) => device.id));
  const next: DeviceRecord[] = [];
  const seen = new Set<string>();
  if (Array.isArray(input)) {
    for (const item of input.slice(0, 40)) {
      if (!item || typeof item !== "object") continue;
      const row = item as DeviceRecord;
      if (typeof row.id !== "string" || row.id.length > 80 || seen.has(row.id)) continue;
      const parsed = deviceDraftSchema.safeParse({
        name: row.name,
        kind: row.kind,
        os: row.os ?? "",
        hardware: row.hardware ?? "",
        memoryNote: row.memoryNote ?? "",
        storageNote: row.storageNote ?? "",
        role: row.role ?? "",
      });
      if (!parsed.success) continue;
      seen.add(row.id);
      const builtin = defaults.find((device) => device.id === row.id);
      next.push({
        ...parsed.data,
        id: row.id,
        protected: protectedIds.has(row.id),
        provision: builtin?.protected ? builtin.provision : "recorded",
      });
    }
  }
  for (const device of defaults) {
    if (device.protected && !seen.has(device.id)) next.unshift(device);
  }
  return next;
}

function sanitizeBusinesses(input: unknown): BusinessRecord[] {
  const defaults = defaultBusinesses();
  if (!Array.isArray(input)) return defaults;
  const next: BusinessRecord[] = [];
  const seen = new Set<string>();
  for (const item of input.slice(0, 40)) {
    if (!item || typeof item !== "object") continue;
    const row = item as BusinessRecord;
    if (typeof row.id !== "string" || row.id.length > 80 || seen.has(row.id)) continue;
    const name = clip(row.name, 60);
    if (!name) continue;
    seen.add(row.id);
    next.push({
      id: row.id,
      name,
      website: clip(row.website, 300),
      notes: clip(row.notes, 400),
    });
  }
  for (const business of defaults) {
    if (!seen.has(business.id)) next.push(business);
  }
  return next;
}

export function sanitizeDocument(input: unknown): MissionDocument {
  const base = defaultDocument();
  if (!input || typeof input !== "object") return base;
  const row = input as Partial<MissionDocument>;
  const shortcuts: ShortcutRecord[] = [];
  if (Array.isArray(row.shortcuts)) {
    for (const item of row.shortcuts.slice(0, 80)) {
      if (!item || typeof item !== "object") continue;
      const link = item as ShortcutRecord;
      if (typeof link.id !== "string" || typeof link.businessId !== "string") continue;
      const label = clip(link.label, 40);
      const href = clip(link.href, 300);
      if (!label || !href) continue;
      shortcuts.push({ id: link.id.slice(0, 80), businessId: link.businessId.slice(0, 80), label, href });
    }
  }
  const backups: BackupRecord[] = [];
  if (Array.isArray(row.backups)) {
    for (const item of row.backups.slice(0, 40)) {
      if (!item || typeof item !== "object") continue;
      const backup = item as BackupRecord;
      if (backup.result !== "success" && backup.result !== "failed" && backup.result !== "untested") continue;
      const target = clip(backup.target, 80);
      if (!target || typeof backup.id !== "string") continue;
      backups.push({
        id: backup.id.slice(0, 80),
        target,
        result: backup.result,
        note: clip(backup.note, 240),
        recordedAt: clamp(backup.recordedAt, 0, 4e12, Date.now()),
      });
    }
  }
  const agentNotes: AgentNote[] = [];
  if (Array.isArray(row.agentNotes)) {
    for (const item of row.agentNotes.slice(0, 40)) {
      if (!item || typeof item !== "object") continue;
      const note = item as AgentNote;
      const agent = clip(note.agent, 40);
      const text = clip(note.text, 280);
      if (!agent || !text || typeof note.id !== "string") continue;
      agentNotes.push({
        id: note.id.slice(0, 80),
        agent,
        text,
        recordedAt: clamp(note.recordedAt, 0, 4e12, Date.now()),
      });
    }
  }
  const endpointNotes: Record<string, string> = {};
  if (row.endpointNotes && typeof row.endpointNotes === "object") {
    for (const [key, value] of Object.entries(row.endpointNotes).slice(0, 40)) {
      endpointNotes[key.slice(0, 80)] = clip(value, 160);
    }
  }
  const audit: AuditRecord[] = [];
  if (Array.isArray(row.audit)) {
    for (const item of row.audit.slice(0, 80)) {
      if (!item || typeof item !== "object") continue;
      const entry = item as AuditRecord;
      if (typeof entry.id !== "string") continue;
      audit.push({
        id: entry.id.slice(0, 80),
        action: clip(entry.action, 80),
        detail: clip(entry.detail, 240),
        at: clamp(entry.at, 0, 4e12, Date.now()),
      });
    }
  }
  return {
    theme: row.theme === "light" ? "light" : "dark",
    dataMode: row.dataMode === "actual" ? "actual" : "demo",
    operatorName: clip(row.operatorName, 40) || "Operator",
    onboarded: row.onboarded === true,
    adminUnlocked: row.adminUnlocked === true,
    chrome: row.chrome === "compact" ? "compact" : "standard",
    layout: sanitizeLayout(row.layout),
    devices: sanitizeDevices(row.devices),
    businesses: sanitizeBusinesses(row.businesses),
    shortcuts,
    backups,
    agentNotes,
    endpointNotes,
    remoteNote: clip(row.remoteNote, 240),
    alertCpuPct: Math.round(clamp(row.alertCpuPct, 50, 99, 85)),
    audit,
    tablet: sanitizeTablet(row.tablet),
  };
}
