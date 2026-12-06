/** The AI workspace: chats, projects, memory, spending, missions, tools and artefacts. Kept free of imports so db.ts can load it. */
export { executionMigration, executionResearchMigration } from "./workspace-execution-migration.ts";
export { importMigration, memorySharingMigration } from "./workspace-import-migration.ts";
export const workspaceMigration = {
  name: "0018_workspace.sql",
  sql: `
create table ws_projects (
  id text primary key,
  owner text not null references users(id),
  name text not null,
  instructions text not null default '',
  cross_project integer not null default 0 check (cross_project in (0,1)),
  created_at integer not null,
  updated_at integer not null,
  archived_at integer
) strict;
create index ws_projects_owner on ws_projects (owner, updated_at desc);

create table ws_chats (
  id text primary key,
  owner text not null references users(id),
  title text not null,
  title_manual integer not null default 0 check (title_manual in (0,1)),
  project_id text references ws_projects(id) on delete set null,
  pinned integer not null default 0 check (pinned in (0,1)),
  archived integer not null default 0 check (archived in (0,1)),
  choice text not null default '{"kind":"auto"}',
  memory integer not null default 1 check (memory in (0,1)),
  local_only integer not null default 0 check (local_only in (0,1)),
  head_id text,
  summary text,
  summary_upto text,
  source text not null default 'native',
  source_key text,
  created_at integer not null,
  updated_at integer not null
) strict;
create index ws_chats_owner on ws_chats (owner, archived, updated_at desc);
create unique index ws_chats_import on ws_chats (owner, source, source_key) where source_key is not null;

create table ws_messages (
  id text primary key,
  chat_id text not null references ws_chats(id) on delete cascade,
  parent_id text,
  role text not null check (role in ('user','assistant')),
  content text not null,
  status text not null check (status in ('pending','streaming','complete','failed','cancelled','interrupted')),
  adapter text,
  model text,
  route_reason text,
  error text,
  input_tokens integer,
  output_tokens integer,
  cost_micro integer not null default 0,
  refs text not null default '[]',
  mission_id text,
  created_at integer not null,
  updated_at integer not null
) strict;
create index ws_messages_chat on ws_messages (chat_id, created_at);

create virtual table ws_fts using fts5(content, kind unindexed, ref unindexed, chat_id unindexed, project_id unindexed, tokenize = 'porter unicode61');

create table ws_memories (
  id text primary key,
  owner text not null references users(id),
  scope text not null check (scope in ('personal','project')),
  project_id text references ws_projects(id) on delete cascade,
  text text not null,
  source_chat text,
  source_message text,
  enabled integer not null default 1 check (enabled in (0,1)),
  created_at integer not null,
  updated_at integer not null
) strict;
create index ws_memories_owner on ws_memories (owner, scope, project_id);

create table ws_usage (
  id integer primary key,
  at integer not null,
  owner text not null,
  adapter text not null,
  model text not null,
  chat_id text,
  mission_id text,
  input_tokens integer not null,
  output_tokens integer not null,
  cost_micro integer not null,
  estimated integer not null check (estimated in (0,1))
) strict;
create index ws_usage_time on ws_usage (adapter, at);

create table ws_settings (
  owner text primary key references users(id),
  json text not null,
  updated_at integer not null
) strict;

create table ws_missions (
  id text primary key,
  owner text not null references users(id),
  chat_id text references ws_chats(id) on delete set null,
  project_id text references ws_projects(id) on delete set null,
  title text not null,
  objective text not null,
  state text not null check (state in ('queued','executing','blocked','failed','cancelled','completed')),
  plan text not null default '[]',
  budget_micro integer not null,
  spent_micro integer not null default 0,
  max_rounds integer not null,
  deadline_at integer not null,
  error text,
  result text,
  lease_owner text,
  lease_until integer,
  created_at integer not null,
  updated_at integer not null,
  finished_at integer
) strict;
create index ws_missions_owner on ws_missions (owner, state, updated_at desc);

create table ws_steps (
  id text primary key,
  mission_id text not null references ws_missions(id) on delete cascade,
  seq integer not null,
  agent text not null,
  adapter text not null,
  model text not null,
  role text not null,
  instruction text not null,
  depends_on text not null default '[]',
  state text not null check (state in ('queued','running','done','failed','skipped','cancelled')),
  output text not null default '',
  error text,
  attempts integer not null default 0,
  input_tokens integer,
  output_tokens integer,
  cost_micro integer not null default 0,
  started_at integer,
  finished_at integer
) strict;
create index ws_steps_mission on ws_steps (mission_id, seq);

create table ws_events (
  id integer primary key,
  mission_id text,
  chat_id text,
  at integer not null,
  kind text not null,
  detail text not null
) strict;
create index ws_events_mission on ws_events (mission_id, id);

create table ws_tool_calls (
  id text primary key,
  owner text not null,
  mission_id text,
  step_id text,
  chat_id text,
  message_id text,
  tool text not null,
  input text not null,
  ok integer not null check (ok in (0,1)),
  outcome text not null,
  at integer not null
) strict;
create index ws_tool_calls_mission on ws_tool_calls (mission_id, at);

create table ws_sources (
  id text primary key,
  tool_call_id text references ws_tool_calls(id) on delete cascade,
  mission_id text,
  message_id text,
  url text not null,
  title text not null,
  excerpt text not null default '',
  retrieved_at integer not null
) strict;
create index ws_sources_mission on ws_sources (mission_id);

create table ws_artefacts (
  id text primary key,
  owner text not null references users(id),
  project_id text references ws_projects(id) on delete set null,
  chat_id text references ws_chats(id) on delete set null,
  mission_id text references ws_missions(id) on delete set null,
  title text not null,
  kind text not null check (kind in ('markdown','text','json','code','csv')),
  content text not null,
  version integer not null,
  previous_id text,
  created_at integer not null
) strict;
create index ws_artefacts_owner on ws_artefacts (owner, created_at desc);
`,
};
