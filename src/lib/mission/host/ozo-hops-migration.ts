/**
 * Ozo-led hand-offs, one hop at a time. A hop is Ozo's proposal to pass one tool's reply to another tool. It stores the
 * exact brief the owner sees and its digest; nothing is sent until the owner approves that proposal, and each approval
 * starts exactly one ordinary delegated execution. Kept free of imports so db.ts can load it.
 */
export const ozoHopsMigration = {
  name: "0035_ozo_hops.sql",
  sql: `
create table ws_hops (
  id text primary key,
  owner text not null references users(id),
  chat_id text not null references ws_chats(id) on delete cascade,
  source_execution text not null,
  origin text not null,
  hop_no integer not null check (hop_no between 1 and 3),
  to_tool text not null,
  brief text not null,
  digest text not null,
  state text not null check (state in ('proposed','approved','declined','superseded')),
  execution_id text,
  created_at integer not null,
  decided_at integer
) strict;
create index ws_hops_chat on ws_hops (owner, chat_id, created_at desc);
create index ws_hops_exec on ws_hops (execution_id);
`,
};
