/**
 * Creative hand-offs (0042). `ws_creative` holds each proposal for work in the owner's video project, with the exact brief,
 * a digest of it and what the owner decided; a proposal waits for an explicit approval, and an approved one may wait in a
 * queue while a render is running on the computer. `ws_executions` gains a flag so the chat can say the work was creative
 * work and not development of a repository. No existing row is changed. Kept free of imports so db.ts can load it.
 */
export const ozoCreativeMigration = {
  name: "0042_ozo_creative.sql",
  sql: `
alter table ws_executions add column creative integer not null default 0;
create table ws_creative (
  id text primary key,
  owner text not null,
  email text not null,
  chat_id text not null,
  request text not null,
  brief text not null,
  digest text not null,
  renders integer not null default 0,
  state text not null check (state in ('proposed','queued','started','declined','superseded','failed')),
  execution_id text,
  note text not null default '',
  created_at integer not null,
  decided_at integer
);
create index ws_creative_chat on ws_creative (owner, chat_id, state);
`,
};
