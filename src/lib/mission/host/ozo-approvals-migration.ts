/**
 * Ozo approvals (0047). `ws_ozo_proposals` is the server's own record of each proposal Ozo made: who it was made for, in which chat, the project it
 * is for (by id), the executor, the kind of work, the action, the exact text and any forwarded content, the policy version and when it
 * was issued and expires. An approval carries only the proposal's id; nothing is read from the request. A proposal moves one way:
 * open, claimed (the one atomic claim), then completed, failed or uncertain (the work may or may not exist; it is never retried). `ws_ozo_tasks` holds the
 * personal notes an approved note proposal creates: a note never starts an executor. `ws_ozo_clarifications` records each question Ozo asked, with the
 * valid options, so a pick is checked against the record and not against wording. Additive: no existing row is changed (ws_executions gains one nullable column, null for every earlier row, and old code ignores it and the three new tables).
 * Kept free of imports so db.ts can load it.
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
  operation text not null check (operation in ('delegate','note')),
  source text not null check (source in ('route','form')),
  executor text,
  work_kind text,
  action text not null check (action in ('send','forward_last','create_task')),
  text_sent text not null,
  forwarded_execution_id text,
  forwarded_content text,
  original text not null,
  forced text,
  context_reply_id text,
  context_project text,
  context_tool text,
  context_work_kind text,
  policy_version text not null,
  issued_at integer not null,
  expires_at integer not null,
  integrity text not null,
  state text not null check (state in ('open','claimed','completed','failed','uncertain')),
  result text,
  execution_id text,
  claimed_at integer,
  finished_at integer
) strict;
create index ws_ozo_proposals_chat on ws_ozo_proposals (owner, chat_id, issued_at desc);
create index ws_ozo_proposals_execution on ws_ozo_proposals (owner, execution_id);

create table ws_ozo_tasks (
  id text primary key,
  owner text not null references users(id),
  chat_id text not null references ws_chats(id) on delete cascade,
  project_id text references ws_projects(id) on delete set null,
  executor text,
  work_kind text,
  text text not null,
  proposal_id text not null,
  state text not null check (state in ('open','done')),
  created_at integer not null
) strict;
create index ws_ozo_tasks_chat on ws_ozo_tasks (owner, chat_id, created_at desc);

-- The durable link from an approval to the work it started: the execution row carries the approval's id, written in the same statement that creates the row.
-- Recovery after a crash reads this column, never the approval's own state, to learn whether the work exists. At most one execution can carry one approval.
alter table ws_executions add column ozo_proposal text;
create unique index ws_executions_ozo_proposal on ws_executions (ozo_proposal) where ozo_proposal is not null;

create table ws_ozo_clarifications (
  id text primary key,
  owner text not null references users(id),
  chat_id text not null references ws_chats(id) on delete cascade,
  original text not null,
  missing text not null check (missing in ('executor','project','deliverable')),
  options text not null,
  context_reply_id text,
  context_project text,
  context_tool text,
  context_work_kind text,
  issued_at integer not null,
  expires_at integer not null,
  state text not null check (state in ('open','used'))
) strict;
`,
};
