/**
 * Release candidate 3 safety records (additive; kept free of imports so the migration list can load it without a cycle).
 *
 * - `worker_leases.started_at`: when Mission Control allowed the lease's tool to start (`jobs/start`). Checkpoints and
 *   results need it. Leases already active at the upgrade were handed out before the start check existed: they count as
 *   started so work in progress can finish (a drain), while every new claim needs a worker that performs the check.
 * - `ws_plan_steps.approved`: for a part of an approved plan, the agent, project and digest of what the owner approved.
 *   Each part is dispatched with exactly that and refused if it would now resolve differently.
 * - `agent_budget_holds`: after a step overruns its token reservation, the steps that were running on that budget at that
 *   moment. Nothing new starts on the budget until each of them has settled.
 */
/** The worker part on its own, for stores and tests that hold only the worker tables. */
export const workerStartSql = `
alter table worker_leases add column started_at integer;
update worker_leases set started_at = created_at where state = 'active';
`;
export const rc3Migration = {
  name: "0030_start_check_and_holds.sql",
  sql: `${workerStartSql}
alter table ws_plan_steps add column approved text;
create table agent_budget_holds (
  budget_id text not null,
  task_id text not null,
  attempt integer not null,
  since integer not null,
  reason text not null,
  primary key (budget_id, task_id)
) strict;
`,
};
