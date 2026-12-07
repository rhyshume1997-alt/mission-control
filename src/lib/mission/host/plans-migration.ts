/**
 * Agent plans and per-agent parallel steps. Both migrations only add tables; nothing existing changes. Kept free of
 * imports so db.ts can load it.
 */

/**
 * How many delegated desktop-worker steps one agent may have running at once (1 or 2). An agent with no row keeps the
 * old rule of one at a time. Conversations and in-process runs are always one at a time per agent, whatever this says.
 */
export const agentParallelMigration = {
  name: "0025_agent_parallel.sql",
  sql: `
create table agent_parallel (
  agent_id text primary key references agents(id),
  worker_steps integer not null check (worker_steps between 1 and 2),
  updated_at integer not null,
  updated_by text not null
) strict;
`,
};

/**
 * A plan Ozo proposes for a chat: which agents take each part of the owner's request, in what order, and how many run
 * at once. Nothing runs until the owner approves the exact plan (its digest). Each approved step becomes an ordinary
 * delegated execution with an independent reviewer.
 */
export const planMigration = {
  name: "0026_workspace_plans.sql",
  sql: `
create table ws_plans (
  id text primary key,
  owner text not null references users(id),
  chat_id text not null references ws_chats(id) on delete cascade,
  objective text not null,
  state text not null check (state in ('proposed','running','finished','cancelled','discarded')),
  max_parallel integer not null check (max_parallel between 1 and 2),
  digest text not null,
  notes text not null,
  approved_by text,
  approved_at integer,
  created_at integer not null,
  updated_at integer not null
) strict;
create index ws_plans_chat on ws_plans (owner, chat_id, created_at desc);
create index ws_plans_state on ws_plans (state);
create table ws_plan_steps (
  plan_id text not null references ws_plans(id) on delete cascade,
  idx integer not null check (idx between 0 and 3),
  objective text not null,
  author text not null,
  reviewer text not null,
  profile text not null check (profile in ('read_only','research','develop')),
  repo text,
  after text not null,
  reasons text not null,
  state text not null check (state in ('waiting','running','done','skipped','stopped')),
  execution_id text,
  outcome text not null default '',
  primary key (plan_id, idx)
) strict;
`,
};

/**
 * A plan part links to at most one execution, and an execution to at most one part. Dispatch claims the part and creates
 * its chain in one transaction; these triggers are the database's own guarantee behind that for every link made or
 * changed from now on. Links already in a database are kept exactly as they are, duplicates included: a unique index
 * would refuse to build over them and stop the host from starting (found in the RC3 review). The index is not unique,
 * so it only speeds up the lookups the triggers and the plan stop make.
 */
export const planDispatchMigration = {
  name: "0027_plan_dispatch.sql",
  sql: `
create index ws_plan_steps_execution on ws_plan_steps (execution_id) where execution_id is not null;
create trigger ws_plan_steps_execution_insert before insert on ws_plan_steps
when new.execution_id is not null and exists (select 1 from ws_plan_steps where execution_id = new.execution_id)
begin
  select raise(abort, 'UNIQUE constraint failed: ws_plan_steps.execution_id (a new link)');
end;
create trigger ws_plan_steps_execution_update before update of execution_id on ws_plan_steps
when new.execution_id is not null and new.execution_id is not old.execution_id
  and exists (select 1 from ws_plan_steps where execution_id = new.execution_id and not (plan_id = new.plan_id and idx = new.idx))
begin
  select raise(abort, 'UNIQUE constraint failed: ws_plan_steps.execution_id (a changed link)');
end;
`,
};
