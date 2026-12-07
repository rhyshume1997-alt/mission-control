import type { DatabaseSync } from "node:sqlite";
import { parseObservation, recount, sysMonitoring, type Observation, type SysMonitoringView } from "../sys/monitoring.ts";

/** Sys's monitoring observations (Uptime Kuma, through the Lenovo's collector). Additive. */
export const monitoringMigration = {
  name: "0023_sys_monitoring.sql",
  sql: `
    create table monitoring_observations (
      id integer primary key, collector_id text not null references collectors(id), received_at integer not null,
      observed_at integer not null, state text not null check (state in ('ok','unavailable','invalid')), payload text not null
    ) strict;
    create index monitoring_observations_recent on monitoring_observations(received_at desc, id desc);
    create index monitoring_observations_collector on monitoring_observations(collector_id, received_at desc, id desc);
  `,
};

/** A day at the collector's default 30 s. The newest successful observation is always kept, however old. */
export const KEEP_PER_COLLECTOR = 2_880;

/**
 * Store one report as its own unit of work, after the core telemetry has committed. A refused report is stored as an
 * invalid observation with the reason, so Sys says the source could not be read rather than showing old figures.
 */
export function ingestMonitoring(db: DatabaseSync, collectorId: string, input: unknown, receivedAt: number): { stored: boolean; error?: string } {
  const parsed = parseObservation(input, receivedAt);
  const value: Observation = parsed.ok
    ? parsed.value
    : { statusPage: null, observedAt: receivedAt, staleAfterSec: 600, state: "invalid", reason: `Mission Control refused the report (${parsed.error})`, monitors: [], truncated: false, counts: recount([]) };
  db.exec("savepoint monitoring");
  try {
    db.prepare("insert into monitoring_observations (collector_id, received_at, observed_at, state, payload) values (?, ?, ?, ?, ?)")
      .run(collectorId, receivedAt, value.observedAt, value.state, JSON.stringify(value));
    db.prepare(
      `delete from monitoring_observations where collector_id = ? and id in (
         select id from monitoring_observations where collector_id = ? order by received_at desc, id desc limit -1 offset ?)
       and id is not (select id from monitoring_observations where collector_id = ? and state = 'ok' order by received_at desc, id desc limit 1)`,
    ).run(collectorId, collectorId, KEEP_PER_COLLECTOR, collectorId);
    db.exec("release monitoring");
  } catch {
    db.exec("rollback to monitoring");
    db.exec("release monitoring");
    return { stored: false, error: "storage" };
  }
  return parsed.ok ? { stored: true } : { stored: true, error: parsed.error };
}

function newest(db: DatabaseSync, okOnly: boolean): Observation | null {
  const row = db.prepare(
    `select m.payload from monitoring_observations m join collectors c on c.id = m.collector_id
     where c.revoked_at is null ${okOnly ? "and m.state = 'ok'" : ""} order by m.received_at desc, m.id desc limit 1`,
  ).get() as { payload: string } | undefined;
  return row ? (JSON.parse(row.payload) as Observation) : null;
}

/** Sys's view now, from the newest report of any collector that has not been revoked. */
export function latestMonitoring(db: DatabaseSync, now: number): SysMonitoringView {
  return sysMonitoring(newest(db, false), newest(db, true), now);
}
