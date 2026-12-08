/**
 * Ozo's progress updates and morning briefing. Three small tables, all additive:
 * - ozo_notices: one row per update already posted to the inbox, so a state change is posted once and never repeated.
 *   `link` is where the inbox item points (the conversation).
 * - ozo_briefings: one stored briefing per local day, with the evidence it was built from and its plain-text form.
 * - ozo_briefing_settings: the owner's chosen time (default 07:30 Europe/London) and the moment updates started being watched.
 * Kept free of imports so db.ts can load it.
 */
export const ozoUpdatesMigration = {
  name: "0038_ozo_updates.sql",
  sql: `
create table ozo_notices (
  subject text primary key,
  kind text not null check (kind in ('finished','failed','needs_decision','waiting','still_running','briefing')),
  link text,
  at integer not null,
  posted_at integer not null
) strict;
create index ozo_notices_posted on ozo_notices (posted_at);
create table ozo_briefings (
  day text primary key,
  generated_at integer not null,
  since integer not null,
  body text not null,
  text text not null
) strict;
create table ozo_briefing_settings (
  id integer primary key check (id = 1),
  time text not null,
  timezone text not null,
  enabled integer not null check (enabled in (0, 1)),
  baseline_at integer,
  updated_at integer not null
) strict;
`,
};
