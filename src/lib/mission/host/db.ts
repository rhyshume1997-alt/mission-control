import { chmodSync, closeSync, mkdtempSync, openSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensureDataDir, type HostConfig } from "./config.ts";

const MIGRATIONS: { name: string; sql: string }[] = [
  {
    name: "0001_init.sql",
    sql: `
      create table if not exists users (
        id text primary key,
        email text not null unique,
        password_hash text not null,
        role text not null check (role in ('operator', 'viewer')),
        created_at integer not null
      );
      create table if not exists sessions (
        id text primary key,
        user_id text not null references users(id),
        token_hash text not null unique,
        expires_at integer not null,
        created_at integer not null,
        user_agent text not null default ''
      );
      create table if not exists app_state (
        id integer primary key check (id = 1),
        revision integer not null,
        document text not null,
        updated_at integer not null
      );
      create table if not exists collectors (
        id text primary key,
        name text not null,
        platform text not null check (platform in ('windows', 'ubuntu')),
        inventory_id text not null default '',
        token_hash text not null unique,
        interval_sec integer not null,
        created_at integer not null,
        created_by text not null,
        last_heartbeat_at integer,
        revoked_at integer
      );
      create table if not exists telemetry (
        id integer primary key,
        collector_id text not null references collectors(id),
        received_at integer not null,
        collected_at integer not null,
        payload text not null
      );
      create index if not exists telemetry_collector_idx on telemetry (collector_id, received_at desc);
      create table if not exists audit_log (
        id integer primary key,
        at integer not null,
        actor text not null,
        action text not null,
        detail text not null
      );
    `,
  },
];

export function databasePath(config: HostConfig): string {
  return join(config.dataDir, "mission.sqlite");
}

export function openDatabase(config: HostConfig): DatabaseSync {
  ensureDataDir(config);
  const file = databasePath(config);
  closeSync(openSync(file, "a", 0o600));
  chmodSync(file, 0o600);
  const db = new DatabaseSync(file);
  try {
    db.exec("pragma busy_timeout = 4000; pragma journal_mode = WAL; pragma foreign_keys = ON; pragma trusted_schema = OFF");
    applyMigrations(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function applyMigrations(db: DatabaseSync): string[] {
  db.exec("begin immediate");
  try {
    db.exec("create table if not exists schema_migrations (name text primary key, applied_at integer not null)");
    const applied = new Set(db.prepare("select name from schema_migrations").all().map((row) => row.name));
    if ([...applied].some((name) => !MIGRATIONS.some((migration) => migration.name === name))) {
      throw new Error("Database has unsupported migrations");
    }
    const fresh: string[] = [];
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.name)) continue;
      db.exec(migration.sql);
      db.prepare("insert into schema_migrations (name, applied_at) values (?, ?)").run(migration.name, Date.now());
      fresh.push(migration.name);
    }
    db.exec("commit");
    return fresh;
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}

export async function writeBackupFile(db: DatabaseSync, destination: string): Promise<void> {
  const { backup } = await import("node:sqlite");
  await backup(db, destination);
}

/** Import profile and readings only. Keep live accounts, collector revocations and audit history. */
export function restoreData(db: DatabaseSync, incomingPath: string, dataDir: string): void {
  db.prepare("attach database ? as incoming").run(incomingPath);
  try {
    const integrity = db.prepare("pragma incoming.integrity_check").all();
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok") {
      throw new Error("Backup failed integrity check");
    }
    for (const table of ["schema_migrations", "app_state", "telemetry"]) {
      const remote = db.prepare(`pragma incoming.table_xinfo(${table})`).all();
      const local = db.prepare(`pragma main.table_xinfo(${table})`).all();
      const entry = db.prepare("select type from incoming.sqlite_schema where name = ?").get(table);
      if (entry?.type !== "table" || JSON.stringify(remote) !== JSON.stringify(local)) {
        throw new Error("Incompatible backup schema");
      }
    }
    const versions = db.prepare("select name from incoming.schema_migrations").all();
    if (!versions.some((row) => row.name === MIGRATIONS[0]?.name) ||
        versions.some((row) => !MIGRATIONS.some((migration) => migration.name === row.name))) {
      throw new Error("Incompatible backup version");
    }
    const staging = mkdtempSync(join(dataDir, ".pre-restore-"));
    try {
      const rollback = join(staging, "mission.sqlite");
      db.prepare("vacuum main into ?").run(rollback);
      chmodSync(rollback, 0o600);
      renameSync(rollback, join(dataDir, "pre-restore.sqlite"));
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    db.exec("begin immediate");
    try {
      db.exec(`
        delete from main.app_state;
        insert into main.app_state (id, revision, document, updated_at)
          select id, revision, document, updated_at from incoming.app_state;
        delete from main.telemetry;
        insert into main.telemetry (id, collector_id, received_at, collected_at, payload)
          select t.id, t.collector_id, t.received_at, t.collected_at, t.payload
          from incoming.telemetry t join main.collectors c on c.id = t.collector_id;
        delete from main.sessions;
      `);
      db.exec("commit");
    } catch (error) {
      db.exec("rollback");
      throw error;
    }
  } finally {
    db.exec("detach database incoming");
  }
}
