/**
 * Ozo chat (additive): a chat between the owner and one AI. The owner's messages are kept here; each AI turn is an Ozo Ask
 * (`ozo_asks` and its items, unchanged), so the desktop worker answers it exactly as it answers an Ask, with no tools. A turn
 * row only links a chat to the Ask that carries it. Kept free of imports so db.ts can load it.
 */
export const ozoChatMigration = {
  name: "0050_ozo_talk.sql",
  sql: `
create table ozo_talks (
  id text primary key,
  operator text not null,
  tool text not null check (tool in ('claude_code','codex','gemini','grok')),
  created_at integer not null,
  updated_at integer not null
);
create index ozo_talks_operator on ozo_talks(operator, tool, updated_at);
create table ozo_talk_messages (
  id text primary key,
  chat_id text not null references ozo_talks(id) on delete cascade,
  text text not null,
  created_at integer not null
);
create index ozo_talk_messages_chat on ozo_talk_messages(chat_id, created_at);
create table ozo_talk_turns (
  ask_id text primary key references ozo_asks(id) on delete cascade,
  chat_id text not null references ozo_talks(id) on delete cascade,
  message_id text references ozo_talk_messages(id) on delete cascade,
  mode text not null check (mode in ('reply','others')),
  created_at integer not null
);
create index ozo_talk_turns_chat on ozo_talk_turns(chat_id, created_at);
`,
};
