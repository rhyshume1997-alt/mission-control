/**
 * Sys's radar and observatory, as pure functions over records Mission Control already holds: registered collectors and
 * desktop workers, the tailnet devices Sys's inventory reading lists, and Sys's own incidents. No HTTP, database or
 * browser code, and nothing here collects, scans or probes anything.
 *
 * Rules, kept on purpose:
 * - Presence is not health and not security. A device in a record says only that a record exists.
 * - Silence is not offline. "Offline" is shown only when a fresh record explicitly says so (Tailscale's own online flag).
 * - Every contact is a real record. The display adds no contact of its own (see radar-scene.ts for the sweep).
 */
import { SEVERITIES, ruleById, type Severity, type SourceId } from "./rules.ts";
import type { TailnetDevice } from "./sources.ts";

export const RINGS = ["mc_host", "home_lab", "network", "iot_other", "unknown"] as const;
export type Ring = (typeof RINGS)[number];
export const RING_LABEL: Record<Ring, string> = {
  mc_host: "Mission Control hosts", home_lab: "Home lab", network: "Network", iot_other: "IoT and other", unknown: "Unknown",
};
export const CONTACT_STATES = ["reporting", "stale", "offline", "unknown", "incident"] as const;
export type ContactState = (typeof CONTACT_STATES)[number];
export type Presence = "reporting" | "stale" | "offline";
export const STATE_LABEL: Record<ContactState, string> = {
  reporting: "Reporting", stale: "Stale", offline: "Offline (recorded)", unknown: "Unknown device", incident: "Unresolved incident",
};
/** What each state does and does not say. Shown beside the radar. */
export const STATE_MEANING: Record<ContactState, string> = {
  reporting: "A fresh record exists from this source. This says nothing about security or health.",
  stale: "No recent telemetry: this does not mean offline.",
  offline: "A fresh record explicitly says this device is offline.",
  unknown: "First seen in a record and not yet acknowledged on your approved list.",
  incident: "A Sys incident that is open or acknowledged but not resolved. The severity is the rule's own.",
};
export type ContactKind = "collector" | "worker" | "tailnet_device" | "incident";
export const KIND_LABEL: Record<ContactKind, string> = { collector: "Collector (registered machine)", worker: "Desktop worker", tailnet_device: "Tailnet device", incident: "Sys incident" };

/** A reading is current for this long after it was received: three reporting intervals, never under three minutes. */
export const freshWindowMs = (intervalSec: number) => Math.max(180_000, Math.min(intervalSec, 3600) * 3000);
/** Workers poll the host every few seconds; two minutes of silence is "no recent telemetry". */
export const WORKER_FRESH_MS = 120_000;
/** Same window the sources reading uses elsewhere in Sys (coverage.ts). */
export const inventoryFreshMs = (intervalSec: number) => Math.max(180_000, intervalSec * 2_000 + 60_000);

// ---- Records in --------------------------------------------------------------------------------------------------------

export type CollectorRecord = { id: string; name: string; platform: "windows" | "ubuntu"; intervalSec: number; createdAt: number; lastSeenAt: number | null };
export type WorkerRecord = { id: string; name: string; createdAt: number; lastSeen: number | null };
/** The last SUCCESSFUL tailnet inventory for a collector. `newerFailure`: a later reading from it could not read the tailnet. */
export type TailnetRecord = { collectorId: string; collectorName: string; observedAt: number; intervalSec: number; devices: TailnetDevice[]; newerFailure: boolean;
  /** The reading says its device list is cut short: devices not listed may still exist. */
  truncated: boolean };
