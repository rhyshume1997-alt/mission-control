/**
 * Sys's Windows security reading: Defender, firewall profiles and a fixed set of event counts, sent by the desktop's
 * collector (collectors/windows_security.py) and checked again here.
 *
 * Pure: no database, HTTP or browser code. The collector counts; this module re-validates every field against the same
 * fixed event list, re-counts the summary and refuses a report that disagrees. What could not be read stays "not read"
 * all the way to the screen: no part of this ever says "secure", and absence of events is never a verdict. Product
 * names come from Windows Security Center and are untrusted text, shown as plain text only.
 */

export const SECTION_STATES = ["ok", "needs_admin", "unavailable", "invalid"] as const;
export type SectionState = (typeof SECTION_STATES)[number];
export const ROW_STATES = ["counted", "partial", "disabled", "needs_admin", "unavailable"] as const;
export type RowState = (typeof ROW_STATES)[number];
export type LogKey = "system" | "defender" | "firewall" | "security";
export type RunningMode = "active" | "passive" | "edr_block" | "not_running" | "other";
export type Action = "block" | "allow" | "not_configured";

/** The fixed event list, in the collector's order (collectors/windows_security.py EVENTS). */
export const SECURITY_EVENTS: readonly { log: LogKey; id: number; label: string }[] = [
  { log: "system", id: 7045, label: "Service installed" },
  { log: "system", id: 104, label: "Event log cleared" },
  { log: "system", id: 6008, label: "Unexpected shutdown" },
  { log: "defender", id: 1116, label: "Defender detected malware" },
  { log: "defender", id: 1117, label: "Defender acted on malware" },
  { log: "defender", id: 5001, label: "Defender real-time protection turned off" },
  { log: "firewall", id: 2083, label: "Firewall setting changed" },
  { log: "security", id: 4625, label: "Failed sign-in" },
  { log: "security", id: 4740, label: "Account locked out" },
  { log: "security", id: 4720, label: "User account created" },
  { log: "security", id: 4732, label: "Added to a local security group" },
  { log: "security", id: 4719, label: "Audit policy changed" },
  { log: "security", id: 1102, label: "Audit log cleared" },
];
export const PROFILE_NAMES = ["domain", "private", "public"] as const;

export type Defender = {
  state: SectionState;
  realTimeProtection: boolean | null;
  antivirusEnabled: boolean | null;
  serviceEnabled: boolean | null;
  runningMode: RunningMode | null;
  tamperProtected: boolean | null;
  signaturesUpdatedAt: number | null;
  signaturesOutOfDate: boolean | null;
  lastQuickScanAt: number | null;
  lastFullScanAt: number | null;
};
/**
 * `antivirusStates` is each antivirus product's Windows Security Center productState, in the same order as `antivirus`;
 * null from a collector too old to send it.
 */
export type Products = { state: SectionState; antivirus: string[]; antivirusStates: number[] | null; firewall: string[] };
/**
 * Decode a Security Center productState: bits 12 to 15 say whether real-time scanning is on (1), and bits 4 to 7 whether
 * the definitions are current (0) or out of date (1). Any other value in either nibble is "not known", never a guess.
 */
