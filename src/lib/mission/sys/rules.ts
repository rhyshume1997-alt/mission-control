/**
 * Sys's detection rules, as versioned data. The logic that applies them is in engine.ts; it is deterministic and uses no
 * AI. Changing a rule's meaning means raising its `version` and RULESET_VERSION, so an incident always records which
 * version of which rule raised it.
 *
 * Three classifications, never mixed up:
 * - confirmed_threat: a security product itself says it found something (Defender's own detection records).
 * - unusual_activity: something measured that deserves a look, but is not proof of harm on its own.
 * - monitoring_unavailable: a source that was reporting has stopped, or cannot be read. Never silence.
 */

export const RULESET_VERSION = "2026-12-07.3";
export const SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const CLASSIFICATIONS = ["confirmed_threat", "unusual_activity", "monitoring_unavailable"] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];
export const severityRank = (s: Severity) => SEVERITIES.indexOf(s);
/**
 * The office's stable key on Sys (GET /api/v1/office/state, field `sys`): counts, the highest severity among open
 * incidents and two flags. No free text, so nothing from a collector or an event can reach the office through it.
 */
export type SysOfficeSignal = { openIncidents: number; highestSeverity: Severity | null; confirmedThreat: boolean; monitoringUnavailable: boolean };

/** Where a rule's data comes from. Matches the coverage matrix (coverage.ts, docs/SYS-COVERAGE.md). */
export type SourceId = "defender" | "security_center" | "third_party_av" | "firewall" | "windows_events" | "sysmon" | "tailnet" | "listening_ports" | "kuma" | "adguard" | "mc_audit" | "worker_logs" | "credential_signals" | "agent_budgets" | "backups" | "collectors";

export type Rule = {
  id: string;
  version: number;
  title: string;
  severity: Severity;
  classification: Classification;
  source: SourceId;
  /** The evidence fields a finding from this rule carries, in display order. */
  evidence: readonly string[];
  /** What the owner can do. Sys never does it on its own. */
  action: string;
};

const r = (rule: Rule) => rule;

