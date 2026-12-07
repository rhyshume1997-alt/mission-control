/**
 * Sys's detection engine. Pure and deterministic: the same inputs always give the same findings. No AI, no database, no
 * HTTP. The host gathers SysInputs from what collectors and Mission Control itself recorded (host/sys-store.ts).
 *
 * Every rule reports an outcome on every run, so nothing is ever silent:
 * - fired:          one or more findings.
 * - clear:          the data was current and readable, and the rule did not match. Not a verdict that all is well.
 * - unavailable:    the source was connected but is not readable now (late, failed, needs admin, no approved list).
 * - not_collected:  the source has never reported here (not installed or not configured).
 * A source that stopped also raises its own monitoring_unavailable finding.
 *
 * Text from collectors (device names from Tailscale, monitor names from Kuma, program paths, antivirus names) never
 * appears in a title, summary or outcome note: those are Sys's own fixed words. Such text is kept in the evidence only.
 *
 * A live incident is marked cleared only by a fresh, complete negative observation of the same subject: each run lists
 * the scopes it fully observed (`scopes`). A rule that could not read everything clears nothing.
 */
import { createHash } from "node:crypto";
import { RULES, RULESET_VERSION, ruleById, severityRank, type Classification, type RuleId, type Severity } from "./rules.ts";
import { decodeProductState, freshFor, isDefenderName, type SecurityReading } from "./windows-security.ts";
import { MONITORING_FRESH_MS, type Observation } from "./monitoring.ts";
import { portKey, type SourcesReading } from "./sources.ts";

export type CollectorInfo = { id: string; name: string; platform: "windows" | "ubuntu"; intervalSec: number; createdAt: number; lastHeartbeatAt: number | null };
/** One per Windows collector that has sent a security reading. */
export type WindowsInput = { collectorId: string; device: string; latest: SecurityReading; lastOk: SecurityReading | null };
export type KumaInput = { latest: Observation; lastOk: Observation | null };
/** `latest` is null when the newest report was refused; `latestAt` is still when it arrived. */
export type SourcesInput = { collectorId: string; device: string; platform: "windows" | "ubuntu"; latest: SourcesReading | null; latestAt: number; lastOkAt: number | null };
export type BudgetHit = { taskId: string; at: number; kind: "blocked" | "overrun"; detail: string };
export type PermissionRefusal = { taskId: string; at: number; action: string };
export type CredentialSignal = { kind: "worker_credential_refused" | "collector_credential_refused"; at: number; count: number };
export type BackupInput = { enabled: boolean; count: number; latest: { at: number; verifiedAt: number | null; verifyOk: boolean | null; rehearsedAt: number | null; rehearsalOk: boolean | null } | null };
/** Owner-approved lists. null means the owner has not approved a list yet, so "unfamiliar" cannot be judged. */
export type Baselines = { tailnet: ReadonlySet<string> | null; ports: ReadonlySet<string> | null; programs: ReadonlySet<string> | null };

export type SysInputs = {
  now: number;
  collectors: CollectorInfo[];
  windows: WindowsInput[];
  kuma: KumaInput | null;
  sources: SourcesInput[];
  /** Times of Mission Control sign-in failures in the last 24 h. */
  failedLogins: number[];
  /** Times of agent actions refused because a gate was closed, last 24 h. */
  gateRefusals: number[];
  refusals: PermissionRefusal[];
  signals: CredentialSignal[];
  budget: BudgetHit[];
  backups: BackupInput;
  baselines: Baselines;
  /** AdGuard Home is not installed yet; always null until a collector exists. */
  adguard: null;
};

export type Evidence = Record<string, string | number | boolean | null>;
export type Finding = {
  ruleId: RuleId;
  ruleVersion: number;
  severity: Severity;
  classification: Classification;
  title: string;
  /** Stable identity of what the finding is about, within its rule. With the rule id it is the deduplication key. */
  subject: string;
  /** One plain sentence in Sys's words, built from the evidence only. */
  summary: string;
  evidence: Evidence;
  /** Identifies the observation. A repeat with the same key is the same occurrence; a new key is a new occurrence. */
  observationKey: string;
  action: string;
};
export type OutcomeStatus = "fired" | "clear" | "unavailable" | "not_collected";
export type RuleOutcome = { ruleId: RuleId; status: OutcomeStatus; note: string };
/**
 * scopes: what this run observed completely, as `rule|subject` (exact) or `rule|prefix:` (every subject under it). Only a
 * live incident inside one of these scopes and not found again may be marked cleared.
 * overflow: findings not emitted because a rule hit its per-run limit (a compromised collector cannot flood incidents).
 */
export type Evaluation = { at: number; ruleset: string; findings: Finding[]; outcomes: RuleOutcome[]; scopes: string[]; overflow: { ruleId: RuleId; dropped: number }[] };
/** At most this many findings per rule per run; the rest are counted as overflow. Higher severities are kept by the store. */
export const MAX_FINDINGS_PER_RULE = 20;

