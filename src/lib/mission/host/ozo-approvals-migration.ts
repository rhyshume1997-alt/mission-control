/**
 * Ozo approvals (0047). `ws_ozo_proposals` is the server's own record of each proposal Ozo made: who it was made for, in which chat, the project it
 * is for (by id), the executor, the kind of work, the action, the exact text and any forwarded content, the policy version and when it
 * was issued and expires. An approval carries only the proposal's id; nothing is read from the request. A proposal is used once. `ws_ozo_tasks`
 * holds the tasks an approved task proposal creates: a task is a note for the owner, and starting one never starts an executor.
 * Additive: no existing row is changed. Kept free of imports so db.ts can load it.
 */
export const ozoApprovalsMigration = {
  name: "0047_ozo_approvals.sql",
  sql: `
create table ws_ozo_proposals (
  id text primary key,
  owner text not null references users(id),
  chat_id text not null references ws_chats(id) on delete cascade,
  project_id text references ws_projects(id) on delete set null,
  project_name text not null,
  repo text,
  profile text not null check (profile in ('read_only','research','develop')),
  creative_only integer not null default 0,
  executor text not null,
  work_kind text not null,
  action text not null check (action in ('send','forward_last','create_task')),
  text_sent text not null,
  forwarded_execution_id text,
  forwarded_content text,
  original text not null,
  context_reply_id text,
  context_project text,
  context_tool text,
  policy_version text not null,
  issued_at integer not null,
  expires_at integer not null,
  state text not null check (state in ('open','used','failed')),
  result text,
  used_at integer
) strict;
create index ws_ozo_proposals_chat on ws_ozo_proposals (owner, chat_id, issued_at desc);

create table ws_ozo_tasks (
  id text primary key,
  owner text not null references users(id),
  chat_id text not null references ws_chats(id) on delete cascade,
  project_id text references ws_projects(id) on delete set null,
  executor text not null,
  work_kind text not null,
  text text not null,
  proposal_id text not null,
  state text not null check (state in ('open','done')),
  created_at integer not null
) strict;
create index ws_ozo_tasks_chat on ws_ozo_tasks (owner, chat_id, created_at desc);
`,
};
