/**
 * What Sys does on its own when it records a genuine incident (the owner's standing authority, 7 December 2026):
 *
 * - notify the owner (the notifications inbox) and Ozo (a notice of closed fields only: incident id, rule id, severity,
 *   classification; never collector text);
 * - queue one local, read-only investigation for Qwen Ops, limited to the operations named here.
 *
 * Nothing here acts on a system. Remediation, anything leaving the machine (cloud models, web searches carrying
 * evidence) and privileged operations still need the owner's explicit approval, through the relay.
 *
 * Pure: no database, no clock. The store applies the hourly caps.
 */
import { severityRank, type Classification, type RuleId, type Severity } from "./rules.ts";

export type SysAutomation = {
  /** Notify the owner of a genuine incident at medium or above, or any confirmed threat. */
  notifyOwner: boolean;
  /** Leave Ozo a closed-field notice for the same incidents. */
  notifyOzo: boolean;
  /** Also notify for low and info incidents. Off by default. */
  notifyLow: boolean;
  /** Also notify for "could not check" (monitoring unavailable) incidents. Off by default. */
  notifyUnavailable: boolean;
  /** Queue a local, read-only Qwen investigation for an incident that has one. On by default. */
  investigate: boolean;
  /** Hourly caps, per kind (owner, Ozo) and for investigations. */
  notificationsPerHour: number;
  investigationsPerHour: number;
};

export const DEFAULT_AUTOMATION: SysAutomation = {
  notifyOwner: true, notifyOzo: true, notifyLow: false, notifyUnavailable: false, investigate: true,
  notificationsPerHour: 20, investigationsPerHour: 4,
};
export const AUTOMATION_LIMITS = { notificationsPerHour: [1, 100], investigationsPerHour: [0, 20] } as const;

/** Whether an incident is worth an automatic notification under these settings. */
export function worthNotifying(i: { severity: Severity; classification: Classification }, s: SysAutomation): boolean {
  if (i.classification === "confirmed_threat") return true;
  if (i.classification === "monitoring_unavailable" && !s.notifyUnavailable) return false;
  return severityRank(i.severity) >= severityRank("medium") || s.notifyLow;
}

/**
 * The closed list of local, read-only operations Sys may ask Qwen Ops to run, by id. Qwen Ops implements each one in
 * its own allowlist (typed parameters, a timeout and an evidence check); an id it does not know is refused there.
 */
export const INVESTIGATION_OPS = [
  "windows.defender_status", "windows.security_center", "windows.firewall_profiles", "windows.event_counts", "windows.services", "windows.update_status",
  "windows.disk", "windows.memory", "tailscale.status",
] as const;
export type InvestigationOp = (typeof INVESTIGATION_OPS)[number];

/**
 * Which operations each rule's investigation runs. Rules about the Lenovo or Mission Control's own records have none:
 * Qwen Ops runs on the desktop and reads only the desktop.
 */
export const PLAYBOOK: Partial<Record<RuleId, readonly InvestigationOp[]>> = {
  "defender.detection": ["windows.defender_status", "windows.event_counts"],
  "defender.unresolved": ["windows.defender_status", "windows.event_counts"],
  "defender.protection_off": ["windows.defender_status", "windows.security_center", "windows.services"],
  "antivirus.definitions_old": ["windows.security_center"],
  "defender.signatures_old": ["windows.defender_status", "windows.update_status"],
  "firewall.active_profile_off": ["windows.firewall_profiles", "windows.event_counts"],
  "firewall.inactive_profile_off": ["windows.firewall_profiles"],
  "windows.log_cleared": ["windows.event_counts"],
  "windows.security_config_changed": ["windows.firewall_profiles", "windows.event_counts"],
  "windows.service_installed": ["windows.services", "windows.event_counts"],
  "windows.log_disabled": ["windows.event_counts"],
  "sysmon.unsigned_driver": ["windows.event_counts", "windows.services"],
  "sysmon.user_writable_program": ["windows.event_counts"],
  "tailnet.unfamiliar_device": ["tailscale.status"],
};
