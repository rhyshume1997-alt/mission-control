/** Workspace executions: a chat linked to a delegated desktop-worker chain. Kept free of imports so db.ts can load it. */
export const executionMigration = {
  name: "0019_workspace_executions.sql",
  sql: `
create table ws_executions (
  id text primary key,
  owner text not null references users(id),
  chat_id text not null references ws_chats(id) on delete cascade,
  reply_id text,
  root_task_id text not null unique,
  objective text not null,
  project text not null,
  repo text,
  profile text not null check (profile in ('read_only','develop')),
  author text not null,
  reviewer text not null,
  state text not null check (state in ('running','delivered','stopped')),
  created_at integer not null,
  updated_at integer not null
) strict;
create index ws_executions_chat on ws_executions (owner, chat_id, created_at desc);
create index ws_executions_state on ws_executions (state);
`,
};