export const thresholds = {
  failedLogins15m: 5,
  failedLogins24h: 10,
  backupStaleDays: 7,
  /** A collector is silent after this many missed intervals, and never sooner than 5 minutes. */
  collectorMissedIntervals: 6,
  collectorSilentMinMs: 5 * 60_000,
  signaturesOldMs: 7 * 86_400_000,
  dayMs: 86_400_000,
};

/** A short, stable identity for collector text (a program path, a monitor name), so the text itself is never a subject. */
export const textId = (text: string) => createHash("sha256").update(text.toLowerCase()).digest("hex").slice(0, 16);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"));
const sourcesFresh = (r: SourcesReading) => Math.max(3 * 60_000, r.intervalSec * 2_000 + 60_000);

type Ctx = { inputs: SysInputs; findings: Finding[]; outcomes: Map<RuleId, RuleOutcome>; scopes: Set<string>; overflow: Map<RuleId, number> };

function emit(ctx: Ctx, id: RuleId, subject: string, summary: string, evidence: Evidence, observationKey: string) {
  const rule = ruleById(id)!;
  for (const field of Object.keys(evidence)) if (!rule.evidence.includes(field)) throw new Error(`rule ${id} has no evidence field ${field}`);
  ctx.outcomes.set(id, { ruleId: id, status: "fired", note: "" });
  if (ctx.findings.filter((f) => f.ruleId === id).length >= MAX_FINDINGS_PER_RULE) {
    ctx.overflow.set(id, (ctx.overflow.get(id) ?? 0) + 1);
    return;
  }
  ctx.findings.push({ ruleId: id, ruleVersion: rule.version, severity: rule.severity, classification: rule.classification, title: rule.title, subject, summary, evidence, observationKey, action: rule.action });
}
/** Record that `rule` observed `scope` completely this run (an exact subject, or a prefix ending in ":"). */
const observed = (ctx: Ctx, id: RuleId, scope: string) => { ctx.scopes.add(`${id}|${scope}`); };
/** Is a subject inside one of the scopes a run observed for its rule? */
export function inScope(scopes: readonly string[], ruleId: string, subject: string): boolean {
  return scopes.some((x) => {
    const bar = x.indexOf("|");
    if (x.slice(0, bar) !== ruleId) return false;
    const scope = x.slice(bar + 1);
    return scope.endsWith(":") ? subject.startsWith(scope) : subject === scope;
  });
}
/** Several collectors can speak to one rule: the most telling outcome wins (fired, then unavailable, then clear). */
const precedence: Record<OutcomeStatus, number> = { not_collected: 0, clear: 1, unavailable: 2, fired: 3 };
function outcome(ctx: Ctx, id: RuleId, status: Exclude<OutcomeStatus, "fired">, note: string) {
  const current = ctx.outcomes.get(id);
  if (current && precedence[current.status] > precedence[status]) return;
  ctx.outcomes.set(id, { ruleId: id, status, note });
}
/** Only when nothing else has been said about the rule. */
function fallback(ctx: Ctx, id: RuleId, status: Exclude<OutcomeStatus, "fired">, note: string) {
  if (!ctx.outcomes.has(id)) ctx.outcomes.set(id, { ruleId: id, status, note });
}

// ---- Windows desktop (Defender, firewall, event logs, Sysmon) -------------------------------------------------------

export type OtherAntivirus = { name: string; state: number; on: boolean | null; upToDate: boolean | null };
/**
 * The antivirus products registered with Windows Security Center other than Defender, decoded from their productState,
 * and the one in use (the first that is on). `others` is null when the products or their states could not be read.
 */
export function antivirusInUse(r: SecurityReading): { others: OtherAntivirus[] | null; primary: OtherAntivirus | null } {
  const p = r.products;
  if (!p || p.state !== "ok" || p.antivirusStates === null) return { others: null, primary: null };
  const others = p.antivirus.map((name, k) => ({ name, state: p.antivirusStates![k]!, ...decodeProductState(p.antivirusStates![k]!) })).filter((x) => !isDefenderName(x.name));
  return { others, primary: others.find((x) => x.on === true) ?? null };
}

const WINDOWS_RULES: RuleId[] = ["defender.detection", "defender.unresolved", "defender.protection_off", "defender.signatures_old", "antivirus.definitions_old", "firewall.active_profile_off", "firewall.inactive_profile_off", "windows.log_cleared", "windows.security_config_changed", "windows.service_installed", "windows.log_disabled", "sysmon.user_writable_program", "sysmon.unsigned_driver"];

function windows(ctx: Ctx) {
  const list = ctx.inputs.windows;
  if (!list.length) {
    for (const id of WINDOWS_RULES) outcome(ctx, id, "not_collected", "The desktop's Windows security reading has never reported.");
    outcome(ctx, "source.windows_security_unavailable", "not_collected", "The desktop's Windows security reading has never reported.");
    return;
  }
  for (const w of list) windowsOne(ctx, w);
}

