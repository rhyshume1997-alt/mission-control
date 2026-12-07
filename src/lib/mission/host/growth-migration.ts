/**
 * Digital Growth Studio tables (migration 0032). Additive. Every row belongs to one business workspace, and every query in
 * growth-store.ts filters by that workspace, so one business never sees another's enquiries, clients or sites.
 * Enquiries are client data: nothing here is ever written to a log, an audit detail or a model prompt.
 */
export const growthMigration = {
  name: "0032_growth_studio.sql",
  sql: `
create table growth_credentials (
  id text primary key,
  workspace_id text not null references business_workspaces(id),
  kind text not null check (kind in ('enquiry_intake', 'audit_runner')),
  name text not null,
  salt text not null,
  secret_hash text not null,
  created_at integer not null,
  created_by text not null,
  revoked_at integer,
  last_used integer
) strict;
create index growth_credentials_ws on growth_credentials(workspace_id, kind);
create table growth_clients (
  id text primary key,
  workspace_id text not null references business_workspaces(id),
  name text not null,
  website text not null default '',
  notes text not null default '',
  created_at integer not null,
  archived integer not null default 0
) strict;
create index growth_clients_ws on growth_clients(workspace_id);
create table growth_enquiries (
  id text primary key,
  workspace_id text not null references business_workspaces(id),
  lead_id text not null,
  ref text not null default '',
  name text not null,
  email text not null,
  business text not null default '',
  website text not null default '',
  website_host text not null default '',
  message text not null,
  budget_band text not null,
  service_interest text not null,
  urgency text not null check (urgency in ('high', 'medium', 'low')),
  fit_score integer not null,
  fit_band text not null check (fit_band in ('strong', 'possible', 'weak')),
  fit_reasons text not null,
  warnings text not null,
  synthetic integer not null default 0,
  status text not null check (status in ('new', 'contacted', 'qualified', 'proposal', 'won', 'lost', 'not_a_fit')),
  follow_up_on text,
  client_id text references growth_clients(id),
  notes text not null default '',
  received_at integer not null,
  updated_at integer not null,
  updated_by text not null,
  credential_id text,
  unique (workspace_id, lead_id)
) strict;
create index growth_enquiries_ws on growth_enquiries(workspace_id, status, received_at);
create table growth_sites (
  id text primary key,
  workspace_id text not null references business_workspaces(id),
  client_id text references growth_clients(id),
  label text not null,
  url text not null,
  kuma_monitor text not null default '',
  created_at integer not null,
  archived integer not null default 0,
  unique (workspace_id, url)
) strict;
create table growth_audits (
  id text primary key,
  site_id text not null references growth_sites(id),
  workspace_id text not null references business_workspaces(id),
  url text not null,
  state text not null check (state in ('queued', 'running', 'done', 'failed', 'cancelled')),
  requested_at integer not null,
  requested_by text not null,
  claimed_at integer,
  finished_at integer,
  runner_id text,
  summary text,
  failure text
) strict;
create index growth_audits_site on growth_audits(site_id, requested_at);
create index growth_audits_state on growth_audits(state, requested_at);
create table growth_research (
  id text primary key,
  workspace_id text not null references business_workspaces(id),
  kind text not null check (kind in ('prospect', 'competitor')),
  subject text not null,
  task_id text not null,
  requested_at integer not null,
  requested_by text not null
) strict;
create index growth_research_ws on growth_research(workspace_id, requested_at);
`,
};
