import type { DatabaseSync } from "node:sqlite";
import { parseSecurityReading, sysWindowsSecurity, tally, type SecurityReading, type SysWindowsSecurityView } from "../sys/windows-security.ts";

/** Sys's Windows security readings (Defender, firewall, event counts), from the desktop's collector. Additive. */
export const windowsSecurityMigration = {
  name: "0024_sys_windows_security.sql",
  sql: `
    create table windows_security_readings (
      id integer primary key, collector_id text not null references collectors(id), received_at integer not null,
      observed_at integer not null, state text not null check (state in ('ok','unavailable','invalid')), payload text not null
    ) strict;
    create index windows_security_recent on windows_security_readings(received_at desc, id desc);
    create index windows_security_collector on windows_security_readings(collector_id, received_at desc, id desc);
  `,
};

/** About a week at the default 300 s. The newest successful reading is always kept, however old. */
export const KEEP_SECURITY_PER_COLLECTOR = 2_000;

/**
 * Store one reading as its own unit of work, after the core telemetry has committed. A refused reading is stored as an
 * invalid one with the reason, so Sys says the source could not be read rather than showing old figures as current.
 */
export function ingestWindowsSecurity(db: DatabaseSync, collectorId: string, input: unknown, receivedAt: number): { stored: boolean; error?: string } {
  const parsed = parseSecurityReading(input, receivedAt);
  const value: SecurityReading = parsed.ok
    ? parsed.value
    : { observedAt: receivedAt, intervalSec: 300, windowHours: 24, state: "invalid", reason: `Mission Control refused the reading (${parsed.error})`, defender: null, products: null, firewall: null, events: [], counts: tally([]), threats: null, sysmon: null, truncated: false };
  db.exec("savepoint windows_security");
  try {
    db.prepare("insert into windows_security_readings (collector_id, received_at, observed_at, state, payload) values (?, ?, ?, ?, ?)")
      .run(collectorId, receivedAt, value.observedAt, value.state, JSON.stringify(value));
    db.prepare(
      `delete from windows_security_readings where collector_id = ? and id in (
         select id from windows_security_readings where collector_id = ? order by received_at desc, id desc limit -1 offset ?)
       and id is not (select id from windows_security_readings where collector_id = ? and state = 'ok' order by received_at desc, id desc limit 1)`,
    ).run(collectorId, collectorId, KEEP_SECURITY_PER_COLLECTOR, collectorId);
    db.exec("release windows_security");
  } catch {
    db.exec("rollback to windows_security");
    db.exec("release windows_security");
    return { stored: false, error: "storage" };
  }
  return parsed.ok ? { stored: true } : { stored: true, error: parsed.error };
}

/**
 * Sys's desktop security view now. Both readings come from one collector, the non-revoked one that reported most
 * recently, so two PCs' readings are never mixed and the view names the PC it describes.
 */
export function latestWindowsSecurity(db: DatabaseSync, now: number): SysWindowsSecurityView {
  const latest = db.prepare(
    `select w.collector_id as id, c.name as name, w.payload as payload from windows_security_readings w join collectors c on c.id = w.collector_id
     where c.revoked_at is null order by w.received_at desc, w.id desc limit 1`,
  ).get() as { id: string; name: string; payload: string } | undefined;
  if (!latest) return sysWindowsSecurity(null, null, now);
  const ok = db.prepare(
    "select payload from windows_security_readings where collector_id = ? and state = 'ok' order by received_at desc, id desc limit 1",
  ).get(latest.id) as { payload: string } | undefined;
  return sysWindowsSecurity(JSON.parse(latest.payload) as SecurityReading, ok ? (JSON.parse(ok.payload) as SecurityReading) : null, now, latest.name);
}
