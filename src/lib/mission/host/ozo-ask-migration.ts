/**
 * Ozo Ask (additive): the owner's questions and each AI's answer. An item holds a tool name, a role and the exact text sent;
 * there is no column for a repository, a path, a profile or an access level, because an Ask item cannot carry any. Kept free
 * of imports so db.ts can load it. Number 0049: 0048 is the timeline on this line; another branch may claim the same number,
 * and the names differ.
 */
export const ozoAskMigration = {
  name: "0049_ozo_ask.sql",
  sql: `
create table ozo_asks (
  id text primary key,
  operator text not null,
  question text not null,
  kind text not null check (kind in ('writing','website','research')),
  url text,
  page_text text,
  page_note text,
  state text not null check (state in ('preparing','running','done','failed','stopped')),
  summary text,
  note text,
  created_at integer not null,
  finished_at integer
);
create index ozo_asks_operator on ozo_asks(operator, created_at);
create table ozo_ask_items (
  id text primary key,
  ask_id text not null references ozo_asks(id) on delete cascade,
  stage integer not null check (stage between 0 and 3),
  tool text not null check (tool in ('claude_code','codex','gemini','grok')),
  role text not null check (role in ('answer','check','final','summary')),
  prompt text,
  state text not null check (state in ('waiting','queued','claimed','done','failed','stopped')),
  answer text,
  error text,
  worker_id text,
  queued_at integer,
  claimed_at integer,
  finished_at integer
);
create index ozo_ask_items_queue on ozo_ask_items(state, queued_at);
create index ozo_ask_items_ask on ozo_ask_items(ask_id, stage);
`,
};
