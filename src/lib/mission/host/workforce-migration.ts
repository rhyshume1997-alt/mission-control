/**
 * The AI workforce completion records (directive section 3; additive, kept free of imports like the other migration modules).
 *
 * - `ws_plan_steps.selection`: how a part's pair was chosen: Ozo's score with its parts, runners-up and exclusions, or
 *   the owner's own choice and reason. For the record and the plan card; not part of what a tool receives.
 * - `ws_plan_steps.output_artefact`: the artefact a part's accepted output was saved as (the handover to later parts).
 * - `ws_plans.result_*`: the owner's decision on the plan's result as a whole, once it has finished.
 * - `agent_chain_holds`: an owner's pause on a delegated chain. Its next step is not handed to a worker while the hold is
 *   on; a step already running is not frozen.
 */
export const workforceMigration = {
  name: "0035_workforce_completion.sql",
  sql: `
alter table ws_plan_steps add column selection text;
alter table ws_plan_steps add column output_artefact text;
alter table ws_plans add column result_decision text check (result_decision in ('accepted','rejected'));
alter table ws_plans add column result_note text;
alter table ws_plans add column result_by text;
alter table ws_plans add column result_at integer;
create table agent_chain_holds (
  root_task_id text primary key,
  held_by text not null,
  held_at integer not null
) strict;
`,
};
