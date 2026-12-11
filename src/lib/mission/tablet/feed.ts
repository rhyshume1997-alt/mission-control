import type { NormalizedTelemetry } from "../host/telemetry.ts";
import type { Overview } from "../integrations/overview.ts";
import type { IntegrationState } from "../integrations/status.ts";
import { securitySummary, type SecuritySummary } from "../kiosk/panels.ts";
import type { SysMonitoringView } from "../sys/monitoring.ts";
import type { SysWindowsSecurityView } from "../sys/windows-security.ts";
import { summarise } from "../telemetry/history.ts";
import { legacyGroups } from "../telemetry/legacy.ts";
import { readingsFrom, type Reading, type ReadingGroup } from "../telemetry/reading.ts";
import { SOURCES, sensorDef, type SourceId } from "../telemetry/registry.ts";
import { assessReading, type Level, type Reliability, type ThresholdConfig } from "../telemetry/thresholds.ts";
import { characterActivity, type ActivityRow } from "./activity.ts";
import type { CharacterStatus } from "../characters/office-state.ts";
import { briefing, type BriefingItem } from "./briefing.ts";

/**
 * The tablet feed: everything the Command Centre shows, built in one pure function from facts the host has gathered.
 *
 * THIS IS A SEPARATE, RESTRICTED FEED (docs/COMMAND-CENTRE.md, "Tablet feed scope"). It holds readings and counts only:
 * no task, mission or conversation titles, no approval text, no monitor or workflow names, no addresses, no tokens or
 * secrets, and nothing a client could send back as an action. A reading that is stale or missing carries no current
 * value. Free text from other systems is sanitised and cut short.
 */
export const TABLET_FEED_SCHEMA = 1;
const MIN = 60_000;
const HISTORY_WINDOW_MS = 3 * 60 * MIN;
const HISTORY_BUCKETS = 36;

export type ReadingView = {
  key: string; label: string; unit: Reading["unit"]; source: SourceId; sourceLabel: string;
  value: number | null; lastValue: number | null; measuredAt: number | null; ageMs: number | null;
  availability: Reading["availability"]; reason: string | null;
  level: Level; levelReason: string; reliability: Reliability | null;
};
export type SeriesView = { key: string; label: string; unit: Reading["unit"]; from: number; to: number; bucketMs: number; avg: (number | null)[]; min: number | null; max: number | null; samples: number; coverage: number };
export type MachineStatus = "current" | "stale" | "offline" | "not_connected";
export type MachineView = {
  id: "workstation" | "lenovo"; name: string; status: MachineStatus; statusText: string;
  lastHeartbeatAt: number | null; intervalSec: number | null;
  readings: ReadingView[]; history: SeriesView[];
};
export type ServiceView = { id: string; name: string; group: string; state: IntegrationState; label: string; stale: boolean; evidenceAt: number | null; reason: string };
export type EnergyView = {
  state: IntegrationState; label: string; configured: boolean; current: boolean; readAt: number | null; reason: string;
  readings: { id: string; label: string; value: number | boolean | string | null; unit: string | null; ok: boolean; reason: string | null }[];
  estimateTodayPence: number | null;
};
export type SecurityView = SecuritySummary & { vpn: { value: string; tone: "muted" }; current: boolean };

export type TabletFeed = {
  schema: typeof TABLET_FEED_SCHEMA;
  at: number;
  /** True on a preview or simulation host: nothing on the screen is real. */
  simulated: boolean;
  workstation: MachineView;
  lenovo: MachineView;
  security: SecurityView;
  services: { summary: Overview["summary"]["counts"]; total: number; items: ServiceView[] };
  energy: EnergyView;
  approvalsPending: number | null;
  activity: ActivityRow[];
  briefing: BriefingItem[];
  thresholdProblems: string[];
};

export type CollectorFacts = {
  inventoryId: string; name: string; platform: string; intervalSec: number; lastHeartbeatAt: number | null; revoked: boolean;
  /** Newest first. Each is a stored, validated telemetry sample. */
  samples: { at: number; payload: NormalizedTelemetry }[];
};
export type TabletFacts = {
  now: number;
  simulated: boolean;
  collectors: CollectorFacts[];
  thresholds: ThresholdConfig;
  thresholdProblems: string[];
  security: SysWindowsSecurityView;
  monitoring: SysMonitoringView;
  overview: Pick<Overview, "services" | "home" | "approvals"> | null;
  characters: CharacterStatus[];
};

