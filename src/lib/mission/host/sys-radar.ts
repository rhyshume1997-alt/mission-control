import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { buildContacts, buildObservatory, countByState, coverageOf, type Contact, type IncidentRecord, type Observatory, type RadarRecords } from "../sys/radar.ts";
import type { SourcesReading } from "../sys/sources.ts";
import type { Severity } from "../sys/rules.ts";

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
  for (const c of collectors) {
    const r = db.prepare("select payload from sys_source_readings where collector_id = ? and state = 'ok' order by received_at desc, id desc limit 1").get(c.id);
    if (!r) continue;
    const reading = JSON.parse(String(r.payload)) as SourcesReading;
    if (reading.tailnet.state === "ok") tailnet.push({ collectorId: c.id, collectorName: c.name, observedAt: reading.observedAt, intervalSec: reading.intervalSec, devices: reading.tailnet.devices });
  }
  const reviewed = db.prepare("select 1 from sys_baseline_lists where kind = 'tailnet_device'").get();
  const approvedTailnet = reviewed ? db.prepare("select key from sys_baselines where kind = 'tailnet_device'").all().map((r) => String(r.key)) : null;
  const incidents: IncidentRecord[] = db.prepare("select id, rule_id, severity, classification, title, subject, summary, state, first_seen, last_seen from sys_incidents where state <> 'resolved' order by last_seen desc, id limit 300").all()
    .map((r: Row) => ({ id: String(r.id), ruleId: String(r.rule_id), severity: String(r.severity) as Severity, classification: String(r.classification), title: String(r.title), subject: String(r.subject), summary: String(r.summary), state: String(r.state) as IncidentRecord["state"], firstSeen: Number(r.first_seen), lastSeen: Number(r.last_seen) }));
  return { now, collectors, workers, tailnet, approvedTailnet, incidents };
}

export function radarView(db: DatabaseSync, now: number): { at: number; contacts: Contact[]; counts: ReturnType<typeof countByState> } {
  const contacts = buildContacts(gatherRadarRecords(db, now));
  return { at: now, contacts, counts: countByState(contacts) };
}

export function observatoryView(db: DatabaseSync, now: number): Observatory {
  const since = now - DAY;
  const hosts = db.prepare("select id, name, platform, interval_sec, created_at from collectors where revoked_at is null order by created_at, id").all().map((c) => {
    const id = String(c.id);
    const times = (sql: string) => db.prepare(sql).all(id, since).map((r) => Number(r.at));
    const telemetry = times("select received_at as at from telemetry where collector_id = ? and received_at >= ? order by received_at desc limit 2000");
    const security = times("select received_at as at from windows_security_readings where collector_id = ? and received_at >= ? order by received_at desc limit 2000");
    const inventory = times("select received_at as at from sys_source_readings where collector_id = ? and received_at >= ? order by received_at desc limit 2000");
    const failed = Number(db.prepare("select count(*) as n from windows_security_readings where collector_id = ? and received_at >= ? and state <> 'ok'").get(id, since)?.n ?? 0)
      + Number(db.prepare("select count(*) as n from sys_source_readings where collector_id = ? and received_at >= ? and state <> 'ok'").get(id, since)?.n ?? 0);
    const latest = db.prepare("select received_at, payload from telemetry where collector_id = ? order by received_at desc, id desc limit 1").get(id);
    const lastSeen = db.prepare("select max(received_at) as at from telemetry where collector_id = ?").get(id);
    return {
      id, name: String(c.name), platform: String(c.platform) as "windows" | "ubuntu", intervalSec: Number(c.interval_sec), createdAt: Number(c.created_at),
      lastSeenAt: num(lastSeen?.at), sampleAt: latest ? Number(latest.received_at) : null, coverage: latest ? coverageOf(JSON.parse(String(latest.payload))) : null,
      recordTimes: [...telemetry, ...security, ...inventory], failureRecords: failed,
    };
  });
  const incidents = db.prepare("select severity, first_seen, state from sys_incidents where first_seen >= ? or state <> 'resolved' limit 2000").all(now - 7 * DAY)
    .map((r) => ({ severity: String(r.severity) as Severity, firstSeen: Number(r.first_seen), state: String(r.state) as IncidentRecord["state"] }));
  return buildObservatory({ now, hosts, incidents });
}
