import { defaultHardwareLimits } from "../host/hardware.ts";
import { limits as networkLimits } from "../host/network-store.ts";
import { sysLimits } from "../host/sys-store.ts";
import type { Actor, Category, Outcome, ReadDb, SourceId, Span, Subject, TimelineEvent } from "./types.ts";

/**
 * The existing records the timeline reads. One probe per timestamp column, so each probe is a single indexed range scan
 * and a record with a start and an end gives two events. Nothing is inferred between them: no intermediate event is ever made.
 * Prompts, task inputs and outputs, the owner's words, forwarded replies, business rows and payloads are never selected.
 * Ozo's approvals and questions (ws_ozo_proposals, ws_ozo_clarifications) are not read at all: they hold the owner's words
 * and are purged after 30 days, and the timeline must not bring them back.
 */
export type SourceDef = {
  id: SourceId;
  label: string;
  /** Who may see it. Business, project and owner-action records are operator only, as on their existing routes. */
  audience: "operator" | "viewer";
  /** What the host already keeps. Added here for the page and docs/TIMELINE.md; the timeline stores nothing new. */
  retention: string;
  /** When the host has already trimmed this source, the oldest instant still kept; null when nothing has been trimmed. */
  keptSince?: (db: ReadDb, now: number, ctx: RetentionContext) => number | null;
  /** Range-specific coverage: a reason when the host has already removed records that could fall inside this range, else null. */
  coverage?: (db: ReadDb, from: number, to: number) => string | null;
};

/** The host settings that change what is kept. Defaults are the host defaults. */
export type RetentionContext = { hardwareRetentionMs?: number; hardwareEventRows?: number };

export type Probe = { source: SourceId; kind: string; table: string; sql: string; map: (row: any) => TimelineEvent };

const DAY = 86_400_000;
const text = (v: unknown, max = 160): string => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const who = (s: unknown, fallback = "system"): Actor => {
  const id = text(s, 120) || fallback;
  return id.includes("@") ? { type: "owner", id } : { type: "service", id };
};
const point: Span = { role: "point", other: "none", otherAt: null };
const start = (end: unknown): Span => (typeof end === "number" ? { role: "start", other: "recorded", otherAt: end } : { role: "start", other: "unknown", otherAt: null });
const end = (begin: unknown, noStartExpected = false): Span =>
  typeof begin === "number" ? { role: "end", other: "recorded", otherAt: begin } : { role: "end", other: noStartExpected ? "none" : "unknown", otherAt: null };

type Fields = { sourceId: SourceId; table: string; id: string; stamp: string; at: number; recordedAt?: number | null; kind: string; category: Category; outcome?: Outcome; actor: Actor; subject: Subject; detail: string; span: Span };
function make(f: Fields): TimelineEvent {
  return {
    id: `${f.table}:${f.id}:${f.stamp}`, at: f.at, occurredAt: f.at, recordedAt: f.recordedAt ?? null, kind: f.kind, category: f.category,
    outcome: f.outcome ?? null, actor: f.actor, subject: f.subject, detail: f.detail, source: { table: f.table, id: f.id }, sourceId: f.sourceId,
    confidence: "recorded", span: f.span,
  };
}
const agent = (id: unknown, fallback = "unassigned"): Actor => ({ type: "agent", id: text(id, 80) || fallback });
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Row cap helper: has the host's own cap already dropped older rows? Then the oldest row left is the earliest we can know about. */
const capped = (table: string, column: string, cap: number, where = "") => (db: ReadDb): number | null => {
  const n = Number(db.prepare(`select count(*) as n from ${table}${where}`).get()?.n ?? 0);
  if (n < cap) return null;
  const oldest = db.prepare(`select min(${column}) as t from ${table}${where}`).get()?.t;
  return oldest === null || oldest === undefined ? null : Number(oldest);
};

