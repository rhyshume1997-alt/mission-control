-- Mission Control SQLite schema.
-- Applied at runtime by src/lib/mission/host/db.ts (migration name 0001_init.sql).
-- schema_migrations is created by the migrator before this script runs.
-- Do not put this file under migrations/: that directory is the unused
-- template Postgres/PGLite path.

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

create index if not exists telemetry_collector_idx
  on telemetry (collector_id, received_at desc);

create table if not exists audit_log (
  id integer primary key,
  at integer not null,
  actor text not null,
  action text not null,
  detail text not null
);