/** Free text from another system: control characters out, shortened, never trusted. */
export const safeText = (value: unknown, max = 120): string => (typeof value === "string" ? value.replace(/[\p{Cc}<>]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");

// What each machine is expected to report, so a missing sensor shows as missing instead of vanishing.
const EXPECT: Record<"workstation" | "lenovo", { key: string; source: SourceId }[]> = {
  workstation: [
    { key: "cpu.util", source: "windows_cim" }, { key: "cpu.temp", source: "hwinfo" }, { key: "cpu.power", source: "hwinfo" }, { key: "cpu.clock", source: "hwinfo" },
    { key: "mem.util", source: "windows_cim" }, { key: "gpu.util", source: "nvidia_smi" }, { key: "gpu.temp", source: "nvidia_smi" }, { key: "gpu.hotspot", source: "nvidia_smi" },
    { key: "gpu.power", source: "nvidia_smi" }, { key: "gpu.vram_util", source: "nvidia_smi" }, { key: "gpu.clock", source: "nvidia_smi" },
    { key: "net.rx", source: "windows_cim" }, { key: "net.tx", source: "windows_cim" }, { key: "pump.rpm", source: "hwinfo" }, { key: "coolant.temp", source: "hwinfo" },
    { key: "app.resolve", source: "windows_processes" }, { key: "app.game", source: "windows_processes" },
  ],
  lenovo: [
    { key: "cpu.util", source: "linux_proc" }, { key: "cpu.temp", source: "linux_proc" }, { key: "mem.util", source: "linux_proc" },
    { key: "net.rx", source: "linux_proc" }, { key: "net.tx", source: "linux_proc" }, { key: "sys.uptime", source: "linux_proc" },
    { key: "docker.running", source: "docker" }, { key: "docker.unhealthy", source: "docker" },
  ],
};
const HISTORY_KEYS: Record<"workstation" | "lenovo", string[]> = {
  workstation: ["cpu.util", "gpu.util", "gpu.temp", "gpu.power", "mem.util", "gpu.vram_util", "cpu.temp", "coolant.temp", "net.rx"],
  lenovo: ["cpu.util", "mem.util", "net.rx"],
};

export const staleAfterMs = (intervalSec: number): number => Math.max(90_000, intervalSec * 3_000);

function groupsOf(payload: NormalizedTelemetry, at: number, platform: string): ReadingGroup[] {
  return [...legacyGroups(payload, at, platform), ...(payload.readings ?? [])];
}

export function machineView(id: "workstation" | "lenovo", c: CollectorFacts | undefined, now: number, thresholds: ThresholdConfig): MachineView {
  const name = id === "workstation" ? "Workstation" : "Lenovo";
  if (!c || c.revoked || (c.lastHeartbeatAt === null && c.samples.length === 0)) {
    return { id, name, status: "not_connected", statusText: `${name} is not reporting: no collector has connected.`, lastHeartbeatAt: null, intervalSec: c?.intervalSec ?? null, readings: [], history: [] };
  }
  const stale = staleAfterMs(c.intervalSec);
  const latest = c.samples[0];
  const readings = latest ? readingsFrom(groupsOf(latest.payload, latest.at, c.platform), now, stale) : [];
  const have = new Set(readings.map((r) => r.key));
  for (const e of EXPECT[id]) {
    if (have.has(e.key)) continue;
    const def = sensorDef(e.key)!;
    readings.push({ key: e.key, label: def.label, unit: def.unit, source: e.source, sourceLabel: SOURCES[e.source], value: null, lastValue: null, measuredAt: null, availability: "unavailable", reason: "This collector has not reported it.", ageMs: null });
  }
  const order = new Map(EXPECT[id].map((e, i) => [e.key, i]));
  const rank = (k: string) => order.get(k) ?? 100;
  readings.sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
  const views = readings.map((r): ReadingView => {
    const a = assessReading(r, thresholds);
    return { ...r, level: a.level, levelReason: a.reason, reliability: a.reliability };
  });
  const samples = c.samples.map((s) => {
    const values: Record<string, number> = {};
    for (const g of groupsOf(s.payload, s.at, c.platform)) if (g.state === "live") for (const [k, v] of Object.entries(g.values)) if (v !== null) values[k] = v;
    return { at: s.at, values };
  });
  const history: SeriesView[] = [];
  for (const key of HISTORY_KEYS[id]) {
    const s = summarise(key, samples, now, HISTORY_WINDOW_MS, HISTORY_BUCKETS);
    if (!s.samples) continue;
    const pts = s.buckets.filter((b) => b !== null);
    const def = sensorDef(key)!;
    history.push({ key, label: def.label, unit: def.unit, from: s.from, to: s.to, bucketMs: s.bucketMs, avg: s.buckets.map((b) => b?.avg ?? null), min: Math.min(...pts.map((p) => p!.min)), max: Math.max(...pts.map((p) => p!.max)), samples: s.samples, coverage: Math.round(s.coverage * 100) / 100 });
  }
  const age = latest ? now - latest.at : Infinity;
  const status: MachineStatus = !latest ? "offline" : age <= stale ? "current" : c.lastHeartbeatAt !== null && now - c.lastHeartbeatAt <= stale ? "stale" : "offline";
  const statusText = status === "current" ? `${name} is reporting.` : status === "stale" ? `${name} is answering but its last readings are old, so they are not shown as current.` : `${name} has not reported recently: readings are not shown as current.`;
  return { id, name, status, statusText, lastHeartbeatAt: c.lastHeartbeatAt, intervalSec: c.intervalSec, readings: views, history };
}

function servicesView(overview: TabletFacts["overview"]): TabletFeed["services"] {
  if (!overview) return { summary: { not_configured: 0, unverified: 0, connected: 0, operational: 0, degraded: 0 }, total: 0, items: [] };
  const counts = { not_configured: 0, unverified: 0, connected: 0, operational: 0, degraded: 0 } as Record<IntegrationState, number>;
  for (const s of overview.services) counts[s.state] += 1;
  const rank: Record<IntegrationState, number> = { degraded: 0, unverified: 1, connected: 2, operational: 3, not_configured: 4 };
  const items = [...overview.services].sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name)).slice(0, 14)
    .map((s): ServiceView => ({ id: safeText(s.id, 60), name: safeText(s.name, 60), group: s.group, state: s.state, label: s.label, stale: s.stale, evidenceAt: s.evidenceAt, reason: safeText(s.reason, 140) }));
  return { summary: counts, total: overview.services.length, items };
}

