/** Independent review chains (agents v1.7). Kept free of imports so the migration list can load it without a cycle. */
export const reviewMigration = {
  name: "0017_reviews.sql",
  sql: `
create table agent_reviews (
  id text primary key,
  root_task_id text not null,
  current_task_id text not null,
  phase text not null check (phase in ('author','review')),
  revisions integer not null default 0,
  max_revisions integer not null check (max_revisions between 0 and 2),
  author_route text not null,
  reviewer_route text,
  brief text not null,
  last_author_output text not null default '',
  state text not null check (state in ('in_progress','accepted','awaiting_owner','owner_accepted','owner_rejected')),
  state_note text not null default '',
  last_verdict text,
  history text not null default '[]',
  created_by text not null,
  created_at integer not null,
  updated_at integer not null
) strict;
create index agent_reviews_current on agent_reviews(current_task_id);
`,
};