/** The later of two kept-since instants; either may be unknown (null). */
const later = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.max(a, b));
function networkSummaryDays(db: ReadDb): number {
  try {
    const row = db.prepare("select settings from network_policy where singleton = 1").get();
    const days = row ? Number(JSON.parse(String(row.settings)).summaryDays) : 90;
    return Number.isFinite(days) && days > 0 ? days : 90;
  } catch { return 90; }
}

/**
 * Sys keeps at most 50 recurred, returned or cleared events per incident and deletes the rest by sequence number (newest 50 kept),
 * not by time. If the host clock ever went backwards, the oldest-by-sequence event can have the newest timestamp, so no
 * timestamp boundary can be trusted. Conservative rule: any incident overlapping the range that has reached the cap makes the
 * source partial. (Opened, acknowledged, resolved and retired events are never trimmed.)
 */
function sysEventCoverage(db: ReadDb, from: number, to: number): string | null {
  const row = db.prepare(`select i.id from sys_incidents i where i.first_seen <= ? and (i.resolved_at is null or i.resolved_at >= ?)
    and (select count(*) from sys_incident_events e where e.incident_id = i.id and e.event in ('recurred','returned','cleared')) >= ? limit 1`).get(to, from, sysLimits.recurrenceEvents);
  return row ? "Sys keeps only the newest " + sysLimits.recurrenceEvents + " repeat events per incident, and at least one incident in this range has reached that limit, so some repeat events may have been removed." : null;
}

export const SOURCES: SourceDef[] = [
  { id: "audit", label: "Audit log", audience: "operator", retention: "The newest 5,000 rows; older rows are removed as new ones are written.", keptSince: capped("audit_log", "at", 5000) },
  { id: "tasks", label: "Agent tasks", audience: "operator", retention: "The newest 5,000 tasks.", keptSince: capped("agent_tasks", "created_at", 5000) },
  { id: "approvals", label: "Agent approvals", audience: "operator", retention: "Kept with their task, which is kept until the task limit is reached. Ozo's own approvals are not read here (they are purged after 30 days)." },
  { id: "reviews", label: "Reviews", audience: "operator", retention: "Kept until removed with their task." },
  { id: "leases", label: "Worker leases", audience: "operator", retention: "Kept; a lease is a row for the life of its worker." },
  { id: "executions", label: "Workspace executions", audience: "operator", retention: "Kept with their chat." },
  { id: "business", label: "Business audit", audience: "operator", retention: "The newest 5,000 rows.", keptSince: capped("business_audit", "at", 5000) },
  { id: "network", label: "Network outages", audience: "operator", retention: "The network policy's summary window (90 days unless changed), and the newest 1,000 outages.", keptSince: (db, now) => later(now - networkSummaryDays(db) * DAY, capped("network_outages", "started", networkLimits.outages)(db)) },
  { id: "hardware", label: "Hardware events", audience: "operator", retention: "The hardware hourly retention window (90 days unless changed), and the newest 1,000 events.", keptSince: (db, now, ctx) => later(now - (ctx.hardwareRetentionMs ?? defaultHardwareLimits.hourlyRetentionMs), capped("hardware_events", "at", ctx.hardwareEventRows ?? defaultHardwareLimits.eventRows)(db)) },
  { id: "backups", label: "Backups", audience: "operator", retention: "The newest 20 backups, and their size limit.", keptSince: capped("resilience_backups", "at", 20) },
  { id: "incidents", label: "Resilience incidents", audience: "operator", retention: "The newest 500 incidents.", keptSince: capped("resilience_incidents", "opened_at", 500) },
  { id: "security", label: "Sys security incidents", audience: "operator", retention: "The newest 2,000 resolved incidents by resolved time (older ones are deleted with their events); live incidents unseen for the inactivity window are retired, not deleted; each incident keeps at most 50 repeat events.", keptSince: capped("sys_incidents", "resolved_at", sysLimits.incidents, " where state = 'resolved'"), coverage: sysEventCoverage },
  { id: "commissioning", label: "Commissioning events", audience: "operator", retention: "Kept." },
  { id: "platform", label: "Home platform events", audience: "operator", retention: "30 days (platform event retention).", keptSince: (_db, now) => now - 30 * DAY },
];