/** Where the data on screen comes from. Anything but "real" is labelled on the screen. */
export const PROVENANCES = ["real", "fixture", "simulated"] as const;
export type Provenance = (typeof PROVENANCES)[number];
export type IncidentRecord = {
  id: string; ruleId: string; severity: Severity; classification: string; title: string; subject: string; summary: string;
  state: "open" | "acknowledged" | "resolved"; firstSeen: number; lastSeen: number;
};
export type RadarRecords = {
  now: number;
  collectors: CollectorRecord[];
  workers: WorkerRecord[];
  tailnet: TailnetRecord[];
  /** Ids on the owner's approved tailnet list, or null when the owner has not reviewed the list yet. */
  approvedTailnet: string[] | null;
  /** Live incidents only (open or acknowledged). */
  incidents: IncidentRecord[];
  /** Collectors whose tailnet could not be read in any inventory reading still kept, so no devices are known from them. */
  inventoryGaps: { collectorId: string; collectorName: string }[];
};
export type RadarNote = { kind: "inventory_history_unavailable" | "inventory_truncated"; collectorId: string; text: string };
/** Things the radar cannot know, said plainly. Silence is never turned into "gone". */
export function buildNotes(r: RadarRecords): RadarNote[] {
  return [
    ...r.inventoryGaps.map((g): RadarNote => ({ kind: "inventory_history_unavailable", collectorId: g.collectorId, text: `Inventory history no longer available for ${g.collectorName}: its tailnet could not be read in any reading Mission Control still keeps. Devices it listed before may still exist; this does not mean they are gone.` })),
    ...r.tailnet.filter((t) => t.truncated).map((t): RadarNote => ({ kind: "inventory_truncated", collectorId: t.collectorId, text: `The latest tailnet inventory from ${t.collectorName} is incomplete (the list was cut short). Devices not shown may still exist; this does not mean they are gone.` })),
  ];
}

// ---- Contacts out ------------------------------------------------------------------------------------------------------

export type RelatedIncident = { id: string; title: string; severity: Severity; state: IncidentRecord["state"] };
export type Contact = {
  /** Stable and unique: the kind and the record's own id. */
  id: string;
  recordId: string;
  kind: ContactKind;
  name: string;
  ring: Ring;
  state: ContactState;
  /** For devices: what the freshness of the record says. Null for incidents. */
  presence: Presence | null;
  /** Devices only: on the owner's approved list (or enrolled by the owner). */
  acknowledged: boolean | null;
  severity: Severity | null;
  firstSeen: number | null;
  firstSeenBasis: string;
  lastSeen: number | null;
  /** Where the record comes from, in plain words. */
  source: string;
  /** One sentence saying exactly why the state is what it is. */
  reason: string;
  related: RelatedIncident[];
  /** Incident contacts: the incident's own state, so the existing acknowledge action can be offered. */
  incidentState: IncidentRecord["state"] | null;
  summary: string | null;
};

/** FNV-1a, 32 bits. Stable across runs, machines and Node versions. */
export function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
/** Angle in degrees, 0 at the top and increasing clockwise, from the contact's id alone. */
export const angleOf = (id: string): number => (hash32(id) % 36_000) / 100;

const INCIDENT_RING: Partial<Record<SourceId, Ring>> = { tailnet: "network", listening_ports: "network", kuma: "home_lab" };
const ringForIncident = (ruleId: string): Ring => INCIDENT_RING[ruleById(ruleId)?.source as SourceId] ?? "mc_host";

/** Which collector or tailnet device an incident's recorded subject names, if it names one. */
export function subjectTarget(subject: string): { kind: "collector" | "tailnet_device"; id: string } | null {
  const m = /^(?:desktop|collector|inventory|port|program):([A-Za-z0-9_-]+)/.exec(subject);
  if (m) return { kind: "collector", id: m[1]! };
  const d = /^device:([A-Za-z0-9-]+)$/.exec(subject);
  return d ? { kind: "tailnet_device", id: d[1]! } : null;
}

const byRank = (a: RelatedIncident, b: RelatedIncident) => SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity) || a.id.localeCompare(b.id);