/** One Windows collector. Its findings, outcomes and clearing scopes are its own: another desktop never clears them. */
function windowsOne(ctx: Ctx, w: WindowsInput) {
  const now = ctx.inputs.now;
  const r = w.latest;
  const subject = `desktop:${w.collectorId}`;
  const device = w.device;
  const late = now - r.observedAt > freshFor(r.intervalSec);
  if (late || r.state !== "ok") {
    // The reason is one of the collector's fixed phrases (windows-security.ts normalises it); never free text.
    const reason = late ? "no recent reading from the desktop" : r.reason ?? "the reading could not be read";
    emit(ctx, "source.windows_security_unavailable", subject, `Sys cannot see the security status of ${device}: ${reason}.`,
      { device, reason, lastSuccessfulAt: iso(w.lastOk?.observedAt ?? null) }, "stopped");
    for (const id of WINDOWS_RULES) outcome(ctx, id, "unavailable", "A desktop's security reading is not current.");
    return;
  }
  outcome(ctx, "source.windows_security_unavailable", "clear", "The desktop's security reading is current.");
  observed(ctx, "source.windows_security_unavailable", subject);
  const row = (id: number) => r.events.find((e) => e.id === id) ?? null;
  const n = (id: number) => row(id)?.count ?? null;
  const readable = (id: number) => { const e = row(id); return e !== null && (e.state === "counted" || e.state === "partial"); };
  /** A full 24-hour count: the only kind of zero that can clear a finding. */
  const complete = (id: number) => row(id)?.state === "counted" && row(id)?.capped === false;
  const clear = (id: RuleId, note: string) => { outcome(ctx, id, "clear", note); observed(ctx, id, subject); };

  // The other registered antivirus products and, from a current collector, whether each is on and up to date.
  const av = antivirusInUse(r);
  // Defender detections: the product's own records, the only "confirmed threat" source.
  const d = r.defender!;
  const t = r.threats;
  const detections = n(1116);
  const threatsOk = t !== null && t.state === "ok";
  if (!readable(1116) && !threatsOk) outcome(ctx, "defender.detection", "unavailable", "Neither Defender's log nor its detection history could be read.");
  else if ((detections ?? 0) > 0 || (threatsOk && t.recent! > 0)) {
    emit(ctx, "defender.detection", subject, `Defender recorded ${plural(Math.max(detections ?? 0, threatsOk ? t.recent! : 0), "detection")} on ${device} in the last 24 hours.`,
      { device, detectionEvents24h: detections, recentDetections: threatsOk ? t.recent : null, latestDetectionAt: threatsOk ? iso(t.latestAt) : null },
      `${threatsOk ? `${t.total}:${t.latestAt ?? ""}` : ""}|${detections ?? ""}`);
  } else if (complete(1116) && threatsOk && !t.capped) {
    clear("defender.detection", "No detection in what was read.");
    // Defender's records are clear, but when another product is the antivirus in use, its own detections are not read:
    // that is a gap, never a clean result.
    if (av.primary) outcome(ctx, "defender.detection", "unavailable", "Defender recorded nothing, but another antivirus is in use and Sys cannot read its detection history.");
  }
  else outcome(ctx, "defender.detection", "unavailable", "Nothing counted, but part of Defender's record could not be read in full.");

  if (!threatsOk) outcome(ctx, "defender.unresolved", t === null ? "not_collected" : "unavailable", t === null ? "The collector is too old to send Defender's detection history." : "Defender's detection history could not be read.");
  else if (t.unresolved! > 0 || t.failed! > 0) {
    emit(ctx, "defender.unresolved", subject, `Defender has ${plural(Math.max(t.unresolved!, t.failed!), "detection")} on ${device} that ${Math.max(t.unresolved!, t.failed!) === 1 ? "was" : "were"} not dealt with.`,
      { device, unresolved: t.unresolved, failedActions: t.failed, latestDetectionAt: iso(t.latestAt) }, `${t.unresolved}:${t.failed}:${t.latestAt ?? ""}`);
  } else if (!t.capped) clear("defender.unresolved", "Every recorded detection was dealt with.");
  else outcome(ctx, "defender.unresolved", "unavailable", "Defender's detection history was too long to read in full.");

  if (d.state !== "ok") {
    outcome(ctx, "defender.protection_off", "unavailable", "Defender's status could not be read.");
    outcome(ctx, "defender.signatures_old", "unavailable", "Defender's status could not be read.");
  } else {
    const turnedOff = n(5001);
    const defenderOn = d.realTimeProtection === true && d.runningMode !== "passive" && d.runningMode !== "not_running";
    const otherText = av.others === null ? null : av.others.map((o) => `${o.name} (${o.on === true ? "on" : o.on === false ? "off" : "state not known"})`).join(", ") || "none";
    const evidence = { device, runningMode: d.runningMode, realTimeProtection: d.realTimeProtection, otherAntivirus: otherText, turnedOffEvents24h: turnedOff };
    if (defenderOn) {
      if ((turnedOff ?? 0) > 0) emit(ctx, "defender.protection_off", subject, `Defender's real-time protection was turned off ${plural(turnedOff!, "time")} on ${device} in the last 24 hours.`, evidence, `${d.runningMode}:${d.realTimeProtection}:${turnedOff}`);
      else if (complete(5001)) clear("defender.protection_off", "Defender's real-time protection is on.");
      else outcome(ctx, "defender.protection_off", "unavailable", "Protection is on now, but the record of it being turned off could not be read in full.");
    } else if (av.primary) {
      clear("defender.protection_off", "Defender is passive and another registered antivirus is on.");
    } else if (av.others === null || av.others.some((o) => o.on === null)) {
      outcome(ctx, "defender.protection_off", "unavailable", "Defender's real-time protection is off, and whether another registered antivirus is on could not be read.");
    } else {
      emit(ctx, "defender.protection_off", subject, `No registered antivirus is providing real-time protection on ${device}.`, evidence, `${d.runningMode}:${d.realTimeProtection}:${av.others.length}`);
    }

    if (d.runningMode === "passive") clear("defender.signatures_old", "Defender is passive, so its signatures are not relied on.");
    else if (d.signaturesOutOfDate === true || (d.signaturesUpdatedAt !== null && r.observedAt - d.signaturesUpdatedAt > thresholds.signaturesOldMs)) {
      emit(ctx, "defender.signatures_old", subject, `Defender's signatures on ${device} are out of date.`,
        { device, signaturesUpdatedAt: iso(d.signaturesUpdatedAt), signaturesOutOfDate: d.signaturesOutOfDate }, `${d.signaturesUpdatedAt ?? ""}`);
    } else if (d.signaturesUpdatedAt !== null) clear("defender.signatures_old", "Signatures are recent.");
    else outcome(ctx, "defender.signatures_old", "unavailable", "Defender did not report when its signatures were updated.");
  }

  // The definitions of the antivirus actually in use. Defender's own are judged by defender.signatures_old.
  if (av.primary) {
    if (av.primary.upToDate === false) emit(ctx, "antivirus.definitions_old", subject, `Windows Security Center reports that the antivirus in use on ${device} has out-of-date definitions.`,
      { device, product: av.primary.name, productState: `0x${av.primary.state.toString(16).padStart(6, "0")}` }, `${av.primary.state}`);
    else if (av.primary.upToDate === true) clear("antivirus.definitions_old", "The antivirus in use reports current definitions.");
    else outcome(ctx, "antivirus.definitions_old", "unavailable", "The antivirus in use did not report whether its definitions are current.");
  } else if (d.state === "ok" && d.realTimeProtection === true && d.runningMode !== "passive" && d.runningMode !== "not_running") clear("antivirus.definitions_old", "Defender is the antivirus in use; its signatures are judged separately.");
  else outcome(ctx, "antivirus.definitions_old", av.others === null ? "unavailable" : "clear", av.others === null ? "Which antivirus is in use could not be read." : "No other antivirus is on.");

  const f = r.firewall!;
  if (f.state !== "ok") {
    outcome(ctx, "firewall.active_profile_off", "unavailable", "Windows Firewall could not be read.");
    outcome(ctx, "firewall.inactive_profile_off", "unavailable", "Windows Firewall could not be read.");
  } else {
    const activeOff = f.profiles.filter((p) => !p.enabled && p.active).map((p) => p.name);
    const idleOff = f.profiles.filter((p) => !p.enabled && !p.active).map((p) => p.name);
    if (activeOff.length) emit(ctx, "firewall.active_profile_off", subject, `Windows Firewall is off on ${device} for the ${activeOff.join(" and ")} profile, which is in use.`, { device, profilesOff: activeOff.join(", ") }, activeOff.join(","));
    else clear("firewall.active_profile_off", "Every profile in use is on.");
    if (idleOff.length) emit(ctx, "firewall.inactive_profile_off", subject, `Windows Firewall is off on ${device} for the ${idleOff.join(" and ")} profile, which is not in use.`, { device, profilesOff: idleOff.join(", ") }, idleOff.join(","));
    else clear("firewall.inactive_profile_off", "Every profile not in use is on.");
  }

  // Event counts. A row that was not read is never a zero, and a partial or capped count never clears anything.
  const counted = (ids: number[], id: RuleId, fire: (values: (number | null)[]) => void) => {
    const values = ids.map((x) => (readable(x) ? n(x) : null));
    if (values.some((v) => (v ?? 0) > 0)) { fire(values); return; }
    if (ids.every(complete)) { clear(id, "Nothing counted in 24 hours."); return; }
    const missing = ids.filter((x) => !complete(x));
    outcome(ctx, id, "unavailable", `Event ${missing.join(" and ")} could not be counted in full${missing.some((x) => row(x)?.state === "needs_admin") ? " without administrator rights" : ""}.`);
  };
  counted([104, 1102], "windows.log_cleared", ([sys, audit]) =>
    emit(ctx, "windows.log_cleared", subject, `An event log was cleared on ${device} in the last 24 hours.`, { device, systemLogCleared24h: sys ?? null, auditLogCleared24h: audit ?? null }, `${sys ?? ""}:${audit ?? ""}`));
  counted([2083, 4719], "windows.security_config_changed", ([fw, audit]) =>
    emit(ctx, "windows.security_config_changed", subject, `Windows security settings changed on ${device} in the last 24 hours.`, { device, firewallSettingChanged24h: fw ?? null, auditPolicyChanged24h: audit ?? null }, `${fw ?? ""}:${audit ?? ""}`));
  counted([7045], "windows.service_installed", ([installed]) =>
    emit(ctx, "windows.service_installed", subject, `${plural(installed!, "service")} ${installed === 1 ? "was" : "were"} installed on ${device} in the last 24 hours.`, { device, servicesInstalled24h: installed ?? null }, `${installed}`));

  const off = [...new Set(r.events.filter((e) => e.state === "disabled").map((e) => e.log))].map(String);
  if (r.sysmon?.state === "disabled") off.push("sysmon");
  if (off.length) emit(ctx, "windows.log_disabled", subject, `On ${device} the ${off.join(", ")} log${off.length === 1 ? " is" : "s are"} turned off, so Sys cannot see those events.`, { device, logs: off.join(", ") }, off.join(","));
  else clear("windows.log_disabled", "Every log Sys reads is turned on.");

  const m = r.sysmon;
  if (m === null || m.state === "not_installed") {
    const note = m === null ? "The collector is too old to check for Sysmon." : "Sysmon is not installed.";
    outcome(ctx, "sysmon.user_writable_program", "not_collected", note);
    outcome(ctx, "sysmon.unsigned_driver", "not_collected", note);
  } else if (m.state !== "ok") {
    outcome(ctx, "sysmon.user_writable_program", "unavailable", `Sysmon's log is ${m.state === "disabled" ? "turned off" : "not readable"}.`);
    outcome(ctx, "sysmon.unsigned_driver", "unavailable", `Sysmon's log is ${m.state === "disabled" ? "turned off" : "not readable"}.`);
  } else {
    if (ctx.inputs.baselines.programs === null) outcome(ctx, "sysmon.user_writable_program", "unavailable", "The owner has not approved a programs list yet.");
    else {
      const approved = ctx.inputs.baselines.programs;
      const unknown = m.images.filter((p) => !approved.has(p));
      // The path is the collector's text: evidence only, never the summary.
      for (const program of unknown) {
        emit(ctx, "sysmon.user_writable_program", `program:${w.collectorId}:${textId(program)}`, `A program that is not on the approved list ran from a user-writable folder on ${device}.`,
          { device, program, processStarts24h: m.processUserWritable, networkConnections24h: m.networkUserWritable }, "present");
      }
      if (!m.imagesTruncated && !m.capped) {
        observed(ctx, "sysmon.user_writable_program", `program:${w.collectorId}:`);
        if (!unknown.length) outcome(ctx, "sysmon.user_writable_program", "clear", m.images.length ? "Every program seen is on the approved list." : "No program ran from a user-writable folder.");
      } else if (!unknown.length) outcome(ctx, "sysmon.user_writable_program", "unavailable", "Sysmon recorded more programs than the collector could list.");
    }
    if (m.unsignedDrivers! > 0) emit(ctx, "sysmon.unsigned_driver", subject, `${plural(m.unsignedDrivers!, "unsigned driver")} loaded on ${device} in the last 24 hours.`, { device, unsignedDrivers24h: m.unsignedDrivers }, `${m.unsignedDrivers}`);
    else if (!m.capped) clear("sysmon.unsigned_driver", "No unsigned driver loaded.");
    else outcome(ctx, "sysmon.unsigned_driver", "unavailable", "Sysmon's log was too long to read in full.");
  }
}