export function decodeProductState(state: number): { on: boolean | null; upToDate: boolean | null } {
  const scanner = (state >> 12) & 0xf;
  const definitions = (state >> 4) & 0xf;
  return { on: scanner === 1 ? true : scanner === 0 ? false : null, upToDate: definitions === 0 ? true : definitions === 1 ? false : null };
}
export const isDefenderName = (name: string) => /^(Windows|Microsoft) Defender/i.test(name);
export type FirewallProfile = { name: (typeof PROFILE_NAMES)[number]; enabled: boolean; inbound: Action; outbound: Action; active: boolean };
export type Firewall = { state: SectionState; profiles: FirewallProfile[] };
export type EventRow = { log: LogKey; id: number; state: RowState; count: number | null; capped: boolean };
/** Defender's detection history (Get-MpThreatDetection), counts only. Schema 2. */
export type Threats = { state: SectionState; total: number | null; recent: number | null; unresolved: number | null; failed: number | null; latestAt: number | null; capped: boolean };
export const SYSMON_STATES = ["ok", "not_installed", "disabled", "needs_admin", "unavailable", "invalid"] as const;
export type SysmonState = (typeof SYSMON_STATES)[number];
/** Sysmon's Operational log, if installed. Counts over 24 h and at most 8 program paths (user folder replaced). Schema 2. */
export type Sysmon = { state: SysmonState; processUserWritable: number | null; networkUserWritable: number | null; unsignedDrivers: number | null; capped: boolean; images: string[]; imagesTruncated: boolean };
export type Tally = { counted: number; partial: number; disabled: number; needsAdmin: number; unavailable: number; seen: number };
export type SecurityReading = {
  observedAt: number;
  intervalSec: number;
  windowHours: 24;
  state: "ok" | "unavailable" | "invalid";
  reason: string | null;
  defender: Defender | null;
  products: Products | null;
  firewall: Firewall | null;
  events: EventRow[];
  counts: Tally;
  /** Null for a schema 1 reading (an older collector) and for a reading that was not taken. */
  threats: Threats | null;
  sysmon: Sysmon | null;
  truncated: boolean;
};

/** Matches the collector's cap, which keeps the telemetry request under the host's limit. */
export const MAX_SECURITY_BYTES = 6 * 1024;
export const FUTURE_SKEW_MS = 5 * 60_000;
const COUNT_CAP = 1000;
const NAME_MAX = 60;
const MAX_PRODUCTS = 4;
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
/**
 * Every reason collectors/windows_security.py and transport.py can send for a reading that is not ok, each mapped to a
 * fixed phrase. The collector's own wording (which can carry an exception name) is never kept.
 */
const REASONS: readonly [RegExp, string][] = [
  [/^PowerShell did not finish within \d{1,2} seconds$/, "PowerShell did not finish in time"],
  [/^PowerShell could not be run, or its answer was too large$/, "PowerShell could not be run, or its answer was too large"],
  [/^PowerShell answered in an unexpected shape$/, "PowerShell answered in an unexpected shape"],
  [/^the reading failed \([A-Za-z]{1,40}\)$/, "the reading failed"],
  [/^the reading did not fit in the telemetry request this time$/, "the reading did not fit in the telemetry request this time"],
];
const fixedReason = (v: unknown): string | null => (typeof v === "string" ? REASONS.find(([p]) => p.test(v))?.[1] ?? null : null);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

class Rejected extends Error {}
const reject = (why: string): never => {
  throw new Rejected(why);
};
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function exactKeys(value: unknown, keys: readonly string[], what: string): Record<string, unknown> {
  if (!isRecord(value)) reject(`${what} is not an object`);
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record);
  if (actual.length !== keys.length || !keys.every((k) => Object.hasOwn(record, k))) reject(`${what} has unexpected fields`);
  return record;
}
const oneOf = <T extends string>(value: unknown, options: readonly T[], what: string): T => ((options as readonly unknown[]).includes(value) ? (value as T) : reject(what));
const flag = (value: unknown, what: string): boolean | null => (value === null || typeof value === "boolean" ? value : reject(`${what} is not true, false or null`));
const bool = (value: unknown, what: string): boolean => (typeof value === "boolean" ? value : reject(`${what} is not true or false`));
function when(value: unknown, what: string, observedAt: number): number | null {
  if (value === null) return null;
  if (typeof value !== "string" || !UTC.test(value)) return reject(`${what} is not a UTC time`);
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return reject(`${what} is not a UTC time`);
  return ms > observedAt + FUTURE_SKEW_MS ? reject(`${what} is in the future`) : ms;
}
function count(value: unknown, what: string, max: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : reject(`${what} is not a valid count`);
}