export function buildContacts(r: RadarRecords): Contact[] {
  const out: Contact[] = [];
  const relatedTo = (kind: "collector" | "tailnet_device", id: string): RelatedIncident[] =>
    r.incidents.filter((i) => { const t = subjectTarget(i.subject); return t?.kind === kind && t.id === id; })
      .map((i) => ({ id: i.id, title: i.title, severity: i.severity, state: i.state })).sort(byRank);

  for (const c of r.collectors) {
    const fresh = c.lastSeenAt !== null && r.now - c.lastSeenAt <= freshWindowMs(c.intervalSec);
    out.push({
      id: `collector:${c.id}`, recordId: c.id, kind: "collector", name: c.name, ring: c.platform === "ubuntu" ? "home_lab" : "mc_host",
      state: fresh ? "reporting" : "stale", presence: fresh ? "reporting" : "stale", acknowledged: true, severity: null,
      firstSeen: c.createdAt, firstSeenBasis: "enrolled with Mission Control", lastSeen: c.lastSeenAt,
      source: `Collector registry (${c.platform === "ubuntu" ? "Ubuntu" : "Windows"}), telemetry received by Mission Control`,
      reason: fresh ? "Telemetry arrived within the last three reporting intervals." : c.lastSeenAt === null ? "No telemetry has been recorded yet. This does not mean offline." : "No recent telemetry. This does not mean offline.",
      related: relatedTo("collector", c.id), incidentState: null, summary: null,
    });
  }
  for (const w of r.workers) {
    const fresh = w.lastSeen !== null && r.now - w.lastSeen <= WORKER_FRESH_MS;
    out.push({
      id: `worker:${w.id}`, recordId: w.id, kind: "worker", name: w.name, ring: "mc_host",
      state: fresh ? "reporting" : "stale", presence: fresh ? "reporting" : "stale", acknowledged: true, severity: null,
      firstSeen: w.createdAt, firstSeenBasis: "enrolled with Mission Control", lastSeen: w.lastSeen,
      source: "Worker registry, last contact with Mission Control",
      reason: fresh ? "The worker contacted Mission Control within the last two minutes." : w.lastSeen === null ? "The worker has not contacted Mission Control yet. This does not mean offline." : "No recent contact. This does not mean offline.",
      related: [], incidentState: null, summary: null,
    });
  }

  // The newest inventory reading per tailnet device id. The device marked "self" is the collector's own machine, which is
  // already a contact above, so it is not listed twice.
  const approved = r.approvedTailnet ? new Set(r.approvedTailnet) : null;
  const seen = new Map<string, { d: TailnetDevice; rec: TailnetRecord }>();
  for (const rec of r.tailnet) for (const d of rec.devices) {
    if (d.self) continue;
    const have = seen.get(d.id);
    if (!have || rec.observedAt > have.rec.observedAt) seen.set(d.id, { d, rec });
  }
  for (const { d, rec } of seen.values()) {
    const fresh = !rec.newerFailure && r.now - rec.observedAt <= inventoryFreshMs(rec.intervalSec);
    const presence: Presence = !fresh ? "stale" : d.online === false ? "offline" : "reporting";
    const acknowledged = approved?.has(d.id) ?? false;
    const state: ContactState = !acknowledged ? "unknown" : presence;
    const iot = d.os === "iOS" || d.os === "android" || d.os === "other" || d.os === "unknown";
    const name = d.name ?? d.dnsLabel ?? d.id;
    const presenceText = presence === "offline" ? "Tailscale reports it offline in a current reading." : presence === "stale" ? (rec.newerFailure ? "A later inventory reading failed, so this is the last successful one: this does not mean offline." : "The reading that lists it is not current: this does not mean offline.") : "It is listed in a current reading.";
    out.push({
      id: `tailnet_device:${d.id}`, recordId: d.id, kind: "tailnet_device", name, ring: !acknowledged ? "unknown" : iot ? "iot_other" : "network",
      state, presence, acknowledged, severity: null,
      firstSeen: d.createdAt, firstSeenBasis: d.createdAt === null ? "not recorded" : "added to the tailnet, as Tailscale records it", lastSeen: rec.observedAt,
      source: `Sys's tailnet inventory, read by the ${rec.collectorName} collector`,
      reason: !acknowledged ? `Not on your approved devices list${approved === null ? " (you have not reviewed that list yet)" : ""}. ${presenceText}` : presenceText,
      related: relatedTo("tailnet_device", d.id), incidentState: null, summary: null,
    });
  }

  for (const i of r.incidents) {
    out.push({
      id: `incident:${i.id}`, recordId: i.id, kind: "incident", name: i.title, ring: ringForIncident(i.ruleId), state: "incident", presence: null, acknowledged: null,
      severity: i.severity, firstSeen: i.firstSeen, firstSeenBasis: "first recorded by Sys", lastSeen: i.lastSeen,
      source: `Sys incident from rule ${i.ruleId}`, reason: `${i.state === "acknowledged" ? "Acknowledged but not resolved" : "Open"}, ${i.severity} severity.`,
      related: [], incidentState: i.state, summary: i.summary,
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function countByState(contacts: readonly Contact[]): Record<ContactState, number> {
  const n: Record<ContactState, number> = { reporting: 0, stale: 0, offline: 0, unknown: 0, incident: 0 };
  for (const c of contacts) n[c.state]++;
  return n;
}

// ---- Observatory -------------------------------------------------------------------------------------------------------

/** What a host's latest telemetry sample carried. A flag is true only when a value is present in that sample. */
export const COVERAGE_KEYS = ["cpu_use", "cpu_temp", "memory", "storage", "network", "gpu", "coolant", "pump", "fans", "containers"] as const;
export type CoverageKey = (typeof COVERAGE_KEYS)[number];
export const COVERAGE_LABEL: Record<CoverageKey, string> = {
  cpu_use: "CPU use", cpu_temp: "CPU temperature", memory: "Memory", storage: "Storage", network: "Network traffic", gpu: "GPU",
  coolant: "Coolant temperature", pump: "Pump speed", fans: "Fans", containers: "Containers",
};
export type HostObservation = {
  id: string; name: string; platform: "windows" | "ubuntu"; intervalSec: number; createdAt: number;
  lastSeenAt: number | null;
  /** When the sample the coverage below was read from arrived. Null if the host has no sample on record. */
  sampleAt: number | null;
  coverage: Record<CoverageKey, boolean> | null;
  /** Record arrival times in the last 24 hours (telemetry, Windows security and inventory readings). */
  recordTimes: number[];
  /**
   * Retention has removed older rows: no row older than this is kept. Null when nothing has been pruned (every stream is
   * below its keep limit). Hours before it are "not retained", never "missing".
   */
  retainedFrom: number | null;
  /** Explicit failure records in the last 24 hours: a reading marked unavailable or invalid, outer or nested (tailnet, ports). */
  failureRecords: number;
};
export type SeverityCounts = Record<Severity, number>;
/** Counted in SQL over every stored incident, so no row limit can drop any. Sys itself retains a bounded number of resolved ones. */
export type IncidentCounts = { last24h: SeverityCounts; last7d: SeverityCounts; unresolved: SeverityCounts };
export type ObservatoryRecords = { now: number; hosts: HostObservation[]; incidentCounts: IncidentCounts };
export const INCIDENT_BASIS = "Counts of retained records. Sys keeps a bounded number of resolved incidents and retires old ones, so incidents it no longer holds are not counted.";
export const zeroCounts = (): SeverityCounts => ({ info: 0, low: 0, medium: 0, high: 0, critical: 0 });
/** The same counts, from a list (used by fixtures and tests; the host counts in SQL). */
export function countIncidents(now: number, list: { severity: Severity; firstSeen: number; state: IncidentRecord["state"] }[]): IncidentCounts {
  const c: IncidentCounts = { last24h: zeroCounts(), last7d: zeroCounts(), unresolved: zeroCounts() };
  for (const i of list) {
    if (i.firstSeen <= now && i.firstSeen >= now - 24 * 3_600_000) c.last24h[i.severity]++;
    if (i.firstSeen <= now && i.firstSeen >= now - 7 * 24 * 3_600_000) c.last7d[i.severity]++;
    if (i.state !== "resolved") c.unresolved[i.severity]++;
  }
  return c;
}

export type HostView = {
  id: string; name: string; platform: "windows" | "ubuntu";
  freshness: "fresh" | "stale" | "never";
  lastSeenAt: number | null; ageMs: number | null;
  /** Records received in each of the last 24 hours, oldest first. */
  hourly: { startsAt: number; records: number; state: HourState }[];
  /** Whole hours inside the retained history, in the last 23, when the host existed and sent no record. A gap, not a failure. */
  missingHours: number;
  /** Hours whose records may have been removed by retention. Not counted as missing. */
  unretainedHours: number;
  /** Records that say a reading failed. A failure is something recorded, not something absent. */
  failureRecords: number;
  coverage: { key: CoverageKey; label: string; reported: boolean | null }[];
  coverageAsOf: number | null;
};
/** records: rows exist. missing: confirmed gap inside retained history. unretained: older than what is kept. not_registered: before the host. */
export type HourState = "records" | "missing" | "unretained" | "not_registered";
export type Observatory = {
  provenance?: Provenance;
  at: number;
  incidents: { windowLabel: string; windowMs: number; total: number; bySeverity: SeverityCounts }[];
  openNow: { total: number; bySeverity: SeverityCounts };
  hosts: HostView[];
};
const HOUR = 3_600_000;

export function buildObservatory(r: ObservatoryRecords): Observatory {
  const windows = [{ windowLabel: "Last 24 hours", windowMs: 24 * HOUR }, { windowLabel: "Last 7 days", windowMs: 7 * 24 * HOUR }];
  const sum = (c: SeverityCounts) => SEVERITIES.reduce((n, s) => n + c[s], 0);
  const incidents = [r.incidentCounts.last24h, r.incidentCounts.last7d].map((bySeverity, k) => ({ ...windows[k]!, total: sum(bySeverity), bySeverity }));
  const openNow = { total: sum(r.incidentCounts.unresolved), bySeverity: r.incidentCounts.unresolved };

  const startHour = Math.floor(r.now / HOUR) * HOUR;
  const hosts = r.hosts.map((h): HostView => {
    const hourly = Array.from({ length: 24 }, (_, k) => {
      const startsAt = startHour - (23 - k) * HOUR;
      const records = h.recordTimes.filter((t) => t >= startsAt && t < startsAt + HOUR).length;
      const state: HourState = records > 0 ? "records" : h.createdAt >= startsAt + HOUR ? "not_registered"
        : h.retainedFrom !== null && startsAt < h.retainedFrom ? "unretained" : h.createdAt > startsAt ? "not_registered" : "missing";
      return { startsAt, records, state };
    });
    // The current, part-finished hour is never counted as missing.
    const missingHours = hourly.slice(0, 23).filter((x) => x.state === "missing").length;
    const unretainedHours = hourly.slice(0, 23).filter((x) => x.state === "unretained").length;
    const fresh = h.lastSeenAt !== null && r.now - h.lastSeenAt <= freshWindowMs(h.intervalSec);
    return {
      id: h.id, name: h.name, platform: h.platform, freshness: h.lastSeenAt === null ? "never" : fresh ? "fresh" : "stale",
      lastSeenAt: h.lastSeenAt, ageMs: h.lastSeenAt === null ? null : Math.max(0, r.now - h.lastSeenAt), hourly, missingHours, unretainedHours, failureRecords: h.failureRecords,
      coverage: COVERAGE_KEYS.map((key) => ({ key, label: COVERAGE_LABEL[key], reported: h.coverage ? h.coverage[key] : null })),
      coverageAsOf: h.sampleAt,
    };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { at: r.now, incidents, openNow, hosts };
}

/** Which of the fixed coverage flags a stored telemetry sample (as normalised on arrival) carries. */
export function coverageOf(payload: unknown): Record<CoverageKey, boolean> {
  const p = (payload && typeof payload === "object" ? payload : {}) as Record<string, any>;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  const values: Record<string, unknown> = {};
  if (Array.isArray(p.readings)) for (const g of p.readings) if (g && g.state === "live" && g.values && typeof g.values === "object") for (const [k, v] of Object.entries(g.values)) if (num(v)) values[k] = v;
  const family = (prefix: string) => Object.keys(values).some((k) => k.startsWith(prefix));
  return {
    cpu_use: num(p.cpu?.percent), cpu_temp: num(p.cpu?.tempC), memory: num(p.memory?.usedBytes) && num(p.memory?.totalBytes),
    storage: Array.isArray(p.storage) && p.storage.length > 0, network: num(p.network?.rxBytesPerSec) || num(p.network?.txBytesPerSec),
    gpu: !!p.gpu && (num(p.gpu.utilPercent) || num(p.gpu.tempC) || num(p.gpu.vramUsedBytes)),
    coolant: "coolant.temp" in values, pump: "pump.rpm" in values, fans: family("fan."), containers: Array.isArray(p.docker) && p.docker.length > 0,
  };
}
