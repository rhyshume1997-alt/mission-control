import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { buildContacts, buildNotes, buildObservatory, countByState, zeroCounts, coverageOf, type Contact, type IncidentRecord, type Observatory, type Provenance, type RadarRecords } from "../sys/radar.ts";
import { KEEP_SECURITY_PER_COLLECTOR } from "./windows-security-store.ts";
import type { SourcesReading } from "../sys/sources.ts";
import type { Severity } from "../sys/rules.ts";
import { sysLimits } from "./sys-store.ts";

/**
 * Reads, never writes: the records the radar and observatory draw on. It only selects from tables Mission Control already
 * keeps (collectors, telemetry, workers, Sys's inventory readings, baselines and incidents). It starts no collection, makes
 * no network call and runs no evaluation.
 */
const DAY = 86_400_000;
type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** What GET /api/v1/sys/radar and /observatory accept: no query at all. */
export const radarQuery = z.strictObject({});

export function gatherRadarRecords(db: DatabaseSync, now: number): RadarRecords {
  const lastTelemetry = db.prepare("select collector_id, max(received_at) as at from telemetry group by collector_id").all();
  const seen = new Map(lastTelemetry.map((r) => [String(r.collector_id), Number(r.at)]));
  const collectors = db.prepare("select id, name, platform, interval_sec, created_at from collectors where revoked_at is null order by created_at, id").all()
    .map((r) => ({ id: String(r.id), name: String(r.name), platform: String(r.platform) as "windows" | "ubuntu", intervalSec: Number(r.interval_sec), createdAt: Number(r.created_at), lastSeenAt: seen.get(String(r.id)) ?? null }));
  const workers = db.prepare("select id, name, created_at, last_seen from workers where revoked_at is null order by created_at, id").all()
    .map((r) => ({ id: String(r.id), name: String(r.name), createdAt: Number(r.created_at), lastSeen: num(r.last_seen) }));
  const tailnet: RadarRecords["tailnet"] = [];
  const inventoryGaps: RadarRecords["inventoryGaps"] = [];
  for (const c of collectors) {
    // The last reading whose tailnet part was read successfully. A later reading that could not read the tailnet (envelope
    // invalid, or tailnet unavailable) never erases devices already recorded: they stay, shown as stale. Only a successful
    // reading with an empty list removes them.
    const r = db.prepare("select id, received_at, payload from sys_source_readings where collector_id = ? and state = 'ok' and json_extract(payload, '$.tailnet.state') = 'ok' order by received_at desc, id desc limit 1").get(c.id);
    if (!r) {
      // No successful tailnet reading is kept. If readings that failed to read it are, say that history is unavailable.
      const failed = db.prepare("select 1 from sys_source_readings where collector_id = ? and (state <> 'ok' or json_extract(payload, '$.tailnet.state') in ('unavailable','invalid')) limit 1").get(c.id);
      if (failed) inventoryGaps.push({ collectorId: c.id, collectorName: c.name });
      continue;
    }
    const reading = JSON.parse(String(r.payload)) as SourcesReading;
    // "Later" is the same order as "last": received_at, then id.
    const newer = db.prepare("select 1 from sys_source_readings where collector_id = ? and (received_at > ? or (received_at = ? and id > ?)) and (state <> 'ok' or json_extract(payload, '$.tailnet.state') <> 'ok') limit 1").get(c.id, Number(r.received_at), Number(r.received_at), Number(r.id));
    tailnet.push({ collectorId: c.id, collectorName: c.name, observedAt: reading.observedAt, intervalSec: reading.intervalSec, devices: reading.tailnet.devices, newerFailure: !!newer, truncated: reading.tailnet.truncated });
  }
  const reviewed = db.prepare("select 1 from sys_baseline_lists where kind = 'tailnet_device'").get();
  const approvedTailnet = reviewed ? db.prepare("select key from sys_baselines where kind = 'tailnet_device'").all().map((r) => String(r.key)) : null;
  const incidents: IncidentRecord[] = db.prepare("select id, rule_id, severity, classification, title, subject, summary, state, first_seen, last_seen from sys_incidents where state <> 'resolved' order by last_seen desc, id limit 300").all()
    .map((r: Row) => ({ id: String(r.id), ruleId: String(r.rule_id), severity: String(r.severity) as Severity, classification: String(r.classification), title: String(r.title), subject: String(r.subject), summary: String(r.summary), state: String(r.state) as IncidentRecord["state"], firstSeen: Number(r.first_seen), lastSeen: Number(r.last_seen) }));
  return { now, collectors, workers, tailnet, approvedTailnet, incidents, inventoryGaps };
}