const TASK_SELECT = "select id, agent_id, title, state, created_by, created_at, started_at, finished_at from agent_tasks";

export const PROBES: Probe[] = [
  {
    source: "audit", kind: "audit.action", table: "audit_log",
    sql: "select id, at, actor, action, detail from audit_log where at >= ? and at <= ? order by at, id limit ?",
    map: (r) => make({ sourceId: "audit", table: "audit_log", id: String(r.id), stamp: "at", at: Number(r.at), kind: "audit.action", category: "owner", actor: who(r.actor), subject: { type: "service", id: "mission-control" }, detail: `${text(r.action, 80)}: ${text(r.detail, 240)}`, span: point }),
  },
  {
    source: "tasks", kind: "task.created", table: "agent_tasks",
    sql: `${TASK_SELECT} where created_at >= ? and created_at <= ? order by created_at, id limit ?`,
    map: (r) => make({ sourceId: "tasks", table: "agent_tasks", id: String(r.id), stamp: "created_at", at: Number(r.created_at), kind: "task.created", category: "work", actor: agent(r.agent_id), subject: { type: "task", id: String(r.id) }, detail: `Task given: ${text(r.title, 120)} (set by ${text(r.created_by, 80)})`, span: point }),
  },
  {
    source: "tasks", kind: "task.started", table: "agent_tasks",
    sql: `${TASK_SELECT} where started_at >= ? and started_at <= ? order by started_at, id limit ?`,
    map: (r) => make({ sourceId: "tasks", table: "agent_tasks", id: String(r.id), stamp: "started_at", at: Number(r.started_at), kind: "task.started", category: "work", actor: agent(r.agent_id), subject: { type: "task", id: String(r.id) }, detail: `Started: ${text(r.title, 120)}`, span: start(num(r.finished_at)) }),
  },
  {
    source: "tasks", kind: "task.finished", table: "agent_tasks",
    sql: `${TASK_SELECT} where finished_at >= ? and finished_at <= ? order by finished_at, id limit ?`,
    map: (r) => {
      const failed = r.state === "failed" || r.state === "timed_out";
      return make({ sourceId: "tasks", table: "agent_tasks", id: String(r.id), stamp: "finished_at", at: Number(r.finished_at), kind: "task.finished", category: failed ? "failure" : "work", outcome: failed ? "failed" : r.state === "succeeded" ? "ok" : null, actor: agent(r.agent_id), subject: { type: "task", id: String(r.id) }, detail: `${text(r.state, 20)}: ${text(r.title, 120)}`, span: end(num(r.started_at), r.state === "cancelled") });
    },
  },
  {
    source: "approvals", kind: "approval.requested", table: "agent_approvals",
    sql: "select a.id, a.task_id, a.action, a.state, a.created_at, a.expires_at, a.decided_by, a.decided_at, t.agent_id from agent_approvals a left join agent_tasks t on t.id = a.task_id where a.created_at >= ? and a.created_at <= ? order by a.created_at, a.id limit ?",
    map: (r) => make({ sourceId: "approvals", table: "agent_approvals", id: String(r.id), stamp: "created_at", at: Number(r.created_at), kind: "approval.requested", category: "approval", actor: agent(r.agent_id), subject: { type: "task", id: String(r.task_id) }, detail: `Approval asked for: ${text(r.action, 120)}`, span: start(num(r.decided_at)) }),
  },
  {
    source: "approvals", kind: "approval.decided", table: "agent_approvals",
    sql: "select a.id, a.task_id, a.action, a.state, a.created_at, a.expires_at, a.decided_by, a.decided_at, t.agent_id from agent_approvals a left join agent_tasks t on t.id = a.task_id where a.decided_at >= ? and a.decided_at <= ? order by a.decided_at, a.id limit ?",
    map: (r) => {
      const refused = r.state === "denied";
      return make({ sourceId: "approvals", table: "agent_approvals", id: String(r.id), stamp: "decided_at", at: Number(r.decided_at), recordedAt: null, kind: "approval.decided", category: "approval", outcome: refused ? "failed" : "ok", actor: r.decided_by ? { type: "owner", id: text(r.decided_by, 120) } : { type: "service", id: "approvals" }, subject: { type: "task", id: String(r.task_id) }, detail: `${refused ? "Refused" : "Given"} (${text(r.state, 20)}): ${text(r.action, 120)}`, span: end(Number(r.created_at)) });
    },
  },
  {
    source: "reviews", kind: "review.started", table: "agent_reviews",
    sql: "select r.id, r.root_task_id, r.state, r.phase, r.created_at, r.updated_at, r.author_route, r.reviewer_route, t.agent_id from agent_reviews r left join agent_tasks t on t.id = r.root_task_id where r.created_at >= ? and r.created_at <= ? order by r.created_at, r.id limit ?",
    map: (r) => {
      const done = ["accepted", "owner_accepted", "owner_rejected"].includes(String(r.state));
      return make({ sourceId: "reviews", table: "agent_reviews", id: String(r.id), stamp: "created_at", at: Number(r.created_at), kind: "review.started", category: "work", actor: r.agent_id ? agent(r.agent_id) : { type: "service", id: "reviews" }, subject: { type: "task", id: String(r.root_task_id) }, detail: `Review begun (author ${text(r.author_route, 60)}, reviewer ${text(r.reviewer_route, 60) || "not yet chosen"})`, span: start(done ? Number(r.updated_at) : null) });
    },
  },
  {
    source: "reviews", kind: "review.concluded", table: "agent_reviews",
    sql: "select r.id, r.root_task_id, r.state, r.phase, r.created_at, r.updated_at, r.author_route, r.reviewer_route, t.agent_id from agent_reviews r left join agent_tasks t on t.id = r.root_task_id where r.updated_at >= ? and r.updated_at <= ? and r.state in ('accepted','owner_accepted','owner_rejected') order by r.updated_at, r.id limit ?",
    map: (r) => {
      const rejected = r.state === "owner_rejected";
      return make({ sourceId: "reviews", table: "agent_reviews", id: String(r.id), stamp: "updated_at", at: Number(r.updated_at), kind: "review.concluded", category: rejected ? "failure" : "work", outcome: rejected ? "failed" : "ok", actor: r.agent_id ? agent(r.agent_id) : { type: "service", id: "reviews" }, subject: { type: "task", id: String(r.root_task_id) }, detail: `Review ended: ${text(r.state, 30)}`, span: end(Number(r.created_at)) });
    },
  },
  {
    source: "leases", kind: "lease.started", table: "worker_leases",
    sql: "select l.lease_id, l.task_id, l.executor, l.state, l.created_at, l.ended_at, l.end_reason, w.name as worker, t.agent_id from worker_leases l left join workers w on w.id = l.worker_id left join agent_tasks t on t.id = l.task_id where l.created_at >= ? and l.created_at <= ? order by l.created_at, l.lease_id limit ?",
    map: (r) => make({ sourceId: "leases", table: "worker_leases", id: String(r.lease_id), stamp: "created_at", at: Number(r.created_at), kind: "lease.started", category: "work", actor: r.agent_id ? agent(r.agent_id) : { type: "service", id: text(r.worker, 80) || "worker" }, subject: { type: "task", id: String(r.task_id) }, detail: `${text(r.worker, 80) || "A worker"} took the task (${text(r.executor, 40)})`, span: start(num(r.ended_at)) }),
  },
  {
    source: "leases", kind: "lease.ended", table: "worker_leases",
    sql: "select l.lease_id, l.task_id, l.executor, l.state, l.created_at, l.ended_at, l.end_reason, w.name as worker, t.agent_id from worker_leases l left join workers w on w.id = l.worker_id left join agent_tasks t on t.id = l.task_id where l.ended_at >= ? and l.ended_at <= ? order by l.ended_at, l.lease_id limit ?",
    map: (r) => {
      const bad = ["failed", "expired", "revoked"].includes(String(r.state));
      return make({ sourceId: "leases", table: "worker_leases", id: String(r.lease_id), stamp: "ended_at", at: Number(r.ended_at), kind: "lease.ended", category: bad ? "failure" : "work", outcome: bad ? "failed" : "ok", actor: r.agent_id ? agent(r.agent_id) : { type: "service", id: text(r.worker, 80) || "worker" }, subject: { type: "task", id: String(r.task_id) }, detail: `Lease ${text(r.state, 20)}${r.end_reason ? `: ${text(r.end_reason, 120)}` : ""}`, span: end(Number(r.created_at)) });
    },
  },
  {
    source: "executions", kind: "execution.started", table: "ws_executions",
    sql: "select id, root_task_id, project, profile, author, reviewer, state, created_at, updated_at from ws_executions where created_at >= ? and created_at <= ? order by created_at, id limit ?",
    map: (r) => make({ sourceId: "executions", table: "ws_executions", id: String(r.id), stamp: "created_at", at: Number(r.created_at), kind: "execution.started", category: "work", actor: agent(r.author), subject: { type: "project", id: text(r.project, 120) }, detail: `Execution started (${text(r.profile, 20)}, reviewer ${text(r.reviewer, 60)})`, span: start(r.state === "running" ? null : Number(r.updated_at)) }),
  },
  {
    source: "executions", kind: "execution.ended", table: "ws_executions",
    sql: "select id, root_task_id, project, profile, author, reviewer, state, created_at, updated_at from ws_executions where updated_at >= ? and updated_at <= ? and state in ('delivered','stopped') order by updated_at, id limit ?",
    map: (r) => make({ sourceId: "executions", table: "ws_executions", id: String(r.id), stamp: "updated_at", at: Number(r.updated_at), kind: "execution.ended", category: "work", actor: agent(r.author), subject: { type: "project", id: text(r.project, 120) }, detail: `Execution ${text(r.state, 20)}`, span: end(Number(r.created_at)) }),
  },
  {
    source: "business", kind: "business.action", table: "business_audit",
    sql: "select seq, at, workspace_id, adapter, actor, action, outcome from business_audit where at >= ? and at <= ? order by at, seq limit ?",
    map: (r) => make({ sourceId: "business", table: "business_audit", id: String(r.seq), stamp: "at", at: Number(r.at), kind: "business.action", category: "other", outcome: r.outcome === "ok" ? "ok" : null, actor: who(r.actor), subject: { type: "service", id: `${text(r.workspace_id, 40)}/${text(r.adapter, 40)}` }, detail: `${text(r.action, 60)}: ${text(r.outcome, 40)}`, span: point }),
  },
  {
    source: "network", kind: "network.outage_started", table: "network_outages",
    sql: "select source, target, kind, started, ended from network_outages where started >= ? and started <= ? order by started limit ?",
    map: (r) => make({ sourceId: "network", table: "network_outages", id: `${r.source}|${r.target}|${r.kind}|${r.started}`, stamp: "started", at: Number(r.started), kind: "network.outage_started", category: "infrastructure", outcome: "failed", actor: { type: "service", id: "network" }, subject: { type: "device", id: text(r.source, 80) }, detail: `Outage to ${text(r.target, 120)} (${text(r.kind, 20)}) began`, span: start(num(r.ended)) }),
  },
  {
    source: "network", kind: "network.outage_ended", table: "network_outages",
    sql: "select source, target, kind, started, ended from network_outages where ended >= ? and ended <= ? order by ended limit ?",
    map: (r) => make({ sourceId: "network", table: "network_outages", id: `${r.source}|${r.target}|${r.kind}|${r.started}`, stamp: "ended", at: Number(r.ended), kind: "network.outage_ended", category: "infrastructure", outcome: "ok", actor: { type: "service", id: "network" }, subject: { type: "device", id: text(r.source, 80) }, detail: `Outage to ${text(r.target, 120)} (${text(r.kind, 20)}) ended`, span: end(Number(r.started)) }),
  },
  {
    source: "hardware", kind: "hardware.event", table: "hardware_events",
    sql: "select collector, at, kind, resource, until, epoch from hardware_events where at >= ? and at <= ? order by at limit ?",
    map: (r) => make({ sourceId: "hardware", table: "hardware_events", id: `${r.collector}|${r.at}|${r.kind}|${r.resource}`, stamp: "at", at: Number(r.at), kind: "hardware.event", category: "infrastructure", actor: { type: "service", id: "hardware" }, subject: { type: "device", id: text(r.collector, 80) }, detail: `${text(r.kind, 40)} on ${text(r.resource, 80)}`, span: point }),
  },
  ...(["at", "verified_at", "rehearsed_at"] as const).map((column): Probe => {
    const kind = column === "at" ? "backup.created" : column === "verified_at" ? "backup.verified" : "backup.rehearsed";
    return {
      source: "backups", kind, table: "resilience_backups",
      sql: `select id, at, bytes, encrypted, created_by, verified_at, verify_ok, rehearsed_at, rehearsal_ok from resilience_backups where ${column} >= ? and ${column} <= ? order by ${column}, id limit ?`,
      map: (r) => {
        const ok = column === "at" ? null : column === "verified_at" ? r.verify_ok : r.rehearsal_ok;
        const outcome: Outcome = ok === null || ok === undefined ? null : Number(ok) === 1 ? "ok" : "failed";
        return make({ sourceId: "backups", table: "resilience_backups", id: String(r.id), stamp: column, at: Number(r[column]), kind, category: outcome === "failed" ? "failure" : "backup", outcome, actor: column === "at" ? who(r.created_by) : { type: "service", id: "backups" }, subject: { type: "service", id: "backups" }, detail: column === "at" ? `Backup made (${Number(r.bytes)} bytes${Number(r.encrypted) === 1 ? ", encrypted" : ""})` : `${column === "verified_at" ? "Check" : "Restore rehearsal"} ${outcome === "ok" ? "passed" : outcome === "failed" ? "failed" : "recorded"}`, span: point });
      },
    };
  }),
  {
    source: "incidents", kind: "incident.opened", table: "resilience_incidents",
    sql: "select id, opened_at, title, severity, state, opened_by from resilience_incidents where opened_at >= ? and opened_at <= ? order by opened_at, id limit ?",
    map: (r) => make({ sourceId: "incidents", table: "resilience_incidents", id: String(r.id), stamp: "opened_at", at: Number(r.opened_at), kind: "incident.opened", category: "infrastructure", outcome: "failed", actor: who(r.opened_by), subject: { type: "service", id: "resilience" }, detail: `Incident (${text(r.severity, 20)}): ${text(r.title, 120)}`, span: start(null) }),
  },
  {
    source: "incidents", kind: "incident.event", table: "resilience_incident_events",
    sql: "select seq, incident_id, at, actor, event, note from resilience_incident_events where at >= ? and at <= ? order by at, seq limit ?",
    map: (r) => make({ sourceId: "incidents", table: "resilience_incident_events", id: String(r.seq), stamp: "at", at: Number(r.at), kind: "incident.event", category: "infrastructure", actor: who(r.actor), subject: { type: "service", id: "resilience" }, detail: `${text(r.event, 40)}: ${text(r.note, 160)}`, span: point }),
  },
  {
    source: "security", kind: "security.incident_opened", table: "sys_incidents",
    sql: "select id, severity, classification, title, state, first_seen, resolved_at from sys_incidents where first_seen >= ? and first_seen <= ? order by first_seen, id limit ?",
    map: (r) => make({ sourceId: "security", table: "sys_incidents", id: String(r.id), stamp: "first_seen", at: Number(r.first_seen), kind: "security.incident_opened", category: "security", outcome: "failed", actor: { type: "service", id: "sys" }, subject: { type: "service", id: "security" }, detail: `${text(r.severity, 20)} ${text(r.classification, 40)}: ${text(r.title, 120)}`, span: start(num(r.resolved_at)) }),
  },
  {
    source: "security", kind: "security.incident_resolved", table: "sys_incidents",
    sql: "select id, severity, classification, title, state, first_seen, resolved_at from sys_incidents where resolved_at >= ? and resolved_at <= ? order by resolved_at, id limit ?",
    map: (r) => make({ sourceId: "security", table: "sys_incidents", id: String(r.id), stamp: "resolved_at", at: Number(r.resolved_at), kind: "security.incident_resolved", category: "security", outcome: "ok", actor: { type: "service", id: "sys" }, subject: { type: "service", id: "security" }, detail: `Resolved: ${text(r.title, 120)}`, span: end(Number(r.first_seen)) }),
  },
  {
    source: "security", kind: "security.incident_event", table: "sys_incident_events",
    sql: "select seq, incident_id, at, actor, event, note from sys_incident_events where at >= ? and at <= ? order by at, seq limit ?",
    map: (r) => make({ sourceId: "security", table: "sys_incident_events", id: String(r.seq), stamp: "at", at: Number(r.at), kind: "security.incident_event", category: "security", actor: who(r.actor, "sys"), subject: { type: "service", id: "security" }, detail: `${text(r.event, 40)}: ${text(r.note, 160)}`, span: point }),
  },
  {
    source: "commissioning", kind: "commissioning.event", table: "commissioning_events",
    sql: "select seq, at, kind from commissioning_events where at >= ? and at <= ? order by at, seq limit ?",
    map: (r) => make({ sourceId: "commissioning", table: "commissioning_events", id: String(r.seq), stamp: "at", at: Number(r.at), kind: "commissioning.event", category: "infrastructure", actor: { type: "service", id: "commissioning" }, subject: { type: "service", id: "commissioning" }, detail: text(r.kind, 80), span: point }),
  },
  {
    source: "platform", kind: "platform.event", table: "platform_events",
    sql: "select id, type, source, severity, observed_at, received_at from platform_events where observed_at >= ? and observed_at <= ? order by observed_at, id limit ?",
    map: (r) => make({ sourceId: "platform", table: "platform_events", id: String(r.id), stamp: "observed_at", at: Number(r.observed_at), recordedAt: Number(r.received_at), kind: "platform.event", category: "infrastructure", outcome: r.severity === "critical" || r.severity === "warning" ? "failed" : null, actor: { type: "service", id: text(r.source, 80) }, subject: { type: "service", id: text(r.source, 80) }, detail: `${text(r.type, 80)} (${text(r.severity, 20)})`, span: point }),
  },
];

