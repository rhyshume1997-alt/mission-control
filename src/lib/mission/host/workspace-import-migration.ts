/**
 * Conversations imported from the owner's Claude and ChatGPT exports. Kept apart from the workspace's own chats and their
 * search index, so ordinary Recall (which can reach cloud models) never sees them. Kept free of imports so db.ts can load it.
 */
export const importMigration = {
  name: "0021_workspace_imports.sql",
  sql: `
create table ws_imported (
  id text primary key,
  owner text not null references users(id),
  source text not null check (source in ('claude','chatgpt')),
  external_id text not null,
  title text not null,
  created_at integer,
  imported_at integer not null,
  message_count integer not null,
  transcript text not null,
  unique (owner, source, external_id)
) strict;
create index ws_imported_owner on ws_imported (owner, source, created_at desc);
create virtual table ws_imported_fts using fts5(content, ref unindexed, tokenize = 'porter unicode61');
`,
};