const DEFENDER_KEYS = ["state", "realTimeProtection", "antivirusEnabled", "serviceEnabled", "runningMode", "tamperProtected", "signaturesUpdatedAt", "signaturesOutOfDate", "lastQuickScanAt", "lastFullScanAt"] as const;
function defender(value: unknown, observedAt: number): Defender {
  const d = exactKeys(value, DEFENDER_KEYS, "Defender");
  const state = oneOf(d.state, SECTION_STATES, "Defender state");
  const out: Defender = {
    state,
    realTimeProtection: flag(d.realTimeProtection, "real-time protection"),
    antivirusEnabled: flag(d.antivirusEnabled, "antivirus enabled"),
    serviceEnabled: flag(d.serviceEnabled, "Defender service"),
    runningMode: d.runningMode === null ? null : oneOf(d.runningMode, ["active", "passive", "edr_block", "not_running", "other"] as const, "Defender running mode"),
    tamperProtected: flag(d.tamperProtected, "tamper protection"),
    signaturesUpdatedAt: when(d.signaturesUpdatedAt, "signature date", observedAt),
    signaturesOutOfDate: flag(d.signaturesOutOfDate, "signatures out of date"),
    lastQuickScanAt: when(d.lastQuickScanAt, "last quick scan", observedAt),
    lastFullScanAt: when(d.lastFullScanAt, "last full scan", observedAt),
  };
  // A section that was not read carries no values at all; one that was read must at least say its running mode.
  if (state !== "ok" && DEFENDER_KEYS.some((k) => k !== "state" && out[k] !== null)) reject("Defender was not read but has values");
  if (state === "ok" && out.runningMode === null) reject("Defender was read but has no running mode");
  return out;
}