/**
 * Recorded boundary context for replay. Activities that began before the range and were still open at its start (or ended
 * after it) have no event inside the range, so replay would lose them. These probes select those same source rows and map
 * them with the same start mappers: the result is the real start event, with its record reference, only earlier than `from`.
 * Nothing is invented. Params: from, limit.
 */
const byKind = (kind: string): Probe => PROBES.find((p) => p.kind === kind)!;
const REVIEW_SELECT = "select r.id, r.root_task_id, r.state, r.phase, r.created_at, r.updated_at, r.author_route, r.reviewer_route, t.agent_id from agent_reviews r left join agent_tasks t on t.id = r.root_task_id";
const LEASE_SELECT = "select l.lease_id, l.task_id, l.executor, l.state, l.created_at, l.ended_at, l.end_reason, w.name as worker, t.agent_id from worker_leases l left join workers w on w.id = l.worker_id left join agent_tasks t on t.id = l.task_id";
export const BOUNDARY_PROBES: Probe[] = [
  { ...byKind("task.started"), sql: `${TASK_SELECT} where finished_at >= ? and started_at < ? order by started_at, id limit ?`, table: "agent_tasks" },
  { ...byKind("task.started"), sql: `${TASK_SELECT} where finished_at is null and started_at is not null and started_at < ? order by started_at, id limit ?` },
  { ...byKind("lease.started"), sql: `${LEASE_SELECT} where l.ended_at >= ? and l.created_at < ? order by l.created_at, l.lease_id limit ?` },
  { ...byKind("lease.started"), sql: `${LEASE_SELECT} where l.state = 'active' and l.ended_at is null and l.created_at < ? order by l.created_at, l.lease_id limit ?` },
  { ...byKind("review.started"), sql: `${REVIEW_SELECT} where r.updated_at >= ? and r.created_at < ? and r.state in ('accepted','owner_accepted','owner_rejected') order by r.created_at, r.id limit ?` },
  { ...byKind("review.started"), sql: `${REVIEW_SELECT} where r.state in ('in_progress','awaiting_owner') and r.created_at < ? order by r.created_at, r.id limit ?` },
];
/** Params (before any keyset values and the page size) for each boundary probe, in the order of BOUNDARY_PROBES. */
export const boundaryParams = (from: number): number[][] => [[from, from], [from], [from, from], [from], [from, from], [from]];

