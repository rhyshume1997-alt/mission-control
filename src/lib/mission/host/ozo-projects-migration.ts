/**
 * Ozo project conversations (0037). `ws_handoffs` records, for each hand-off to a tool, the exact project context that
 * went with it and what was said about the session. `ws_project_sessions` keeps the real session id the desktop worker
 * reported for a tool in a project. No existing row is changed. Kept free of imports so db.ts can load it.
 */
export const ozoProjectsMigration = {
  name: "0037_ozo_projects.sql",
  sql: `
create table ws_handoffs (
  execution_id text primary key,
  owner text not null references users(id),
  chat_id text not null references ws_chats(id) on delete cascade,
  project_id text references ws_projects(id) on delete set null,
  tool text not null,
  kind text not null,
  context text not null,
  context_note text not null,
  session_note text not null,
  prior_session text,
  created_at integer not null
) strict;
create index ws_handoffs_chat on ws_handoffs (owner, chat_id, created_at desc);

create table ws_project_sessions (
  owner text not null references users(id),
  project_id text not null references ws_projects(id) on delete cascade,
  tool text not null,
  session_id text not null,
  execution_id text not null,
  updated_at integer not null,
  primary key (project_id, tool)
) strict;

create table ws_manual (
  id text primary key,
  owner text not null references users(id),
  chat_id text not null references ws_chats(id) on delete cascade,
  project_id text references ws_projects(id) on delete set null,
  target text not null check (target in ('muse','chatgpt_image')),
  prompt text not null,
  state text not null check (state in ('prepared','returned')),
  result_text text,
  image blob,
  image_type text,
  image_name text,
  message_id text,
  created_at integer not null,
  returned_at integer
) strict;
create index ws_manual_chat on ws_manual (owner, chat_id, created_at desc);
`,
};
