import { copyFileSync, existsSync, rmSync } from "node:fs";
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
  const db = new DatabaseSync(databasePath(config));
  db.exec("pragma journal_mode = WAL");
  db.exec("pragma foreign_keys = ON");
  db.exec("pragma busy_timeout = 4000");
  applyMigrations(db);
  return db;
}

export function applyMigrations(db: DatabaseSync): string[] {
  db.exec(
    "create table if not exists schema_migrations (name text primary key, applied_at integer not null)",
  );
  const applied = new Set(
    db
      .prepare("select name from schema_migrations")
      .all()
      .map((row) => String((row as { name: string }).name)),
  );
  const fresh: string[] = [];
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.name)) continue;
    db.exec("begin");
    try {
      db.exec(migration.sql);
      db.prepare("insert into schema_migrations (name, applied_at) values (?, ?)").run(
        migration.name,
        Date.now(),
      );
      db.exec("commit");
    } catch (error) {
      try {
        db.exec("rollback");
      } catch {
        // Keep the original failure.
      }
      throw error;
    }
    fresh.push(migration.name);
  }
  return fresh;
}

export function integrityOk(db: DatabaseSync): boolean {
  const row = db.prepare("pragma integrity_check").get() as { integrity_check?: string } | undefined;
  return row?.integrity_check === "ok";
}

export async function writeBackupFile(db: DatabaseSync, destination: string): Promise<void> {
  const { backup } = await import("node:sqlite");
  await backup(db, destination);
}

export function replaceDatabaseFile(config: HostConfig, incomingPath: string): void {
  const target = databasePath(config);
  const stamp = Date.now();
  if (existsSync(target)) {
    copyFileSync(target, join(config.dataDir, `pre-restore-${stamp}.sqlite`));
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    const path = `${target}${suffix}`;
    if (suffix && existsSync(path)) rmSync(path, { force: true });
  }
  copyFileSync(incomingPath, target);
}