/**
 * Keyset paging: each probe is ordered by a unique key (the time column then tie-breakers) and the next page starts after the
 * last key seen, so no offset walks past earlier pages; each probe processes at most 50,000 returned rows. `expr` is the SQL for each key
 * part; `row` is where that part is in a returned row.
 */
export type Key = { expr: string[]; row: string[] };
const k = (expr: string[], row = expr.map((e) => e.replace(/^\w+\./, ""))): Key => ({ expr, row });
export const KEYS: Record<string, Key> = {
  "audit.action": k(["at", "id"]), "task.created": k(["created_at", "id"]), "task.started": k(["started_at", "id"]), "task.finished": k(["finished_at", "id"]),
  "approval.requested": k(["a.created_at", "a.id"]), "approval.decided": k(["a.decided_at", "a.id"]),
  "review.started": k(["r.created_at", "r.id"]), "review.concluded": k(["r.updated_at", "r.id"]),
  "lease.started": k(["l.created_at", "l.lease_id"]), "lease.ended": k(["l.ended_at", "l.lease_id"]),
  "execution.started": k(["created_at", "id"]), "execution.ended": k(["updated_at", "id"]),
  "business.action": k(["at", "seq"]),
  "network.outage_started": k(["started", "source", "target", "kind"]), "network.outage_ended": k(["ended", "source", "target", "kind", "started"]),
  "hardware.event": k(["at", "collector", "kind", "resource"]),
  "backup.created": k(["at", "id"]), "backup.verified": k(["verified_at", "id"]), "backup.rehearsed": k(["rehearsed_at", "id"]),
  "incident.opened": k(["opened_at", "id"]), "incident.event": k(["at", "seq"]),
  "security.incident_opened": k(["first_seen", "id"]), "security.incident_resolved": k(["resolved_at", "id"]), "security.incident_event": k(["at", "seq"]),
  "commissioning.event": k(["at", "seq"]), "platform.event": k(["observed_at", "id"]),
};
/** The SQL for the page after `after` (or the first page): the keyset condition and an order that matches the key. */
export function pageSql(sql: string, key: Key, hasAfter: boolean): string {
  const cond = hasAfter ? ` and (${key.expr.join(", ")}) > (${key.expr.map(() => "?").join(", ")})` : "";
  return sql.replace(/ order by .* limit \?$/, `${cond} order by ${key.expr.join(", ")} limit ?`);
}
