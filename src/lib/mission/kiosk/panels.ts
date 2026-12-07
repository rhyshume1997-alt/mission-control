import type { CharacterStatus, OfficeSnapshot } from "../characters/office-state.ts";
import type { SysWindowsSecurityView } from "../sys/windows-security.ts";
import type { SysMonitoringView } from "../sys/monitoring.ts";
import type { FleetCollector } from "../fleet.ts";

/**
 * What the kiosk's panels show, worked out from real records. Kiosk mode is for a tablet in a room, so these functions
 * produce counts, states and enumerated kinds only. They never return a task, mission or conversation title, an
 * objective, a prompt or any free text from a record. Anything missing is "unknown" or "not reporting", never zero.
 */
export type KioskCountsView = {
  conversations: { total: number; activeLast24h: number };
  missions: { queued: number; executing: number; blocked: number; failedLast24h: number; completedLast24h: number };
};
export type KioskSnapshot = Omit<OfficeSnapshot, "approvals"> & {
  approvals: { id: string; taskId: string; state: string; kind?: string }[];
  kiosk?: KioskCountsView | null;
};

const DAY_MS = 86_400_000;

// ---- agent activity ----
export type ActivityRow = { id: string; presence: CharacterStatus["presence"]; running: number; waiting: number; queued: number };
export const activityRows = (statuses: CharacterStatus[]): ActivityRow[] =>
  statuses.map((s) => ({ id: s.id, presence: s.presence, running: s.counts.running, waiting: s.counts.waiting, queued: s.counts.queued }));

// ---- approvals: count and kind only ----
const safeKind = (kind: unknown): string => (typeof kind === "string" && /^[a-z][a-z_]{0,31}$/.test(kind) ? kind : "other");
export type ApprovalSummary = { total: number; kinds: { kind: string; label: string; count: number }[] };
export function approvalSummary(snapshot: Pick<KioskSnapshot, "approvals"> | null | undefined): ApprovalSummary | null {
  if (!snapshot) return null;
  const pending = snapshot.approvals.filter((a) => a.state === "pending");
  const map = new Map<string, number>();
  for (const a of pending) map.set(safeKind(a.kind), (map.get(safeKind(a.kind)) ?? 0) + 1);
  return { total: pending.length, kinds: [...map].map(([kind, count]) => ({ kind, label: kind.replaceAll("_", " "), count })).sort((a, b) => b.count - a.count) };
}

// ---- conversations and missions: counts from the server ----
export type ConversationSummary = { known: boolean; total: number | null; activeLast24h: number | null };
export const conversationSummary = (snapshot: KioskSnapshot | null | undefined): ConversationSummary =>
  snapshot?.kiosk ? { known: true, total: snapshot.kiosk.conversations.total, activeLast24h: snapshot.kiosk.conversations.activeLast24h } : { known: false, total: null, activeLast24h: null };

export type MissionSummary = { runningTasks: number; waitingTasks: number; queuedTasks: number; reviewsInProgress: number; server: KioskCountsView["missions"] | null };
export function missionSummary(snapshot: KioskSnapshot | null | undefined): MissionSummary | null {
  if (!snapshot) return null;
  const n = (state: string) => snapshot.tasks.filter((t) => t.state === state).length;
  return { runningTasks: n("running"), waitingTasks: n("waiting_approval") + n("waiting"), queuedTasks: n("queued"), reviewsInProgress: snapshot.reviews.filter((r) => r.state === "in_progress").length, server: snapshot.kiosk?.missions ?? null };
}

// ---- completed work: counts and times only ----
export type CompletedSummary = { last24h: number; succeeded: number; other: number; local: number; cloud: number; lastAt: number | null };
export function completedSummary(snapshot: KioskSnapshot | null | undefined, now: number): CompletedSummary | null {
  if (!snapshot) return null;
  const recent = snapshot.runs.filter((r) => now - r.finishedAt <= DAY_MS);
  const succeeded = recent.filter((r) => r.outcome === "succeeded").length;
  return {
    last24h: recent.length, succeeded, other: recent.length - succeeded,
    local: recent.filter((r) => r.locality === "local").length, cloud: recent.filter((r) => r.locality !== "local").length,
    lastAt: snapshot.runs.length ? Math.max(...snapshot.runs.map((r) => r.finishedAt)) : null,
  };
}

// ---- security: an incident summary from Sys's reading, enumerated facts and counts only ----
export type SecurityFact = { label: string; value: string; tone: "ok" | "warn" | "bad" | "muted" };
export type SecuritySummary =
  | { state: "not_connected" | "desktop_offline"; headline: string; facts: [] }
  | { state: "current"; headline: string; facts: SecurityFact[] };

