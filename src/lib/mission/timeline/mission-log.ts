import type { ReadDb, TimelineEvent, TimelineQuery, TimelineResult } from "./types.ts";
import { readTimeline } from "./reader.ts";

/**
 * The Mission Log: a short account of a range, made only from the timeline's recorded events. Routine successes are
 * counted, not listed. "Nothing notable" is said only when every source was read for the whole range, the host has
 * trimmed nothing from it and no event was cut off by the limit; otherwise the log names what it could not see.
 */
export type LogItem = { at: number; kind: string; text: string; source: { table: string; id: string }; href: string | null; recordedAt: number | null };
export type MissionLog = {
  from: number;
  to: number;
  nothingNotable: boolean;
  headline: string;
  unreadable: { id: string; label: string; reason: string }[];
  withheld: { id: string; label: string }[];
  partial: { id: string; label: string; reason: string }[];
  truncated: boolean;
  completedTasks: { count: number; byAgent: Record<string, number> };
  approvals: { given: LogItem[]; refused: LogItem[] };
  failures: LogItem[];
  infrastructure: LogItem[];
  security: LogItem[];
  backups: { made: number; checksPassed: number; rehearsalsPassed: number; failed: LogItem[] };
  routine: { events: number; tasksStarted: number; ownerActions: number };
};

const HREF: Record<string, (id: string) => string | null> = {
  agent_tasks: () => "/agents", agent_approvals: () => "/approvals", agent_reviews: () => "/agents", worker_leases: () => "/agents",
  ws_executions: (id) => `/executions/${encodeURIComponent(id)}`, network_outages: () => "/network", hardware_events: () => "/devices",
  resilience_backups: () => "/storage", resilience_incidents: () => "/storage", resilience_incident_events: () => "/storage",
  sys_incidents: () => "/security", sys_incident_events: () => "/security", platform_events: () => "/notifications",
  commissioning_events: () => "/security", audit_log: () => "/activity", business_audit: () => "/businesses",
};
const item = (e: TimelineEvent): LogItem => ({ at: e.at, kind: e.kind, text: `${e.actor.id}: ${e.detail}`, source: e.source, href: HREF[e.source.table]?.(e.source.id) ?? null, recordedAt: e.recordedAt });

export function buildMissionLog(result: TimelineResult): MissionLog {
  const log: MissionLog = {
    from: result.from, to: result.to, nothingNotable: false, headline: "",
    unreadable: result.sources.filter((s) => s.state === "unreadable").map((s) => ({ id: s.id, label: s.label, reason: s.reason ?? "could not be read" })),
    withheld: result.sources.filter((s) => s.state === "withheld").map((s) => ({ id: s.id, label: s.label })),
    partial: result.sources.filter((s) => s.state === "partial").map((s) => ({ id: s.id, label: s.label, reason: s.reason ?? "trimmed by the host" })),
    truncated: result.truncated,
    completedTasks: { count: 0, byAgent: {} }, approvals: { given: [], refused: [] }, failures: [], infrastructure: [], security: [],
    backups: { made: 0, checksPassed: 0, rehearsalsPassed: 0, failed: [] }, routine: { events: 0, tasksStarted: 0, ownerActions: 0 },
  };
  for (const e of result.events) {
    switch (e.kind) {
      case "task.finished":
        if (e.outcome === "failed") log.failures.push(item(e));
        else if (e.outcome === "ok") { log.completedTasks.count += 1; log.completedTasks.byAgent[e.actor.id] = (log.completedTasks.byAgent[e.actor.id] ?? 0) + 1; }
        break;
      case "task.started": log.routine.tasksStarted += 1; break;
      case "approval.decided": (e.outcome === "failed" ? log.approvals.refused : log.approvals.given).push(item(e)); break;
      case "review.concluded": case "lease.ended": if (e.outcome === "failed") log.failures.push(item(e)); break;
      case "backup.created": log.backups.made += 1; break;
      case "backup.verified": case "backup.rehearsed":
        if (e.outcome === "failed") log.backups.failed.push(item(e));
        else if (e.outcome === "ok") log.backups[e.kind === "backup.verified" ? "checksPassed" : "rehearsalsPassed"] += 1;
        break;
      case "network.outage_started": case "network.outage_ended": case "hardware.event": case "incident.opened": case "incident.event":
        log.infrastructure.push(item(e)); break;
      case "platform.event": if (e.outcome === "failed") log.infrastructure.push(item(e)); break;
      case "security.incident_opened": case "security.incident_resolved": log.security.push(item(e)); break;
      case "audit.action": log.routine.ownerActions += 1; break;
      default: break;
    }
  }
  const notable = log.approvals.given.length + log.approvals.refused.length + log.failures.length + log.infrastructure.length + log.security.length + log.backups.failed.length;
  const blind = log.unreadable.length > 0 || log.withheld.length > 0 || log.partial.length > 0 || log.truncated;
  // Only the events that were collapsed into counts: every listed item came from exactly one event.
  log.routine.events = result.events.length - notable;
  log.nothingNotable = notable === 0 && !blind;
  if (log.nothingNotable) log.headline = "Nothing notable. Every source was read for this whole range.";
  else if (blind) {
    const why = [log.unreadable.length ? `${log.unreadable.length} source${log.unreadable.length === 1 ? "" : "s"} could not be read` : "", log.withheld.length ? `${log.withheld.length} withheld from this account` : "", log.partial.length ? `${log.partial.length} already trimmed by the host` : "", log.truncated ? "more events than the limit" : ""].filter(Boolean).join("; ");
    log.headline = notable === 0 ? `Nothing notable was found in what could be read, but this is not a clean bill: ${why}.` : `${notable} notable item${notable === 1 ? "" : "s"}. Not the whole picture: ${why}.`;
  } else log.headline = `${notable} notable item${notable === 1 ? "" : "s"}.`;
  return log;
}

export function readMissionLog(db: ReadDb, query: TimelineQuery): MissionLog {
  return buildMissionLog(readTimeline(db, { ...query, kinds: undefined, actors: undefined }));
}
