/**
 * Qwen Ops tasks (0034). Additive: new tables only. Kept free of imports so the migration list can load it without a cycle.
 *
 * The ops worker has its own credentials and leases, separate from the desktop worker's: an ops credential is accepted only
 * on the ops worker routes, and a desktop worker credential is not accepted there.
 */
export const opsMigration = {
  name: "0034_qwen_ops.sql",
  sql: `
create table ops_workers (
  id text primary key,
  name text not null,
  salt text not null,
  secret_hash text not null,
  created_at integer not null,
  revoked_at integer,
  last_seen integer
) strict;
create table ops_enrolments (
  token_hash text primary key,
  expires_at integer not null,
  used_at integer,
  created_by text not null,
  created_at integer not null
) strict;
create table ops_tasks (
  id text primary key,
  title text not null,
  steps text not null,
  source text not null check (source in ('owner', 'sys', 'ozo')),
  source_ref text,
  read_only integer not null check (read_only in (0, 1)),
  state text not null check (state in ('awaiting_approval', 'queued', 'running', 'done', 'unverified', 'failed', 'cancelled')),
  created_at integer not null,
  created_by text not null,
  approved_at integer,
  approved_by text,
  attempt integer not null default 0,
  result text,
  reason text,
  finished_at integer
) strict;
create index ops_tasks_state on ops_tasks(state, created_at);
create unique index ops_tasks_source_ref on ops_tasks(source, source_ref) where source_ref is not null;
create table ops_leases (
  lease_id text primary key,
  task_id text not null references ops_tasks(id) on delete cascade,
  attempt integer not null,
  worker_id text not null references ops_workers(id),
  token_hash text not null,
  state text not null check (state in ('active', 'completed', 'failed', 'expired', 'revoked')),
  expires_at integer not null,
  deadline integer not null,
  created_at integer not null,
  started_at integer,
  ended_at integer,
  end_reason text
) strict;
create unique index ops_leases_one_active on ops_leases(task_id) where state = 'active';
create index ops_leases_worker on ops_leases(worker_id, state);
`,
};