export const RULES = [
  r({ id: "defender.detection", version: 1, title: "Defender detected malware or unwanted software", severity: "high", classification: "confirmed_threat", source: "defender",
    evidence: ["device", "detectionEvents24h", "recentDetections", "latestDetectionAt"],
    action: "On the desktop, open Windows Security, Protection history, and check what was found and what Defender did." }),
  r({ id: "defender.unresolved", version: 1, title: "A Defender detection was not dealt with", severity: "critical", classification: "confirmed_threat", source: "defender",
    evidence: ["device", "unresolved", "failedActions", "latestDetectionAt"],
    action: "Open Windows Security, Protection history, on the desktop and choose the recommended action. Do not open the file it names." }),
  // Version 2: a passive Defender is covered when another registered antivirus is on (Security Center productState).
  r({ id: "defender.protection_off", version: 2, title: "No antivirus is providing real-time protection", severity: "high", classification: "unusual_activity", source: "defender",
    evidence: ["device", "runningMode", "realTimeProtection", "otherAntivirus", "turnedOffEvents24h"],
    action: "Check Windows Security on the desktop. Turn real-time protection back on yourself (in Defender or your other antivirus) if you did not turn it off." }),
  r({ id: "antivirus.definitions_old", version: 1, title: "The antivirus in use reports out-of-date definitions", severity: "medium", classification: "unusual_activity", source: "security_center",
    evidence: ["device", "product", "productState"],
    action: "Open that antivirus on the desktop and run its update (for Norton, LiveUpdate). If it says it is already up to date, note it: Windows Security Center reported otherwise." }),
  r({ id: "defender.signatures_old", version: 1, title: "Defender signatures are out of date", severity: "medium", classification: "unusual_activity", source: "defender",
    evidence: ["device", "signaturesUpdatedAt", "signaturesOutOfDate"],
    action: "Run Windows Update or Check for updates in Windows Security on the desktop." }),
  r({ id: "firewall.active_profile_off", version: 1, title: "Windows Firewall is off for a profile in use", severity: "high", classification: "unusual_activity", source: "firewall",
    evidence: ["device", "profilesOff"],
    action: "Check Windows Security, Firewall and network protection, on the desktop. Turn it back on yourself if you did not turn it off." }),
  r({ id: "firewall.inactive_profile_off", version: 1, title: "Windows Firewall is off for a profile not in use", severity: "low", classification: "unusual_activity", source: "firewall",
    evidence: ["device", "profilesOff"],
    action: "Nothing is exposed while the profile is not in use. Turn it back on in Windows Security when convenient." }),
  r({ id: "windows.log_cleared", version: 1, title: "A Windows event log was cleared", severity: "high", classification: "unusual_activity", source: "windows_events",
    evidence: ["device", "systemLogCleared24h", "auditLogCleared24h"],
    action: "If you did not clear a log yourself, treat the desktop as suspect: note the time and ask Sys to relay an investigation." }),
  r({ id: "windows.security_config_changed", version: 1, title: "Windows security settings changed", severity: "medium", classification: "unusual_activity", source: "windows_events",
    evidence: ["device", "firewallSettingChanged24h", "auditPolicyChanged24h"],
    action: "Confirm the change was yours (an update or an app you installed can also do this)." }),
  r({ id: "windows.service_installed", version: 1, title: "A Windows service was installed", severity: "low", classification: "unusual_activity", source: "windows_events",
    evidence: ["device", "servicesInstalled24h"],
    action: "Usually an update or a new app. Check Event Viewer, System log, event 7045, if you installed nothing." }),
  r({ id: "windows.log_disabled", version: 1, title: "A Windows log Sys reads is turned off", severity: "medium", classification: "monitoring_unavailable", source: "windows_events",
    evidence: ["device", "logs"],
    action: "Turn the log back on in Event Viewer. Until then Sys cannot see those events." }),
  r({ id: "sysmon.user_writable_program", version: 2, title: "A program ran from a user-writable folder", severity: "medium", classification: "unusual_activity", source: "sysmon",
    evidence: ["device", "program", "processStarts24h", "networkConnections24h"],
    action: "If you recognise the program, approve it in Sys's known programs. If not, do not run it again and ask Sys to relay an investigation." }),
  r({ id: "sysmon.unsigned_driver", version: 1, title: "An unsigned driver was loaded", severity: "high", classification: "unusual_activity", source: "sysmon",
    evidence: ["device", "unsignedDrivers24h"],
    action: "Check Sysmon's log (event 6) on the desktop for the driver's name and where it came from." }),
  r({ id: "ports.new_listening_port", version: 1, title: "A port is listening that is not on the approved list", severity: "medium", classification: "unusual_activity", source: "listening_ports",
    evidence: ["device", "protocol", "port", "scope"],
    action: "Check which service opened it on that machine. Approve it in Sys's known ports if it is expected." }),
  r({ id: "tailnet.unfamiliar_device", version: 2, title: "A device on the tailnet is not on the approved list", severity: "high", classification: "unusual_activity", source: "tailnet",
    evidence: ["deviceId", "name", "os", "online", "createdAt"],
    action: "Check the Tailscale admin console. Approve the device in Sys if it is yours; remove it there if it is not." }),
  r({ id: "kuma.service_down", version: 2, title: "A monitored service is down", severity: "medium", classification: "unusual_activity", source: "kuma",
    evidence: ["monitor", "lastOnlineAt"],
    action: "Open Uptime Kuma for the detail, then check the service on the Lenovo." }),
  r({ id: "adguard.blocked_threat_spike", version: 1, title: "AdGuard blocked an unusual number of threat domains", severity: "medium", classification: "unusual_activity", source: "adguard",
    evidence: ["blocked24h", "baseline"],
    action: "Check AdGuard's query log for the device making the requests." }),
  r({ id: "auth.repeated_failed_logins", version: 1, title: "Repeated failed sign-ins to Mission Control", severity: "high", classification: "unusual_activity", source: "mc_audit",
    evidence: ["failures15m", "failures24h", "latestAt"],
    action: "If these were not you, change the operator password from Settings and check which devices can reach the tailnet." }),
  r({ id: "agents.permission_refused", version: 1, title: "An agent tried something it is not allowed to do", severity: "medium", classification: "unusual_activity", source: "worker_logs",
    evidence: ["task", "refusals", "latestAction", "latestAt"],
    action: "The refusal is the protection working. Read the task's log and decide whether the agent or its instructions need changing." }),
  r({ id: "agents.gate_refused", version: 1, title: "An agent action was refused because its gate is closed", severity: "low", classification: "unusual_activity", source: "mc_audit",
    evidence: ["refusals24h", "latestAt"],
    action: "Expected while a gate is closed. Open the gate only if you meant the action to run." }),
  r({ id: "workers.credential_refused", version: 1, title: "A worker credential was refused", severity: "medium", classification: "unusual_activity", source: "credential_signals",
    evidence: ["refusals24h", "latestAt"],
    action: "A revoked or wrong worker credential is still being used. Check the desktop worker's configuration; re-enrol it if needed." }),
  r({ id: "collectors.credential_refused", version: 1, title: "A collector credential was refused", severity: "medium", classification: "unusual_activity", source: "credential_signals",
    evidence: ["refusals24h", "latestAt"],
    action: "A revoked or wrong collector token is still being used. Re-enrol the collector, or uninstall it if the device is retired." }),
  r({ id: "budget.limit_hit", version: 1, title: "An agent task hit its budget limit", severity: "low", classification: "unusual_activity", source: "agent_budgets",
    evidence: ["task", "kind", "detail", "at"],
    action: "Approve more budget for the task, or leave it blocked." }),
  r({ id: "backups.failed", version: 1, title: "The latest backup failed its check", severity: "high", classification: "unusual_activity", source: "backups",
    evidence: ["latestAt", "verifyOk", "rehearsalOk"],
    action: "Open Recovery, make a fresh backup and verify it." }),
  r({ id: "backups.stale", version: 1, title: "No recent backup", severity: "medium", classification: "monitoring_unavailable", source: "backups",
    evidence: ["latestAt", "ageDays"],
    action: "Open Recovery and make a backup." }),
  r({ id: "collector.silent", version: 1, title: "A collector has gone silent", severity: "high", classification: "monitoring_unavailable", source: "collectors",
    evidence: ["collector", "platform", "lastHeartbeatAt"],
    action: "Check the machine is on and the collector is running (Task Scheduler on Windows, systemctl on the Lenovo)." }),
  r({ id: "source.windows_security_unavailable", version: 1, title: "The desktop security reading has stopped", severity: "medium", classification: "monitoring_unavailable", source: "defender",
    evidence: ["device", "reason", "lastSuccessfulAt"],
    action: "Check the Windows collector is running and still has its windowsSecurity section." }),
  r({ id: "source.kuma_unavailable", version: 1, title: "Uptime Kuma monitoring has stopped", severity: "medium", classification: "monitoring_unavailable", source: "kuma",
    evidence: ["reason", "lastSuccessfulAt"],
    action: "Check Uptime Kuma and the Lenovo's collector." }),
  r({ id: "source.inventory_unavailable", version: 1, title: "The tailnet or port inventory has stopped", severity: "medium", classification: "monitoring_unavailable", source: "tailnet",
    evidence: ["device", "part", "reason", "lastSuccessfulAt"],
    action: "Check the collector is running and still has its sysSources section, and that Tailscale is up." }),
  r({ id: "sys.incident_overflow", version: 1, title: "Sys could not record every finding", severity: "high", classification: "monitoring_unavailable", source: "collectors",
    evidence: ["rules", "dropped", "liveIncidents"],
    action: "A source reported far more findings than expected, which can mean a misbehaving or compromised collector. Check the collectors named, review the open incidents and resolve the ones dealt with." }),
] as const satisfies readonly Rule[];

export type RuleId = (typeof RULES)[number]["id"];
export const ruleById = (id: string): Rule | undefined => (RULES as readonly Rule[]).find((x) => x.id === id);