// ---- Network inventory (tailnet, listening ports) -------------------------------------------------------------------

function inventory(ctx: Ctx) {
  const { sources, baselines, now } = ctx.inputs;
  const tailnetSeen = sources.some((s) => s.latest === null || s.latest.tailnet.state !== "not_configured");
  const portsSeen = sources.some((s) => s.latest === null || s.latest.listeningPorts.state !== "not_configured");
  if (!sources.length) outcome(ctx, "source.inventory_unavailable", "not_collected", "No collector sends the tailnet or port inventory yet.");
  let tailnetDone = false;
  for (const s of sources) {
    const r = s.latest;
    const late = r === null ? now - s.latestAt > 15 * 60_000 : now - r.observedAt > sourcesFresh(r);
    const parts: [string, string][] = [];
    if (r === null) parts.push(["inventory", "Mission Control refused the last report"]);
    else {
      if (late) parts.push(["inventory", "no recent report"]);
      else {
        if (r.tailnet.state === "unavailable" || r.tailnet.state === "invalid") parts.push(["tailnet", r.tailnet.state === "invalid" ? "Tailscale answered in an unexpected shape" : "Tailscale could not be read"]);
        if (r.listeningPorts.state === "unavailable" || r.listeningPorts.state === "invalid") parts.push(["listening ports", "the port tables could not be read"]);
      }
    }
    for (const [part, reason] of parts) emit(ctx, "source.inventory_unavailable", `inventory:${s.collectorId}:${part}`, `Sys cannot see the ${part} from ${s.device}: ${reason}.`, { device: s.device, part, reason, lastSuccessfulAt: iso(s.lastOkAt) }, "stopped");
    if (r === null || late) continue;
    observed(ctx, "source.inventory_unavailable", `inventory:${s.collectorId}:inventory`);
    if (r.tailnet.state === "ok" || r.tailnet.state === "not_configured") observed(ctx, "source.inventory_unavailable", `inventory:${s.collectorId}:tailnet`);
    if (r.listeningPorts.state === "ok" || r.listeningPorts.state === "not_configured") observed(ctx, "source.inventory_unavailable", `inventory:${s.collectorId}:listening ports`);

    if (r.tailnet.state === "ok" && !tailnetDone) {
      tailnetDone = true; // one view of the tailnet is enough; every collector sees the same devices
      if (baselines.tailnet === null) outcome(ctx, "tailnet.unfamiliar_device", "unavailable", "The owner has not approved a known-devices list yet.");
      else {
        // The device's name and label come from Tailscale: evidence only. The summary is Sys's own words.
        const unknown = r.tailnet.devices.filter((x) => !baselines.tailnet!.has(x.id));
        for (const d of unknown) {
          emit(ctx, "tailnet.unfamiliar_device", `device:${d.id}`, `A device that is not on the approved list is on the tailnet (${d.os}).`,
            { deviceId: d.id, name: d.name ?? d.dnsLabel, os: d.os, online: d.online, createdAt: iso(d.createdAt) }, "present");
        }
        if (!r.tailnet.truncated) {
          observed(ctx, "tailnet.unfamiliar_device", "device:");
          if (!unknown.length) outcome(ctx, "tailnet.unfamiliar_device", "clear", `Every one of ${plural(r.tailnet.devices.length, "device")} is on the approved list.`);
        } else if (!unknown.length) outcome(ctx, "tailnet.unfamiliar_device", "unavailable", "The tailnet list was too long to send in full.");
      }
    }
    if (r.listeningPorts.state === "ok") {
      if (baselines.ports === null) outcome(ctx, "ports.new_listening_port", "unavailable", "The owner has not approved a known-ports list yet.");
      else {
        // Loopback-only sockets cannot be reached from another machine, so they are not judged.
        const unknown = r.listeningPorts.ports.filter((x) => x.scope !== "loopback" && !baselines.ports!.has(`${s.collectorId}:${portKey(x)}`));
        for (const p of unknown) {
          emit(ctx, "ports.new_listening_port", `port:${s.collectorId}:${portKey(p)}`, `${s.device} is listening on ${p.protocol.toUpperCase()} port ${p.port} (${p.scope === "any" ? "every address" : `${p.scope} address`}), which is not on the approved list.`,
            { device: s.device, protocol: p.protocol, port: p.port, scope: p.scope }, "present");
        }
        if (!r.listeningPorts.truncated) {
          observed(ctx, "ports.new_listening_port", `port:${s.collectorId}:`);
          if (!unknown.length) outcome(ctx, "ports.new_listening_port", "clear", "Every reachable listening port is on the approved list.");
        } else if (!unknown.length) outcome(ctx, "ports.new_listening_port", "unavailable", "The port list was too long to send in full.");
      }
    }
  }
  if (sources.length) fallback(ctx, "source.inventory_unavailable", "clear", "The inventory is current.");
  if (!tailnetSeen) fallback(ctx, "tailnet.unfamiliar_device", "not_collected", "No collector reads the tailnet yet.");
  else fallback(ctx, "tailnet.unfamiliar_device", "unavailable", "No current tailnet reading.");
  if (!portsSeen) fallback(ctx, "ports.new_listening_port", "not_collected", "No collector reads listening ports yet.");
  else fallback(ctx, "ports.new_listening_port", "unavailable", "No current port reading.");
}

