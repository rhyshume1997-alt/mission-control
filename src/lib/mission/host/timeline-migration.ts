/**
 * Time machine and Mission Log (additive, indexes only). The timeline stores nothing: each index makes one bounded range
 * read over an existing record cheap. Without them a range query would scan the whole table. Each is justified by a probe in
 * src/lib/mission/timeline/sources.ts. Cost: a few bytes per row on tables that are already capped.
 * Number 0048: 0043 to 0047 are taken on this branch line; another branch may claim the same number, and the names differ.
 */
export const timelineMigration = {
  name: "0048_timeline_indexes.sql",
  sql: `
    create index if not exists timeline_audit_at on audit_log(at);
    create index if not exists timeline_tasks_created on agent_tasks(created_at);
    create index if not exists timeline_tasks_started on agent_tasks(started_at) where started_at is not null;
    create index if not exists timeline_tasks_finished on agent_tasks(finished_at) where finished_at is not null;
    create index if not exists timeline_approvals_created on agent_approvals(created_at);
    create index if not exists timeline_approvals_decided on agent_approvals(decided_at) where decided_at is not null;
    create index if not exists timeline_reviews_created on agent_reviews(created_at);
    create index if not exists timeline_reviews_updated on agent_reviews(updated_at);
    create index if not exists timeline_leases_created on worker_leases(created_at);
    create index if not exists timeline_leases_ended on worker_leases(ended_at) where ended_at is not null;
    create index if not exists timeline_executions_created on ws_executions(created_at);
    create index if not exists timeline_executions_updated on ws_executions(updated_at);
    create index if not exists timeline_business_at on business_audit(at);
    create index if not exists timeline_outages_ended on network_outages(ended) where ended is not null;
    create index if not exists timeline_backups_at on resilience_backups(at);
    create index if not exists timeline_backups_verified on resilience_backups(verified_at) where verified_at is not null;
    create index if not exists timeline_backups_rehearsed on resilience_backups(rehearsed_at) where rehearsed_at is not null;
    create index if not exists timeline_incidents_opened on resilience_incidents(opened_at);
    create index if not exists timeline_incident_events_at on resilience_incident_events(at);
    create index if not exists timeline_sys_first on sys_incidents(first_seen);
    create index if not exists timeline_sys_resolved on sys_incidents(resolved_at) where resolved_at is not null;
    create index if not exists timeline_sys_events_at on sys_incident_events(at);
    create index if not exists timeline_commissioning_at on commissioning_events(at);
    create index if not exists timeline_platform_observed on platform_events(observed_at);
  `,
};