export function securitySummary(view: SysWindowsSecurityView | null | undefined, monitoring: SysMonitoringView | null | undefined): SecuritySummary {
  if (!view || view.status === "not_connected") return { state: "not_connected", headline: "Security monitoring is not connected", facts: [] };
  if (view.status !== "current" || !view.reading) return { state: "desktop_offline", headline: "Desktop offline: no current security reading", facts: [] };
  const r = view.reading;
  const facts: SecurityFact[] = [];
  const d = r.defender;
  if (d && r.defender && d.state === "ok") {
    facts.push({ label: "Defender", value: d.antivirusEnabled === null ? "unknown" : d.antivirusEnabled ? "on" : "off", tone: d.antivirusEnabled ? "ok" : "bad" });
    facts.push({ label: "Signatures", value: d.signaturesOutOfDate === null ? "unknown" : d.signaturesOutOfDate ? "out of date" : "up to date", tone: d.signaturesOutOfDate ? "warn" : "ok" });
  } else facts.push({ label: "Defender", value: "not read", tone: "muted" });
  if (r.firewall && r.firewall.state === "ok") {
    const on = r.firewall.profiles.filter((p) => p.enabled).length;
    facts.push({ label: "Firewall profiles on", value: `${on} of ${r.firewall.profiles.length}`, tone: on === r.firewall.profiles.length ? "ok" : "warn" });
  } else facts.push({ label: "Firewall", value: "not read", tone: "muted" });
  facts.push({ label: "Security events counted (24 h)", value: String(r.counts.counted), tone: "muted" });
  facts.push({ label: "Not read", value: String(view.notRead.length), tone: view.notRead.length ? "warn" : "ok" });
  facts.push({ label: "Needs a look", value: String(view.attention.length), tone: view.attention.length ? "warn" : "ok" });
  if (monitoring?.status === "current" && monitoring.counts) facts.push({ label: "Services offline (Kuma)", value: String(monitoring.counts.offline), tone: monitoring.counts.offline ? "bad" : "ok" });
  const worst = facts.some((f) => f.tone === "bad") ? "Needs attention" : view.attention.length ? "Something needs a look" : "Nothing flagged";
  return { state: "current", headline: worst, facts };
}

// ---- hardware and network: Lenovo is core, the desktop is optional ----
export type MachineState = "online" | "offline" | "never";
export type DesktopSummary = { state: MachineState; text: string; gpuPercent: number | null; vramUsedGb: number | null; vramTotalGb: number | null; ramFreeGb: number | null };
const gb = (bytes: number) => Math.round((bytes / 1e9) * 10) / 10;

export function desktopSummary(workers: KioskSnapshot["workers"] | undefined, workstation: FleetCollector | undefined): DesktopSummary {
  const worker = workers?.find((w) => w.online);
  const collectorOnline = workstation?.link === "online";
  if (!worker && !collectorOnline) {
    const everSeen = !!workstation && workstation.link !== "never";
    return { state: everSeen ? "offline" : "never", text: everSeen ? "Desktop offline" : "Desktop not connected", gpuPercent: null, vramUsedGb: null, vramTotalGb: null, ramFreeGb: null };
  }
  const p = workstation?.payload ?? null;
  const res = worker?.resources ?? null;
  return {
    state: "online", text: "Desktop online",
    gpuPercent: p?.gpu?.utilPercent ?? res?.gpuUtil ?? null,
    vramUsedGb: p?.gpu?.vramUsedBytes != null ? gb(p.gpu.vramUsedBytes) : res?.vramTotalBytes != null && res.vramFreeBytes != null ? gb(res.vramTotalBytes - res.vramFreeBytes) : null,
    vramTotalGb: p?.gpu?.vramTotalBytes != null ? gb(p.gpu.vramTotalBytes) : res?.vramTotalBytes != null ? gb(res.vramTotalBytes) : null,
    ramFreeGb: res ? gb(res.ramFreeBytes) : null,
  };
}

export type LenovoSummary = { state: MachineState; text: string; cpuPercent: number | null; ramUsedGb: number | null; ramTotalGb: number | null; diskPercent: number | null; rxMbps: number | null; txMbps: number | null };
const mbps = (b: number | null | undefined) => (b == null ? null : Math.round(((b * 8) / 1e6) * 10) / 10);
export function lenovoSummary(collector: FleetCollector | undefined): LenovoSummary {
  const none = { cpuPercent: null, ramUsedGb: null, ramTotalGb: null, diskPercent: null, rxMbps: null, txMbps: null };
  if (!collector || collector.link === "never") return { state: "never", text: "Lenovo not reporting", ...none };
  if (collector.link !== "online" || !collector.payload) return { state: "offline", text: "Lenovo not answering", ...none };
  const p = collector.payload;
  const disk = p.storage?.[0];
  return {
    state: "online", text: "Lenovo online",
    cpuPercent: p.cpu.percent ?? null,
    ramUsedGb: p.memory.usedBytes != null ? gb(p.memory.usedBytes) : null, ramTotalGb: p.memory.totalBytes ? gb(p.memory.totalBytes) : null,
    diskPercent: disk && disk.totalBytes && disk.usedBytes != null ? Math.round((disk.usedBytes / disk.totalBytes) * 100) : null,
    rxMbps: mbps(p.network.rxBytesPerSec), txMbps: mbps(p.network.txBytesPerSec),
  };
}
