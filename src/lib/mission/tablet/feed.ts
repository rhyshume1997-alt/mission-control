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
import { ENERGY_REASON, ENERGY_REASON_TEXT, ENERGY_SENSORS, REASON_TEXT, own, type EnergyReasonCode, SECURITY_HEADLINES, SECURITY_LABELS, SECURITY_VALUE, SERVICE_CATEGORIES, SERVICE_LABELS, SERVICE_OTHER, SERVICE_REASON, levelText, reasonCodeOf, type ReasonCode } from "./codes.ts";
import { STATE_LABELS } from "../integrations/status.ts";
import { FRESH_LIMIT_MS } from "../integrations/home.ts";
import { checkSourceTime } from "../energy/view.ts";

/**
 * The tablet feed: everything the Command Centre shows, built in one pure function from facts the host has gathered.
 *
 * THIS IS A SEPARATE, RESTRICTED FEED (docs/COMMAND-CENTRE.md, "Tablet feed scope"). It holds readings and counts only:
 * no task, mission or conversation titles, no approval text, no monitor or workflow names, no addresses, no tokens or
 * secrets, and nothing a client could send back as an action. A reading that is stale or missing carries no current
 * value.
 *
 * NO UPSTREAM FREE TEXT. Every view below is built field by field from an allowlist (never by spreading an upstream
 * object), and every reason is a fixed code with a fixed message (codes.ts). Service, energy and security wording is
 * fixed here; only numbers, booleans, timestamps and states are taken from upstream.
 */
export const TABLET_FEED_SCHEMA = 1;
const MIN = 60_000;
const HISTORY_WINDOW_MS = 3 * 60 * MIN;
const HISTORY_BUCKETS = 36;