// ---- Uptime Kuma ----------------------------------------------------------------------------------------------------

function kuma(ctx: Ctx) {
  const k = ctx.inputs.kuma;
  if (!k) {
    outcome(ctx, "kuma.service_down", "not_collected", "Uptime Kuma has never reported.");
    outcome(ctx, "source.kuma_unavailable", "not_collected", "Uptime Kuma has never reported.");
    return;
  }
  const late = ctx.inputs.now - k.latest.observedAt > MONITORING_FRESH_MS;
  if (late || k.latest.state !== "ok") {
    const reason = late ? "no report from the Lenovo for over 3 minutes" : "Kuma could not be read";
    emit(ctx, "source.kuma_unavailable", "kuma", `Sys cannot see Uptime Kuma: ${reason}.`, { reason, lastSuccessfulAt: iso(k.lastOk?.observedAt ?? null) }, "stopped");
    outcome(ctx, "kuma.service_down", "unavailable", "Kuma's report is not current.");
    return;
  }
  outcome(ctx, "source.kuma_unavailable", "clear", "Kuma's report is current.");
  observed(ctx, "source.kuma_unavailable", "kuma");
  // Monitor names come from Kuma: evidence only.
  const down = k.latest.monitors.filter((x) => x.state === "offline");
  for (const m of down) {
    emit(ctx, "kuma.service_down", `monitor:${m.id ?? textId(m.name)}`, "Uptime Kuma reports a monitored service as down.", { monitor: m.name, lastOnlineAt: iso(m.lastOnlineAt) }, "present");
  }
  if (!k.latest.truncated) {
    observed(ctx, "kuma.service_down", "monitor:");
    if (!down.length) outcome(ctx, "kuma.service_down", "clear", "No monitor is down.");
  } else if (!down.length) outcome(ctx, "kuma.service_down", "unavailable", "Kuma's report was too long to send in full.");
}

