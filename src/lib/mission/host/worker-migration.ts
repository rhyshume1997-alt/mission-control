/** Desktop worker tables (agents v1.6). Kept free of imports so the migration list can load it without a cycle. */
export const workerMigration = {
  name: "0016_workers.sql",
  sql: `
create table workers (
  id text primary key,
  name text not null,
  salt text not null,
  secret_hash text not null,
  created_at integer not null,
  created_by text not null,
  revoked_at integer,
  last_seen integer,
  resources text,
  executors text
) strict;
create table worker_enrolments (
  token_hash text primary key,
  expires_at integer not null,
  used_at integer,
  created_by text not null,
  created_at integer not null
) strict;
create table worker_leases (
  lease_id text primary key,
  task_id text not null,
  attempt integer not null,
  worker_id text not null references workers(id),
  token_hash text not null,
  executor text not null,
  state text not null check (state in ('active', 'completed', 'failed', 'expired', 'revoked')),
  expires_at integer not null,
  deadline integer not null,
  created_at integer not null,
  ended_at integer,
  end_reason text,
  max_log_bytes integer not null,
  log_bytes integer not null default 0,
  log_truncated integer not null default 0
) strict;
create unique index worker_leases_one_active on worker_leases(task_id) where state = 'active';
create index worker_leases_worker on worker_leases(worker_id, state);
create table worker_logs (
  task_id text not null,
  attempt integer not null,
  seq integer not null,
  line_no integer not null,
  line text not null,
  at integer not null,
  primary key (task_id, attempt, seq, line_no)
) strict;
create table worker_checkpoints (
  task_id text primary key,
  attempt integer not null,
  payload text not null,
  at integer not null
) strict;
`,
};