export type ReadingView = {
  key: string; label: string; unit: Reading["unit"]; source: SourceId; sourceLabel: string;
  value: number | null; lastValue: number | null; measuredAt: number | null; ageMs: number | null;
  availability: Reading["availability"]; reasonCode: ReasonCode | null; reason: string | null;
  level: Level; levelReason: string; reliability: Reliability | null;
};
export type SeriesView = { key: string; label: string; unit: Reading["unit"]; from: number; to: number; bucketMs: number; avg: (number | null)[]; min: number | null; max: number | null; samples: number; coverage: number };
export type MachineStatus = "current" | "stale" | "offline" | "not_connected";
export type MachineView = {
  id: "workstation" | "lenovo"; name: string; status: MachineStatus; statusText: string;
  lastHeartbeatAt: number | null; intervalSec: number | null;
  readings: ReadingView[]; history: SeriesView[];
};
export type ServiceView = { id: string; name: string; group: string; state: IntegrationState; label: string; stale: boolean; evidenceAt: number | null; reason: string; count: number };
export type EnergyView = {
  state: IntegrationState; label: string; configured: boolean; current: boolean; readAt: number | null; reason: string;
  /** Each reading is judged on its own sensor's update time from Home Assistant, never on when Mission Control fetched it. */
  readings: { id: string; label: string; value: number | boolean | null; unit: string | null; ok: boolean; updatedAt: number | null; liveAt: number | null; reasonCode: EnergyReasonCode | null; reason: string | null }[];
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
  /** How many problems the owner's thresholds file has. Details stay on the operator pages. */
  thresholdProblems: number;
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
  /** Rule ids of Sys's open incidents. Ids only: the tablet shows each rule's own fixed title, never an incident's text. */
  sysRules?: readonly string[];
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

const FAMILY_PREFIXES = ["disk.used.", "drive.temp.", "fan."];
const FAMILY_LABEL: Record<string, string> = { "disk.used.": "Disk used", "drive.temp.": "Drive temperature", "fan.": "Fan" };
const finite = (n: number | null | undefined): number | null => (typeof n === "number" && Number.isFinite(n) ? n : null);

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
    readings.push({ key: e.key, label: def.label, unit: def.unit, source: e.source, sourceLabel: SOURCES[e.source], value: null, lastValue: null, measuredAt: null, availability: "unavailable", reason: null, ageMs: null });
  }
  const order = new Map(EXPECT[id].map((e, i) => [e.key, i]));
  const rank = (k: string) => order.get(k) ?? 100;
  readings.sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
  // Family sensors (disks, drives, fans) are named by the collector, so the tablet renumbers them: "Disk used 1", never a mount, path or drive name.
  const ordinals = new Map<string, number>();
  const familyOf = (key: string) => FAMILY_PREFIXES.find((p) => key.startsWith(p));
  const views = readings.map((r): ReadingView => {
    const a = assessReading(r, thresholds);
    const family = familyOf(r.key);
    let key = r.key;
    let label = (sensorDef(r.key) ?? { label: "Sensor" }).label;
    if (family) {
      const n = (ordinals.get(family) ?? 0) + 1;
      ordinals.set(family, n);
      key = `${family}${n}`;
      label = `${FAMILY_LABEL[family]} ${n}`;
    }
    const code = reasonCodeOf(r);
    return {
      key, label, unit: r.unit, source: r.source, sourceLabel: SOURCES[r.source],
      value: r.availability === "live" ? finite(r.value) : null, lastValue: finite(r.lastValue), measuredAt: finite(r.measuredAt), ageMs: finite(r.ageMs),
      availability: r.availability, reasonCode: code, reason: code ? REASON_TEXT[code] : null,
      level: a.level, levelReason: levelText(a, r.unit), reliability: a.reliability,
    };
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

const ZERO_COUNTS = (): Record<IntegrationState, number> => ({ not_configured: 0, unverified: 0, connected: 0, operational: 0, degraded: 0 });
const STATE_ORDER: Record<IntegrationState, number> = { degraded: 0, unverified: 1, connected: 2, operational: 3, not_configured: 4 };
const isState = (s: unknown): s is IntegrationState => typeof s === "string" && Object.hasOwn(STATE_ORDER, s);

function servicesView(overview: TabletFacts["overview"]): TabletFeed["services"] {
  if (!overview) return { summary: ZERO_COUNTS(), total: 0, items: [] };
  const counts = ZERO_COUNTS();
  const rows = new Map<string, ServiceView>();
  for (const s of overview.services) {
    if (!isState(s.state)) continue;
    counts[s.state] += 1;
    const id = typeof s.id === "string" ? s.id : "";
    const fixed = own(SERVICE_LABELS, id);
    const cat = fixed ? null : SERVICE_CATEGORIES.find((c) => id.startsWith(c.prefix)) ?? SERVICE_OTHER;
    const rowId = fixed ? id : cat!.id;
    const evidenceAt = finite(s.evidenceAt);
    const prev = rows.get(rowId);
    if (!prev) { rows.set(rowId, { id: rowId, name: fixed?.name ?? cat!.name, group: fixed?.group ?? cat!.group, state: s.state, label: STATE_LABELS[s.state], stale: s.stale === true, evidenceAt, reason: SERVICE_REASON[s.state], count: 1 }); continue; }
    // A category shows its worst state, any stale flag, and its OLDEST evidence time (none if any member has none): a healthy member never freshens it.
    const worse = STATE_ORDER[s.state] < STATE_ORDER[prev.state];
    rows.set(rowId, { ...prev, state: worse ? s.state : prev.state, label: STATE_LABELS[worse ? s.state : prev.state], reason: SERVICE_REASON[worse ? s.state : prev.state], stale: prev.stale || s.stale === true, evidenceAt: prev.evidenceAt === null || evidenceAt === null ? null : Math.min(prev.evidenceAt, evidenceAt), count: prev.count + 1 });
  }
  const items = [...rows.values()].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name)).slice(0, 14);
  return { summary: counts, total: Object.values(counts).reduce((n, v) => n + v, 0), items };
}

