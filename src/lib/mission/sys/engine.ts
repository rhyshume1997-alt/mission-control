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
 */
import { RULES, RULESET_VERSION, ruleById, severityRank, type Classification, type RuleId, type Severity } from "./rules.ts";
import { freshFor, type SecurityReading } from "./windows-security.ts";
import { MONITORING_FRESH_MS, type Observation } from "./monitoring.ts";
import { portKey, type SourcesReading } from "./sources.ts";

export type CollectorInfo = { id: string; name: string; platform: "windows" | "ubuntu"; intervalSec: number; createdAt: number; lastHeartbeatAt: number | null };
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
  windows: WindowsInput | null;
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
export type Evaluation = { at: number; ruleset: string; findings: Finding[]; outcomes: RuleOutcome[] };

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

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"));
const sourcesFresh = (r: SourcesReading) => Math.max(3 * 60_000, r.intervalSec * 2_000 + 60_000);

type Ctx = { inputs: SysInputs; findings: Finding[]; outcomes: Map<RuleId, RuleOutcome> };

function emit(ctx: Ctx, id: RuleId, subject: string, summary: string, evidence: Evidence, observationKey: string) {
  const rule = ruleById(id)!;
  for (const field of Object.keys(evidence)) if (!rule.evidence.includes(field)) throw new Error(`rule ${id} has no evidence field ${field}`);
  ctx.findings.push({ ruleId: id, ruleVersion: rule.version, severity: rule.severity, classification: rule.classification, title: rule.title, subject, summary, evidence, observationKey, action: rule.action });
  ctx.outcomes.set(id, { ruleId: id, status: "fired", note: "" });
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

const WINDOWS_RULES: RuleId[] = ["defender.detection", "defender.unresolved", "defender.protection_off", "defender.signatures_old", "firewall.active_profile_off", "firewall.inactive_profile_off", "windows.log_cleared", "windows.security_config_changed", "windows.service_installed", "windows.log_disabled", "sysmon.user_writable_program", "sysmon.unsigned_driver"];

function windows(ctx: Ctx) {
  const w = ctx.inputs.windows;
  if (!w) {
    for (const id of WINDOWS_RULES) outcome(ctx, id, "not_collected", "The desktop's Windows security reading has never reported.");
    outcome(ctx, "source.windows_security_unavailable", "not_collected", "The desktop's Windows security reading has never reported.");
    return;
  }
  const now = ctx.inputs.now;
  const r = w.latest;
  const late = now - r.observedAt > freshFor(r.intervalSec);
  if (late || r.state !== "ok") {
    const reason = late ? "no recent reading from the desktop" : r.reason ?? "the reading could not be read";
    emit(ctx, "source.windows_security_unavailable", `desktop:${w.collectorId}`, `Sys cannot see the desktop's security status: ${reason}.`,
      { device: w.device, reason, lastSuccessfulAt: iso(w.lastOk?.observedAt ?? null) }, "stopped");
    for (const id of WINDOWS_RULES) outcome(ctx, id, "unavailable", "The desktop's security reading is not current.");
    return;
  }
  outcome(ctx, "source.windows_security_unavailable", "clear", "The desktop's security reading is current.");
  const subject = `desktop:${w.collectorId}`;
  const device = w.device;
  const row = (id: number) => r.events.find((e) => e.id === id) ?? null;
  const n = (id: number) => row(id)?.count ?? null;
  const readable = (id: number) => { const e = row(id); return e !== null && (e.state === "counted" || e.state === "partial"); };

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
  } else outcome(ctx, "defender.detection", "clear", "No detection in what was read.");

  if (!threatsOk) outcome(ctx, "defender.unresolved", t === null ? "not_collected" : "unavailable", t === null ? "The collector is too old to send Defender's detection history." : "Defender's detection history could not be read.");
  else if (t.unresolved! > 0 || t.failed! > 0) {
    emit(ctx, "defender.unresolved", subject, `Defender has ${plural(Math.max(t.unresolved!, t.failed!), "detection")} on ${device} that ${Math.max(t.unresolved!, t.failed!) === 1 ? "was" : "were"} not dealt with.`,
      { device, unresolved: t.unresolved, failedActions: t.failed, latestDetectionAt: iso(t.latestAt) }, `${t.unresolved}:${t.failed}:${t.latestAt ?? ""}`);
  } else outcome(ctx, "defender.unresolved", "clear", "Every recorded detection was dealt with.");

  if (d.state !== "ok") {
    outcome(ctx, "defender.protection_off", "unavailable", "Defender's status could not be read.");
    outcome(ctx, "defender.signatures_old", "unavailable", "Defender's status could not be read.");
  } else {
    const others = r.products?.state === "ok" ? r.products.antivirus.filter((x) => !/^(Windows|Microsoft) Defender/i.test(x)) : null;
    const turnedOff = n(5001);
    const passiveCovered = d.runningMode === "passive" && others !== null && others.length > 0;
    const off = !passiveCovered && (d.realTimeProtection !== true || d.runningMode === "not_running");
    if (off || (turnedOff ?? 0) > 0) {
      emit(ctx, "defender.protection_off", subject,
        off ? `Defender's real-time protection is off on ${device}${others === null ? ", and whether another antivirus is registered could not be read" : others.length ? "" : ", and no other antivirus is registered"}.`
          : `Defender's real-time protection was turned off ${plural(turnedOff!, "time")} on ${device} in the last 24 hours.`,
        { device, runningMode: d.runningMode, realTimeProtection: d.realTimeProtection, otherAntivirus: others === null ? null : others.join(", ") || "none", turnedOffEvents24h: turnedOff },
        `${d.runningMode}:${d.realTimeProtection}:${turnedOff ?? ""}`);
    } else outcome(ctx, "defender.protection_off", "clear", passiveCovered ? `Defender is passive because ${others!.join(", ")} is registered; Sys cannot read that product's status.` : "Real-time protection is on.");
    if (d.runningMode === "passive") outcome(ctx, "defender.signatures_old", "clear", "Defender is passive, so its signatures are not relied on.");
    else if (d.signaturesOutOfDate === true || (d.signaturesUpdatedAt !== null && r.observedAt - d.signaturesUpdatedAt > thresholds.signaturesOldMs)) {
      emit(ctx, "defender.signatures_old", subject, `Defender's signatures on ${device} are out of date.`,
        { device, signaturesUpdatedAt: iso(d.signaturesUpdatedAt), signaturesOutOfDate: d.signaturesOutOfDate }, `${d.signaturesUpdatedAt ?? ""}`);
    } else outcome(ctx, "defender.signatures_old", "clear", "Signatures are recent.");
  }

  const f = r.firewall!;
  if (f.state !== "ok") {
    outcome(ctx, "firewall.active_profile_off", "unavailable", "Windows Firewall could not be read.");
    outcome(ctx, "firewall.inactive_profile_off", "unavailable", "Windows Firewall could not be read.");
  } else {
    const activeOff = f.profiles.filter((p) => !p.enabled && p.active).map((p) => p.name);
    const idleOff = f.profiles.filter((p) => !p.enabled && !p.active).map((p) => p.name);
    if (activeOff.length) emit(ctx, "firewall.active_profile_off", subject, `Windows Firewall is off on ${device} for the ${activeOff.join(" and ")} profile, which is in use.`, { device, profilesOff: activeOff.join(", ") }, activeOff.join(","));
    else outcome(ctx, "firewall.active_profile_off", "clear", "Every profile in use is on.");
    if (idleOff.length) emit(ctx, "firewall.inactive_profile_off", subject, `Windows Firewall is off on ${device} for the ${idleOff.join(" and ")} profile, which is not in use.`, { device, profilesOff: idleOff.join(", ") }, idleOff.join(","));
    else outcome(ctx, "firewall.inactive_profile_off", "clear", "Every profile not in use is on.");
  }

  // Event counts. A row that was not read is never a zero.
  const counted = (ids: number[], id: RuleId, fire: (values: (number | null)[]) => void) => {
    if (!ids.some(readable)) { outcome(ctx, id, "unavailable", `Event ${ids.join(" and ")} could not be read${ids.some((x) => row(x)?.state === "needs_admin") ? " without administrator rights" : ""}.`); return; }
    const values = ids.map((x) => (readable(x) ? n(x) : null));
    if (values.some((v) => (v ?? 0) > 0)) fire(values);
    else outcome(ctx, id, "clear", ids.some((x) => !readable(x)) ? `Nothing counted; event ${ids.filter((x) => !readable(x)).join(" and ")} could not be read.` : "Nothing counted in 24 hours.");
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
  else outcome(ctx, "windows.log_disabled", "clear", "Every log Sys reads is turned on.");

  const m = r.sysmon;
  if (m === null || m.state === "not_installed") {
    const note = m === null ? "The collector is too old to check for Sysmon." : "Sysmon is not installed.";
    outcome(ctx, "sysmon.user_writable_program", "not_collected", note);
    outcome(ctx, "sysmon.unsigned_driver", "not_collected", note);
  } else if (m.state !== "ok") {
    outcome(ctx, "sysmon.user_writable_program", "unavailable", `Sysmon's log is ${m.state === "disabled" ? "turned off" : "not readable"}.`);
    outcome(ctx, "sysmon.unsigned_driver", "unavailable", `Sysmon's log is ${m.state === "disabled" ? "turned off" : "not readable"}.`);
  } else {
    const approved = ctx.inputs.baselines.programs ?? new Set<string>();
    const unknown = m.images.filter((p) => !approved.has(p));
    for (const program of unknown) {
      emit(ctx, "sysmon.user_writable_program", `program:${program.toLowerCase()}`, `A program in a user-writable folder ran on ${device}: ${program}.`,
        { device, program, processStarts24h: m.processUserWritable, networkConnections24h: m.networkUserWritable }, "present");
    }
    if (!unknown.length) outcome(ctx, "sysmon.user_writable_program", "clear", m.images.length ? "Every program seen is on the approved list." : "No program ran from a user-writable folder.");
    if (m.unsignedDrivers! > 0) emit(ctx, "sysmon.unsigned_driver", subject, `${plural(m.unsignedDrivers!, "unsigned driver")} loaded on ${device} in the last 24 hours.`, { device, unsignedDrivers24h: m.unsignedDrivers }, `${m.unsignedDrivers}`);
    else outcome(ctx, "sysmon.unsigned_driver", "clear", "No unsigned driver loaded.");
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

    if (r.tailnet.state === "ok" && !tailnetDone) {
      tailnetDone = true; // one view of the tailnet is enough; every collector sees the same devices
      if (baselines.tailnet === null) outcome(ctx, "tailnet.unfamiliar_device", "unavailable", "The owner has not approved a known-devices list yet.");
      else {
        for (const d of r.tailnet.devices.filter((x) => !baselines.tailnet!.has(x.id))) {
          emit(ctx, "tailnet.unfamiliar_device", `device:${d.id}`, `A device Sys does not know is on the tailnet: ${d.name ?? d.dnsLabel ?? d.id}${d.os ? ` (${d.os})` : ""}.`,
            { deviceId: d.id, name: d.name ?? d.dnsLabel, os: d.os, online: d.online, createdAt: iso(d.createdAt) }, "present");
        }
        outcome(ctx, "tailnet.unfamiliar_device", "clear", `Every one of ${plural(r.tailnet.devices.length, "device")} is on the approved list.`);
      }
    }
    if (r.listeningPorts.state === "ok") {
      if (baselines.ports === null) outcome(ctx, "ports.new_listening_port", "unavailable", "The owner has not approved a known-ports list yet.");
      else {
        // Loopback-only sockets cannot be reached from another machine, so they are not judged.
        for (const p of r.listeningPorts.ports.filter((x) => x.scope !== "loopback" && !baselines.ports!.has(`${s.collectorId}:${portKey(x)}`))) {
          emit(ctx, "ports.new_listening_port", `port:${s.collectorId}:${portKey(p)}`, `${s.device} is listening on ${p.protocol.toUpperCase()} port ${p.port} (${p.scope === "any" ? "every address" : `${p.scope} address`}), which is not on the approved list.`,
            { device: s.device, protocol: p.protocol, port: p.port, scope: p.scope }, "present");
        }
        outcome(ctx, "ports.new_listening_port", "clear", "Every reachable listening port is on the approved list.");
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
    const reason = late ? "no report from the Lenovo for over 3 minutes" : k.latest.reason ?? "Kuma could not be read";
    emit(ctx, "source.kuma_unavailable", "kuma", `Sys cannot see Uptime Kuma: ${reason}.`, { reason, lastSuccessfulAt: iso(k.lastOk?.observedAt ?? null) }, "stopped");
    outcome(ctx, "kuma.service_down", "unavailable", "Kuma's report is not current.");
    return;
  }
  outcome(ctx, "source.kuma_unavailable", "clear", "Kuma's report is current.");
  for (const m of k.latest.monitors.filter((x) => x.state === "offline")) {
    emit(ctx, "kuma.service_down", `monitor:${m.id ?? m.name.toLowerCase()}`, `Uptime Kuma reports ${m.name} as down.`, { monitor: m.name, lastOnlineAt: iso(m.lastOnlineAt) }, "present");
  }
  outcome(ctx, "kuma.service_down", "clear", `No monitor is down${k.latest.truncated ? " among those in the report" : ""}.`);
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
  } else outcome(ctx, "auth.repeated_failed_logins", "clear", `${plural(day.length, "failed sign-in")} in 24 hours, under the threshold.`);

  const gates = gateRefusals.filter((t) => now - t <= thresholds.dayMs);
  if (gates.length) emit(ctx, "agents.gate_refused", "gates", `${plural(gates.length, "agent action")} refused in 24 hours because a gate was closed.`, { refusals24h: gates.length, latestAt: iso(Math.max(...gates)) }, `${Math.max(...gates)}`);
  else outcome(ctx, "agents.gate_refused", "clear", "No gate refusals in 24 hours.");

  const byTask = new Map<string, PermissionRefusal[]>();
  for (const x of refusals.filter((x) => now - x.at <= thresholds.dayMs)) byTask.set(x.taskId, [...(byTask.get(x.taskId) ?? []), x]);
  for (const [taskId, list] of [...byTask].sort(([a], [b]) => a.localeCompare(b))) {
    const latest = list.reduce((a, b) => (b.at > a.at ? b : a));
    emit(ctx, "agents.permission_refused", `task:${taskId}`, `An agent was refused ${plural(list.length, "time")} during task ${taskId}.`, { task: taskId, refusals: list.length, latestAction: latest.action, latestAt: iso(latest.at) }, `${latest.at}`);
  }
  if (!byTask.size) outcome(ctx, "agents.permission_refused", "clear", "No agent refusals in 24 hours.");

  for (const [kind, id] of [["worker_credential_refused", "workers.credential_refused"], ["collector_credential_refused", "collectors.credential_refused"]] as const) {
    const list = signals.filter((x) => x.kind === kind && now - x.at <= thresholds.dayMs);
    const total = list.reduce((sum, x) => sum + x.count, 0);
    if (total > 0) emit(ctx, id, kind, `${plural(total, "request")} with a refused ${kind.startsWith("worker") ? "worker" : "collector"} credential in 24 hours.`, { refusals24h: total, latestAt: iso(Math.max(...list.map((x) => x.at))) }, `${Math.max(...list.map((x) => x.at))}`);
    else outcome(ctx, id, "clear", "No refused credentials in 24 hours.");
  }

  for (const hit of budget.filter((x) => now - x.at <= thresholds.dayMs)) {
    emit(ctx, "budget.limit_hit", `task:${hit.taskId}:${hit.kind}`, hit.kind === "blocked" ? `Task ${hit.taskId} was stopped at its budget limit.` : `Task ${hit.taskId} used more than it reserved.`,
      { task: hit.taskId, kind: hit.kind, detail: hit.detail, at: iso(hit.at) }, `${hit.at}`);
  }
  outcome(ctx, "budget.limit_hit", "clear", "No budget limits hit in 24 hours.");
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
    emit(ctx, "backups.stale", "backups", "There is no backup of Mission Control.", { latestAt: null, ageDays: null }, "none");
    return;
  }
  if (latest.verifyOk === false || latest.rehearsalOk === false) emit(ctx, "backups.failed", "backups", "The latest backup failed its check.", { latestAt: iso(latest.at), verifyOk: latest.verifyOk, rehearsalOk: latest.rehearsalOk }, `${latest.at}`);
  else outcome(ctx, "backups.failed", "clear", latest.verifyOk === null ? "The latest backup has not been verified yet." : "The latest backup passed its check.");
  const age = Math.floor((ctx.inputs.now - latest.at) / thresholds.dayMs);
  if (age >= thresholds.backupStaleDays) emit(ctx, "backups.stale", "backups", `The latest backup is ${plural(age, "day")} old.`, { latestAt: iso(latest.at), ageDays: age }, `${latest.at}`);
  else outcome(ctx, "backups.stale", "clear", `The latest backup is ${plural(age, "day")} old.`);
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
    }
  }
  outcome(ctx, "collector.silent", "clear", "Every enrolled collector is reporting.");
}

/** Run every rule once. Deterministic: findings are sorted by severity, then rule, then subject. */
export function evaluate(inputs: SysInputs): Evaluation {
  const ctx: Ctx = { inputs, findings: [], outcomes: new Map() };
  windows(ctx);
  inventory(ctx);
  kuma(ctx);
  missionControl(ctx);
  backups(ctx);
  collectors(ctx);
  outcome(ctx, "adguard.blocked_threat_spike", "not_collected", "AdGuard Home is not installed yet.");
  const order = RULES.map((x) => x.id as RuleId);
  const findings = ctx.findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || order.indexOf(a.ruleId) - order.indexOf(b.ruleId) || (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0));
  const outcomes = order.map((id) => ctx.outcomes.get(id) ?? { ruleId: id, status: "not_collected" as const, note: "Not evaluated." });
  return { at: inputs.now, ruleset: RULESET_VERSION, findings, outcomes };
}

export const fingerprint = (f: Pick<Finding, "ruleId" | "subject">) => `${f.ruleId}|${f.subject}`;