function names(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_PRODUCTS) return reject(`${what} list`);
  const list = value.map((n) => (typeof n === "string" && n.trim() && n === n.trim() && n.length <= NAME_MAX && !CONTROL.test(n) ? n : reject(`${what} name`)));
  if (new Set(list).size !== list.length) reject(`${what} name listed twice`);
  return list;
}
function products(value: unknown): Products {
  const p = exactKeys(value, isRecord(value) && Object.hasOwn(value, "antivirusStates") ? ["state", "antivirus", "antivirusStates", "firewall"] : ["state", "antivirus", "firewall"], "products");
  const state = oneOf(p.state, SECTION_STATES, "products state");
  const antivirus = names(p.antivirus, "antivirus product");
  const raw = p.antivirusStates ?? null;
  if (raw !== null && (!Array.isArray(raw) || raw.length !== antivirus.length || !raw.every((v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 0xffffff))) reject("antivirus product states");
  const out = { state, antivirus, antivirusStates: raw as number[] | null, firewall: names(p.firewall, "firewall product") };
  if (state !== "ok" && (out.antivirus.length || out.firewall.length || out.antivirusStates?.length)) reject("products were not read but are listed");
  return out;
}

function firewall(value: unknown): Firewall {
  const f = exactKeys(value, ["state", "profiles"], "firewall");
  const state = oneOf(f.state, SECTION_STATES, "firewall state");
  if (!Array.isArray(f.profiles)) return reject("firewall profiles");
  const profiles = (f.profiles as unknown[]).map((raw, i): FirewallProfile => {
    const p = exactKeys(raw, ["name", "enabled", "inbound", "outbound", "active"], `firewall profile ${i + 1}`);
    const actions = ["block", "allow", "not_configured"] as const;
    return { name: oneOf(p.name, PROFILE_NAMES, "firewall profile name"), enabled: bool(p.enabled, "firewall enabled"), inbound: oneOf(p.inbound, actions, "inbound action"), outbound: oneOf(p.outbound, actions, "outbound action"), active: bool(p.active, "active profile") };
  });
  if (state === "ok" ? profiles.map((p) => p.name).join() !== PROFILE_NAMES.join() : profiles.length) reject(state === "ok" ? "the firewall must list domain, private and public once each, in order" : "the firewall was not read but lists profiles");
  return { state, profiles };
}

function events(value: unknown): EventRow[] {
  if (!Array.isArray(value) || value.length !== SECURITY_EVENTS.length) return reject("the event list is not the fixed set");
  return (value as unknown[]).map((raw, i): EventRow => {
    const what = `event row ${i + 1}`;
    const r = exactKeys(raw, ["log", "id", "state", "count", "capped"], what);
    const fixed = SECURITY_EVENTS[i]!;
    if (r.log !== fixed.log || r.id !== fixed.id) reject(`${what} is not ${fixed.log} ${fixed.id}`);
    const state = oneOf(r.state, ROW_STATES, `${what} state`);
    const capped = bool(r.capped, `${what} capped flag`);
    const readable = state === "counted" || state === "partial";
    const n = r.count === null ? null : count(r.count, `${what} count`, COUNT_CAP);
    // A row that was not read has no number. A capped row sits at the cap; exactly 1,000 uncapped is a real count.
    if (readable !== (n !== null)) reject(readable ? `${what} was read but has no count` : `${what} was not read but has a count`);
    if (capped && n !== COUNT_CAP) reject(`${what} capped flag does not match its count`);
    return { log: fixed.log, id: fixed.id, state, count: n, capped };
  });
}

export function tally(rows: EventRow[]): Tally {
  return {
    counted: rows.filter((r) => r.state === "counted").length,
    partial: rows.filter((r) => r.state === "partial").length,
    disabled: rows.filter((r) => r.state === "disabled").length,
    needsAdmin: rows.filter((r) => r.state === "needs_admin").length,
    unavailable: rows.filter((r) => r.state === "unavailable").length,
    seen: rows.reduce((sum, r) => sum + (r.count ?? 0), 0),
  };
}

function threats(value: unknown, observedAt: number): Threats {
  const t = exactKeys(value, ["state", "total", "recent", "unresolved", "failed", "latestAt", "capped"], "threat history");
  const state = oneOf(t.state, SECTION_STATES, "threat history state");
  const n = (v: unknown, what: string) => (v === null ? null : count(v, what, COUNT_CAP));
  const out: Threats = { state, total: n(t.total, "threat total"), recent: n(t.recent, "recent detections"), unresolved: n(t.unresolved, "unresolved detections"), failed: n(t.failed, "failed actions"), latestAt: when(t.latestAt, "latest detection", observedAt), capped: bool(t.capped, "threat capped flag") };
  const values = [out.total, out.recent, out.unresolved, out.failed];
  if (state !== "ok") { if (values.some((v) => v !== null) || out.latestAt !== null || out.capped) reject("the threat history was not read but has values"); return out; }
  if (values.some((v) => v === null)) reject("the threat history was read but has no counts");
  if ([out.recent, out.unresolved, out.failed].some((v) => v! > out.total!)) reject("threat counts exceed the total");
  if (out.total === 0 && out.latestAt !== null) reject("a detection time without a detection");
  if (out.capped && out.total !== COUNT_CAP) reject("threat capped flag does not match its count");
  return out;
}

const IMAGE_MAX = 200;
function sysmon(value: unknown): Sysmon {
  const m = exactKeys(value, ["state", "processUserWritable", "networkUserWritable", "unsignedDrivers", "capped", "images", "imagesTruncated"], "Sysmon");
  const state = oneOf(m.state, SYSMON_STATES, "Sysmon state");
  const n = (v: unknown, what: string) => (v === null ? null : count(v, what, COUNT_CAP));
  if (!Array.isArray(m.images) || m.images.length > 8) return reject("Sysmon program list");
  const images = (m.images as unknown[]).map((p) => (typeof p === "string" && p.length > 0 && p.length <= IMAGE_MAX && !CONTROL.test(p) && /^(%USERPROFILE%|[A-Za-z]:)\\/.test(p) ? p : reject("Sysmon program path")));
  if (new Set(images).size !== images.length) reject("Sysmon program listed twice");
  if (images.some((p) => /^[A-Za-z]:\\Users\\(?!Public\\)/i.test(p))) reject("Sysmon program path names an account");
  const out: Sysmon = { state, processUserWritable: n(m.processUserWritable, "Sysmon process count"), networkUserWritable: n(m.networkUserWritable, "Sysmon network count"), unsignedDrivers: n(m.unsignedDrivers, "Sysmon driver count"), capped: bool(m.capped, "Sysmon capped flag"), images, imagesTruncated: bool(m.imagesTruncated, "Sysmon truncated flag") };
  const values = [out.processUserWritable, out.networkUserWritable, out.unsignedDrivers];
  if (state !== "ok") { if (values.some((v) => v !== null) || images.length || out.capped || out.imagesTruncated) reject("Sysmon was not read but has values"); return out; }
  if (values.some((v) => v === null)) reject("Sysmon was read but has no counts");
  if (images.length > out.processUserWritable! + out.networkUserWritable!) reject("more Sysmon programs than events");
  return out;
}

const REPORT_KEYS_V1 = ["schema", "source", "observedAt", "intervalSec", "windowHours", "state", "reason", "defender", "products", "firewall", "events", "counts", "truncated"] as const;
const REPORT_KEYS_V2 = [...REPORT_KEYS_V1, "threats", "sysmon"] as const;

/** Strictly validate one collector reading. Throws nothing: a reading that fails any check is refused with the reason. */
export function parseSecurityReading(input: unknown, receivedAt: number): { ok: true; value: SecurityReading } | { ok: false; error: string } {
  try {
    if (new TextEncoder().encode(JSON.stringify(input) ?? "").length > MAX_SECURITY_BYTES) reject("the report is too large");
    if (!isRecord(input)) reject("the report is not an object");
    const schema = (input as Record<string, unknown>).schema;
    if (schema !== 1 && schema !== 2) reject("unsupported report version");
    const r = exactKeys(input, schema === 1 ? REPORT_KEYS_V1 : REPORT_KEYS_V2, "the report");
    if (r.source !== "windows-security") reject("unknown security source");
    if (typeof r.observedAt !== "string" || !UTC.test(r.observedAt) || !Number.isFinite(Date.parse(r.observedAt))) reject("observation time");
    const observedAt = Date.parse(r.observedAt as string);
    if (observedAt > receivedAt + FUTURE_SKEW_MS) reject("the observation is dated in the future");
    const intervalSec = count(r.intervalSec, "interval", 3600);
    if (intervalSec < 60) reject("interval");
    if (r.windowHours !== 24) reject("event window");
    const state = oneOf(r.state, ["ok", "unavailable", "invalid"] as const, "source state");
    // Only the reasons the collector can write are accepted, so a collector's free text never reaches Sys's words.
    const reason = r.reason === null ? null : fixedReason(r.reason) ?? reject("reason");
    if (typeof r.truncated !== "boolean") reject("truncated flag");
    if (state !== "ok") {
      if (reason === null) reject("an unavailable source must say why");
      if (r.defender !== null || r.products !== null || r.firewall !== null || !Array.isArray(r.events) || r.events.length || (schema === 2 && (r.threats !== null || r.sysmon !== null))) reject("an unavailable source cannot carry readings");
    } else if (reason !== null) reject("a successful reading has no reason");
    const value: SecurityReading = state === "ok"
      ? { observedAt, intervalSec, windowHours: 24, state, reason, defender: defender(r.defender, observedAt), products: products(r.products), firewall: firewall(r.firewall), events: events(r.events), counts: tally([]), threats: schema === 2 ? threats(r.threats, observedAt) : null, sysmon: schema === 2 ? sysmon(r.sysmon) : null, truncated: r.truncated as boolean }
      : { observedAt, intervalSec, windowHours: 24, state, reason, defender: null, products: null, firewall: null, events: [], counts: tally([]), threats: null, sysmon: null, truncated: r.truncated as boolean };
    value.counts = tally(value.events);
    const reported = exactKeys(r.counts, ["counted", "partial", "disabled", "needsAdmin", "unavailable", "seen"], "counts");
    for (const k of ["counted", "partial", "disabled", "needsAdmin", "unavailable", "seen"] as const) {
      if (count(reported[k], `${k} count`, SECURITY_EVENTS.length * COUNT_CAP) !== value.counts[k]) reject(`the ${k} count does not match the events listed`);
    }
    return { ok: true, value };
  } catch (error) {
    if (error instanceof Rejected) return { ok: false, error: error.message };
    return { ok: false, error: "the report could not be read" };
  }
}

/** A reading is current for twice the collector's interval plus a minute, and never less than three minutes. */
export const freshFor = (intervalSec: number) => Math.max(3 * 60_000, intervalSec * 2_000 + 60_000);

/** What Sys shows. `status: "current"` means the reading is recent and valid, never that the PC is secure. */
export type SysWindowsSecurityView = {
  source: "windows-security";
  /** The collector's enrolled name, so a reading is never attributed to the wrong PC. */
  device: string | null;
  status: "not_connected" | "unavailable" | "current";
  presence: "not_connected" | "disconnected" | "available";
  reason: string;
  lastReportAt: number | null;
  lastSuccessfulAt: number | null;
  reading: SecurityReading | null;
  /** Plain statements of what needs a look, measured only. */
  attention: string[];
  /** What was not read, so its absence is never mistaken for good news. */
  notRead: string[];
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const SIGNATURES_OLD_MS = 7 * 86_400_000;
const sectionWhy: Record<Exclude<SectionState, "ok">, string> = { needs_admin: "needs administrator rights", unavailable: "could not be read", invalid: "answered in an unexpected shape" };

function findings(r: SecurityReading): { attention: string[]; notRead: string[] } {
  const attention: string[] = [];
  const notRead: string[] = [];
  const d = r.defender!;
  let coveredByAnother = false;
  if (d.state !== "ok") notRead.push(`Defender status ${sectionWhy[d.state]}.`);
  else {
    if (d.runningMode === "passive") {
      const p = r.products!;
      const others = p.state === "ok" && p.antivirusStates !== null
        ? p.antivirus.map((name, k) => ({ name, ...decodeProductState(p.antivirusStates![k]!) })).filter((x) => !isDefenderName(x.name))
        : null;
      const inUse = others?.find((x) => x.on === true) ?? null;
      if (others === null) attention.push("Defender is in passive mode. Whether another antivirus is on could not be read.");
      else if (!inUse) attention.push(others.length ? "Defender is in passive mode and no other registered antivirus is on." : "Defender is in passive mode and no other antivirus is registered.");
      else if (inUse.upToDate === false) attention.push("Defender is passive; the antivirus in use reports out-of-date definitions.");
      // Another antivirus is on and current: a passive Defender, and one that never scans, is expected and not something to look at.
      coveredByAnother = !!inUse && inUse.upToDate !== false;
    }
    else if (d.realTimeProtection !== true) attention.push(d.realTimeProtection === false ? "Defender real-time protection is off." : "Defender real-time protection state was not reported.");
    if (d.runningMode === "not_running" || d.runningMode === "other") attention.push(`Defender's running mode is ${d.runningMode === "other" ? "not one Sys recognises" : "not running"}.`);
    if (d.signaturesOutOfDate === true) attention.push("Defender says its signatures are out of date.");
    else if (d.signaturesUpdatedAt === null) attention.push("No Defender signature date was reported.");
    else if (r.observedAt - d.signaturesUpdatedAt > SIGNATURES_OLD_MS) attention.push("Defender signatures are more than 7 days old.");
    if (!coveredByAnother && d.lastQuickScanAt === null && d.lastFullScanAt === null) attention.push("Defender has no scan on record.");
  }
  const p = r.products!;
  if (p.state !== "ok") notRead.push(`Registered security products ${sectionWhy[p.state]}.`);
  const f = r.firewall!;
  if (f.state !== "ok") notRead.push(`Windows Firewall ${sectionWhy[f.state]}.`);
  else {
    const off = f.profiles.filter((x) => !x.enabled);
    if (off.length) attention.push(`Windows Firewall is off for the ${off.map((x) => x.name).join(" and ")} profile${off.length === 1 ? "" : "s"}${off.some((x) => x.active) ? ", including one in use" : ""}.`);
    const open = f.profiles.filter((x) => x.enabled && x.inbound === "allow");
    if (open.length) attention.push(`Windows Firewall allows inbound connections by default on the ${open.map((x) => x.name).join(" and ")} profile${open.length === 1 ? "" : "s"}.`);
  }
  for (const row of r.events) {
    const label = SECURITY_EVENTS.find((e) => e.log === row.log && e.id === row.id)!.label;
    if (row.count) attention.push(`${label}: ${row.capped ? "at least " : ""}${row.count} in 24 h${row.state === "partial" ? " (the log does not reach back 24 h, so possibly more)" : ""}.`);
  }
  const logName: Record<LogKey, string> = { system: "System", defender: "Defender", firewall: "Firewall", security: "Security" };
  const off = [...new Set(r.events.filter((e) => e.state === "disabled").map((e) => e.log))];
  for (const log of off) attention.push(`The ${logName[log]} event log is turned off, so its events are not being recorded.`);
  const admin = r.events.filter((e) => e.state === "needs_admin").length;
  const missing = r.events.filter((e) => e.state === "unavailable").length;
  const partial = r.events.filter((e) => e.state === "partial").length;
  if (admin) notRead.push(`${plural(admin, "event type")} need${admin === 1 ? "s" : ""} administrator rights (the Security log) and ${admin === 1 ? "was" : "were"} not read.`);
  if (missing) notRead.push(`${plural(missing, "event type")} could not be counted.`);
  if (partial) notRead.push(`${plural(partial, "event type")} come${partial === 1 ? "s" : ""} from a log that does not reach back 24 h, so a zero there proves nothing.`);
  if (r.truncated) notRead.push("Not every registered product name fitted in the report.");
  const t = r.threats;
  if (t === null) notRead.push("Defender's detection history was not sent (an older collector).");
  else if (t.state !== "ok") notRead.push(`Defender's detection history ${sectionWhy[t.state]}.`);
  else {
    if (t.unresolved) attention.push(`Defender has ${plural(t.unresolved, "detection")} on record that ${t.unresolved === 1 ? "was" : "were"} not dealt with.`);
    if (t.recent) attention.push(`Defender recorded ${plural(t.recent, "detection")} in 24 h.`);
  }
  const m = r.sysmon;
  if (m === null) notRead.push("Sysmon was not checked (an older collector).");
  else if (m.state === "not_installed") notRead.push("Sysmon is not installed, so program starts and network connections are not recorded.");
  else if (m.state === "disabled") attention.push("Sysmon's log is turned off, so program starts are not being recorded.");
  else if (m.state !== "ok") notRead.push(`Sysmon's log ${sectionWhy[m.state]}.`);
  else {
    if (m.processUserWritable) attention.push(`Programs started from user-writable folders: ${m.capped ? "at least " : ""}${m.processUserWritable} in 24 h.`);
    if (m.networkUserWritable) attention.push(`Network connections by programs in user-writable folders: ${m.capped ? "at least " : ""}${m.networkUserWritable} in 24 h.`);
    if (m.unsignedDrivers) attention.push(`Unsigned drivers loaded: ${m.unsignedDrivers} in 24 h.`);
  }
  return { attention, notRead };
}

/** Sys's view from the newest reading and the newest successful one. Never "secure", whatever the figures say. */
export function sysWindowsSecurity(latest: SecurityReading | null, lastOk: SecurityReading | null, now: number, device: string | null = null): SysWindowsSecurityView {
  const base = { source: "windows-security" as const, device, lastReportAt: latest?.observedAt ?? null, lastSuccessfulAt: lastOk?.observedAt ?? null };
  if (!latest) return { ...base, status: "not_connected", presence: "not_connected", reason: "The desktop's Windows security reading is not connected.", reading: null, attention: [], notRead: [] };
  const unavailable = (why: string): SysWindowsSecurityView => ({ ...base, status: "unavailable", presence: "disconnected", reason: `Desktop security reading unavailable: ${why}`, reading: null, attention: [], notRead: [] });
  if (now - latest.observedAt > freshFor(latest.intervalSec)) return unavailable("no recent reading from the desktop.");
  if (latest.state !== "ok") return unavailable(`${latest.reason ?? "it could not be read"}.`);
  const { attention, notRead } = findings(latest);
  const summary = attention.length ? `Desktop security: ${plural(attention.length, "thing")} to look at.` : "Desktop security: nothing flagged in what Sys could read.";
  return { ...base, status: "current", presence: "available", reading: latest, attention, notRead, reason: notRead.length ? `${summary} ${plural(notRead.length, "part")} not read.` : summary };
}