const HOME_FRESH_MS = 10 * MIN;
const CLOCK_SKEW_MS = 60_000;
function energyView(overview: TabletFacts["overview"], now: number): EnergyView {
  const none: EnergyView = { state: "not_configured", label: STATE_LABELS.not_configured, configured: false, current: false, readAt: null, reason: ENERGY_REASON.not_configured, readings: [], estimateTodayPence: null };
  if (!overview) return none;
  const entry = overview.services.find((s) => s.id === "home-assistant");
  if (!overview.home.configured || !entry || !isState(entry.state) || entry.state === "not_configured") return none;
  const readAt = finite(overview.home.readAt);
  // The fetch time is only an extra guard. What makes a number current is its own sensor's update time.
  const fetched = readAt !== null && now - readAt <= HOME_FRESH_MS && readAt <= now + CLOCK_SKEW_MS && entry.state !== "degraded" && entry.state !== "unverified";
  const readings: EnergyView["readings"] = [];
  for (const g of overview.home.groups) for (const r of g.readings) {
    const known = own(ENERGY_SENSORS, r.id);
    if (!known) continue;
    const updatedAt = finite(r.updatedAt);
    // The sensor's own liveness time (last_reported, else last_updated) from Home Assistant. Never the fetch time.
    const liveAt = finite(r.liveAt);
    const shapeOk = r.ok === true && (known.boolean ? typeof r.value === "boolean" : typeof r.value === "number" && Number.isFinite(r.value));
    let code: EnergyReasonCode | null = null;
    if (!fetched) code = "not_read";
    else {
      // Time is judged first, so a reading Home Assistant's client rejected as too old shows as "not updated", not as a source error.
      const t = checkSourceTime(liveAt, now, FRESH_LIMIT_MS[known.kind]);
      if (!t.ok) code = liveAt === null ? "no_update_time" : liveAt > now ? "clock_ahead" : "not_updated";
      else if (!shapeOk) code = "source_error";
    }
    const ok = code === null;
    readings.push({ id: r.id, label: known.label, value: ok ? (r.value as number | boolean) : null, unit: known.unit, ok, updatedAt, liveAt, reasonCode: code, reason: code ? ENERGY_REASON_TEXT[code] : null });
  }
  const current = fetched && readings.some((r) => r.ok);
  const usage = readings.find((r) => r.id === "usage-energy");
  const pence = current && usage?.ok ? finite(overview.home.estimateTodayPence) : null;
  return { state: entry.state, label: STATE_LABELS[entry.state], configured: true, current, readAt, reason: ENERGY_REASON[entry.state], readings, estimateTodayPence: pence };
}

function securityView(sec: SecuritySummary): SecurityView {
  const facts = sec.state === "current"
    ? sec.facts.filter((f) => SECURITY_LABELS.has(f.label) && SECURITY_VALUE.test(f.value)).map((f) => ({ label: f.label, value: f.value, tone: (["ok", "warn", "bad", "muted"] as const).includes(f.tone as never) ? f.tone : "muted" }))
    : [];
  const headline = SECURITY_HEADLINES.has(sec.headline) ? sec.headline : "Security reading unavailable";
  return sec.state === "current"
    ? { state: "current", headline, facts: facts as never, vpn: { value: "not reported", tone: "muted" }, current: true }
    : { state: sec.state, headline, facts: [], vpn: { value: "not reported", tone: "muted" }, current: false } as SecurityView;
}

export function buildTabletFeed(f: TabletFacts): TabletFeed {
  const find = (id: string) => f.collectors.find((c) => c.inventoryId === id && !c.revoked);
  const workstation = machineView("workstation", find("workstation"), f.now, f.thresholds);
  const lenovo = machineView("lenovo", find("lenovo"), f.now, f.thresholds);
  const sec = securitySummary(f.security, f.monitoring);
  const security = securityView(sec);
  const services = servicesView(f.overview);
  const energy = energyView(f.overview, f.now);
  const activity = characterActivity(f.characters);
  const base = { schema: TABLET_FEED_SCHEMA, at: f.now, simulated: f.simulated, workstation, lenovo, security, services, energy, approvalsPending: f.overview ? f.overview.approvals.pending : null, activity, thresholdProblems: Math.min(99, f.thresholdProblems.length) } as const;
  return { ...base, briefing: briefing(base, f.sysRules) };
}