export function radarView(db: DatabaseSync, now: number, provenance: Provenance): { provenance: Provenance; at: number; contacts: Contact[]; counts: ReturnType<typeof countByState>; notes: ReturnType<typeof buildNotes> } {
  const records = gatherRadarRecords(db, now);
  const contacts = buildContacts(records);
  return { provenance, at: now, contacts, counts: countByState(contacts), notes: buildNotes(records) };
}

const TELEMETRY_KEEP = 200;
export function observatoryView(db: DatabaseSync, now: number, provenance: Provenance): Observatory & { provenance: Provenance } {
  const since = now - DAY;
  const hosts = db.prepare("select id, name, platform, interval_sec, created_at from collectors where revoked_at is null order by created_at, id").all().map((c) => {
    const id = String(c.id);
    const times = (sql: string) => db.prepare(sql).all(id, since).map((r) => Number(r.at));
    const telemetry = times("select received_at as at from telemetry where collector_id = ? and received_at >= ? order by received_at desc limit 2000");
    const security = times("select received_at as at from windows_security_readings where collector_id = ? and received_at >= ? order by received_at desc limit 2000");
    const inventory = times("select received_at as at from sys_source_readings where collector_id = ? and received_at >= ? order by received_at desc limit 2000");
    // A failure is a record that says so: an outer state that is not ok, or an inventory envelope whose tailnet or ports
    // part is unavailable or invalid. "not_configured" is a choice, not a failure.
    const bad = "('unavailable','invalid')";
    const failed = Number(db.prepare("select count(*) as n from windows_security_readings where collector_id = ? and received_at >= ? and state <> 'ok'").get(id, since)?.n ?? 0)
      + Number(db.prepare(`select count(*) as n from sys_source_readings where collector_id = ? and received_at >= ? and (state <> 'ok' or json_extract(payload, '$.tailnet.state') in ${bad} or json_extract(payload, '$.listeningPorts.state') in ${bad})`).get(id, since)?.n ?? 0);
    // Retention: a stream whose newest `keep` ordinary rows are all present has had older rows removed, so history before the
    // oldest of those is unknown. Rows retention protects on purpose (the latest successful reading, which can be old) are
    // single observations: they never establish continuous coverage, so they are left out of the boundary.
    let retainedFrom: number | null = null;
    for (const [table, keep] of [["telemetry", TELEMETRY_KEEP], ["windows_security_readings", KEEP_SECURITY_PER_COLLECTOR], ["sys_source_readings", sysLimits.readingsPerCollector]] as const) {
      const s = db.prepare(`select count(*) as n, min(received_at) as oldest from (select received_at from ${table} where collector_id = ? order by received_at desc, id desc limit ${keep})`).get(id);
      if (Number(s?.n ?? 0) >= keep && s?.oldest != null) retainedFrom = Math.max(retainedFrom ?? 0, Number(s.oldest));
    }
    const latest = db.prepare("select received_at, payload from telemetry where collector_id = ? order by received_at desc, id desc limit 1").get(id);
    const lastSeen = db.prepare("select max(received_at) as at from telemetry where collector_id = ?").get(id);
    return {
      id, name: String(c.name), platform: String(c.platform) as "windows" | "ubuntu", intervalSec: Number(c.interval_sec), createdAt: Number(c.created_at),
      lastSeenAt: num(lastSeen?.at), sampleAt: latest ? Number(latest.received_at) : null, coverage: latest ? coverageOf(JSON.parse(String(latest.payload))) : null,
      recordTimes: [...telemetry, ...security, ...inventory], failureRecords: failed, retainedFrom,
    };
  });
  // Counted in SQL over every stored incident: no row limit can drop any.
  const count = (where: string, ...args: number[]) => {
    const c = zeroCounts();
    for (const r of db.prepare(`select severity, count(*) as n from sys_incidents where ${where} group by severity`).all(...args)) c[String(r.severity) as Severity] = Number(r.n);
    return c;
  };
  const incidentCounts = { last24h: count("first_seen >= ? and first_seen <= ?", now - DAY, now), last7d: count("first_seen >= ? and first_seen <= ?", now - 7 * DAY, now), unresolved: count("state <> 'resolved'") };
  return { ...buildObservatory({ now, hosts, incidentCounts }), provenance };
}