// ---- Mission Control's own records ----------------------------------------------------------------------------------

function missionControl(ctx: Ctx) {
  const { now, failedLogins, gateRefusals, refusals, signals, budget } = ctx.inputs;
  const day = failedLogins.filter((t) => now - t <= thresholds.dayMs);
  const recent = day.filter((t) => now - t <= 15 * 60_000);
  if (recent.length >= thresholds.failedLogins15m || day.length >= thresholds.failedLogins24h) {
    const latest = Math.max(...day);
    emit(ctx, "auth.repeated_failed_logins", "mission-control", `${plural(day.length, "failed sign-in")} to Mission Control in 24 hours, ${recent.length} in the last 15 minutes.`,
      { failures15m: recent.length, failures24h: day.length, latestAt: iso(latest) }, `${latest}`);
  } else { outcome(ctx, "auth.repeated_failed_logins", "clear", `${plural(day.length, "failed sign-in")} in 24 hours, under the threshold.`); observed(ctx, "auth.repeated_failed_logins", "mission-control"); }

  const gates = gateRefusals.filter((t) => now - t <= thresholds.dayMs);
  if (gates.length) emit(ctx, "agents.gate_refused", "gates", `${plural(gates.length, "agent action")} refused in 24 hours because a gate was closed.`, { refusals24h: gates.length, latestAt: iso(Math.max(...gates)) }, `${Math.max(...gates)}`);
  else { outcome(ctx, "agents.gate_refused", "clear", "No gate refusals in 24 hours."); observed(ctx, "agents.gate_refused", "gates"); }

  const byTask = new Map<string, PermissionRefusal[]>();
  for (const x of refusals.filter((x) => now - x.at <= thresholds.dayMs)) byTask.set(x.taskId, [...(byTask.get(x.taskId) ?? []), x]);
  for (const [taskId, list] of [...byTask].sort(([a], [b]) => a.localeCompare(b))) {
    const latest = list.reduce((a, b) => (b.at > a.at ? b : a));
    emit(ctx, "agents.permission_refused", `task:${taskId}`, `An agent was refused ${plural(list.length, "time")} during task ${taskId}.`, { task: taskId, refusals: list.length, latestAction: latest.action, latestAt: iso(latest.at) }, `${latest.at}`);
  }
  if (!byTask.size) outcome(ctx, "agents.permission_refused", "clear", "No agent refusals in 24 hours.");
  observed(ctx, "agents.permission_refused", "task:");

  for (const [kind, id] of [["worker_credential_refused", "workers.credential_refused"], ["collector_credential_refused", "collectors.credential_refused"]] as const) {
    const list = signals.filter((x) => x.kind === kind && now - x.at <= thresholds.dayMs);
    const total = list.reduce((sum, x) => sum + x.count, 0);
    if (total > 0) emit(ctx, id, kind, `${plural(total, "request")} with a refused ${kind.startsWith("worker") ? "worker" : "collector"} credential in 24 hours.`, { refusals24h: total, latestAt: iso(Math.max(...list.map((x) => x.at))) }, `${Math.max(...list.map((x) => x.at))}`);
    else { outcome(ctx, id, "clear", "No refused credentials in 24 hours."); observed(ctx, id, kind); }
  }

  for (const hit of budget.filter((x) => now - x.at <= thresholds.dayMs)) {
    emit(ctx, "budget.limit_hit", `task:${hit.taskId}:${hit.kind}`, hit.kind === "blocked" ? `Task ${hit.taskId} was stopped at its budget limit.` : `Task ${hit.taskId} used more than it reserved.`,
      { task: hit.taskId, kind: hit.kind, detail: hit.detail, at: iso(hit.at) }, `${hit.at}`);
  }
  outcome(ctx, "budget.limit_hit", "clear", "No budget limits hit in 24 hours.");
  observed(ctx, "budget.limit_hit", "task:");
}