const HOME_FRESH_MS = 10 * MIN;
function energyView(overview: TabletFacts["overview"], now: number): EnergyView {
  const none: EnergyView = { state: "not_configured", label: "Not configured", configured: false, current: false, readAt: null, reason: "No home or energy source is set up on Mission Control yet.", readings: [], estimateTodayPence: null };
  if (!overview) return none;
  const entry = overview.services.find((s) => s.id === "home-assistant");
  if (!overview.home.configured || !entry || entry.state === "not_configured") return { ...none, state: entry?.state ?? "not_configured", label: entry?.label ?? none.label };
  const readAt = overview.home.readAt;
  const current = readAt !== null && now - readAt <= HOME_FRESH_MS && readAt <= now + 60_000 && entry.state !== "degraded" && entry.state !== "unverified";
  const readings = overview.home.groups.flatMap((g) => g.readings).map((r) => ({ id: safeText(r.id, 40), label: safeText(r.label, 40), value: current && r.ok ? (typeof r.value === "string" ? safeText(r.value, 40) : r.value) : null, unit: r.unit ? safeText(r.unit, 12) : null, ok: current && r.ok, reason: current ? (r.reason ? safeText(r.reason, 100) : null) : "Not current." }));
  return { state: entry.state, label: entry.label, configured: true, current, readAt, reason: safeText(entry.reason, 140), readings, estimateTodayPence: current ? overview.home.estimateTodayPence : null };
}

export function buildTabletFeed(f: TabletFacts): TabletFeed {
  const find = (id: string) => f.collectors.find((c) => c.inventoryId === id && !c.revoked);
  const workstation = machineView("workstation", find("workstation"), f.now, f.thresholds);
  const lenovo = machineView("lenovo", find("lenovo"), f.now, f.thresholds);
  const sec = securitySummary(f.security, f.monitoring);
  const security: SecurityView = { ...sec, vpn: { value: "not reported", tone: "muted" }, current: sec.state === "current" };
  const services = servicesView(f.overview);
  const energy = energyView(f.overview, f.now);
  const activity = characterActivity(f.characters);
  const base = { schema: TABLET_FEED_SCHEMA, at: f.now, simulated: f.simulated, workstation, lenovo, security, services, energy, approvalsPending: f.overview ? f.overview.approvals.pending : null, activity, thresholdProblems: f.thresholdProblems.slice(0, 5).map((p) => safeText(p, 160)) } as const;
  return { ...base, briefing: briefing(base) };
}