function backups(ctx: Ctx) {
  const b = ctx.inputs.backups;
  if (!b.enabled) {
    outcome(ctx, "backups.failed", "not_collected", "The backups module is turned off.");
    outcome(ctx, "backups.stale", "not_collected", "The backups module is turned off.");
    return;
  }
  const latest = b.latest;
  if (!latest) {
    outcome(ctx, "backups.failed", "clear", "There is no backup to check.");
    observed(ctx, "backups.failed", "backups");
    emit(ctx, "backups.stale", "backups", "There is no backup of Mission Control.", { latestAt: null, ageDays: null }, "none");
    return;
  }
  if (latest.verifyOk === false || latest.rehearsalOk === false) emit(ctx, "backups.failed", "backups", "The latest backup failed its check.", { latestAt: iso(latest.at), verifyOk: latest.verifyOk, rehearsalOk: latest.rehearsalOk }, `${latest.at}`);
  else { outcome(ctx, "backups.failed", "clear", latest.verifyOk === null ? "The latest backup has not been verified yet." : "The latest backup passed its check."); observed(ctx, "backups.failed", "backups"); }
  const age = Math.floor((ctx.inputs.now - latest.at) / thresholds.dayMs);
  if (age >= thresholds.backupStaleDays) emit(ctx, "backups.stale", "backups", `The latest backup is ${plural(age, "day")} old.`, { latestAt: iso(latest.at), ageDays: age }, `${latest.at}`);
  else { outcome(ctx, "backups.stale", "clear", `The latest backup is ${plural(age, "day")} old.`); observed(ctx, "backups.stale", "backups"); }
}

function collectors(ctx: Ctx) {
  const { now } = ctx.inputs;
  if (!ctx.inputs.collectors.length) { outcome(ctx, "collector.silent", "not_collected", "No collector is enrolled."); return; }
  for (const c of ctx.inputs.collectors) {
    const limit = Math.max(thresholds.collectorSilentMinMs, c.intervalSec * 1000 * thresholds.collectorMissedIntervals);
    const since = c.lastHeartbeatAt ?? c.createdAt;
    if (now - since > limit) {
      emit(ctx, "collector.silent", `collector:${c.id}`, c.lastHeartbeatAt === null ? `The ${c.name} collector was enrolled but has never reported.` : `The ${c.name} collector has not reported for ${Math.round((now - since) / 60_000)} minutes.`,
        { collector: c.name, platform: c.platform, lastHeartbeatAt: iso(c.lastHeartbeatAt) }, "stopped");
    } else observed(ctx, "collector.silent", `collector:${c.id}`);
  }
  outcome(ctx, "collector.silent", "clear", "Every enrolled collector is reporting.");
}

/** Run every rule once. Deterministic: findings are sorted by severity, then rule, then subject. */
export function evaluate(inputs: SysInputs): Evaluation {
  const ctx: Ctx = { inputs, findings: [], outcomes: new Map(), scopes: new Set(), overflow: new Map() };
  windows(ctx);
  inventory(ctx);
  kuma(ctx);
  missionControl(ctx);
  backups(ctx);
  collectors(ctx);
  outcome(ctx, "adguard.blocked_threat_spike", "not_collected", "AdGuard Home is not installed yet.");
  // Overflow is recorded by the store as one fixed incident (it also counts what the store's own limits drop).
  if (ctx.overflow.size) ctx.outcomes.set("sys.incident_overflow", { ruleId: "sys.incident_overflow", status: "fired", note: "" });
  else outcome(ctx, "sys.incident_overflow", "clear", "Every finding fitted within Sys's limits.");
  const order = RULES.map((x) => x.id as RuleId);
  const findings = ctx.findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || order.indexOf(a.ruleId) - order.indexOf(b.ruleId) || (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0));
  const outcomes = order.map((id) => ctx.outcomes.get(id) ?? { ruleId: id, status: "not_collected" as const, note: "Not evaluated." });
  return { at: inputs.now, ruleset: RULESET_VERSION, findings, outcomes, scopes: [...ctx.scopes].sort(), overflow: order.filter((id) => ctx.overflow.has(id)).map((id) => ({ ruleId: id, dropped: ctx.overflow.get(id)! })) };
}

export const fingerprint = (f: Pick<Finding, "ruleId" | "subject">) => `${f.ruleId}|${f.subject}`;
