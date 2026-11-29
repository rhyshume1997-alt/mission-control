# v0.8 Business Intelligence and Integrations: binding specification

Source: the owner's master directive. Everything here is fixture-backed until real integrations are separately approved.

## Scope

1. **Workspaces.** Independently configurable business workspaces: RDH Coaching, Build AI Here, Tolra ERP, JNR Engineering, Marpet Fabrications, Client websites (freelance websites and automation). The workspace ids match the existing local records.
2. **Integration adapters (declared, no network code).** GitHub, Vercel, n8n, Supabase, website uptime, Google Workspace, Microsoft 365, email, calendars, analytics, project management. Each declares its documented API, official authentication method, read scopes, and the write actions it can never perform here. **No network client exists in this release**, so nothing can be contacted, whatever is configured. A "plan" describes the documented read request that would be made and states it was not sent.
3. **Individually enabled and permission scoped.** Per workspace and adapter: disabled by default; enabling selects read scopes from the adapter's declared list. Enabling in this release only turns on that adapter's labelled fixture feed. Status never reads "connected".
4. **Interfaces** (fixture feed, per workspace, shown only when a supplying adapter is enabled): repositories and pull requests, CI and deployment health, website availability, automation execution history, failed workflow monitor, business task queue, project deadlines, revenue tracking, client project progress, performance summary, sales pipeline.
5. **Audit trail.** Every enable, disable, scope change, planned or refused external action and cross-workspace transfer decision is recorded with workspace, adapter, actor, outcome and time. The trail is bounded and read-only.
6. **Data separation.** Records are keyed by workspace and never returned for another. A transfer decision function classifies data (public, business internal, client confidential, financial, credential). Credentials never move. Client-confidential and financial data move only with an owner-typed confirmation naming the data, source and destination. Same-workspace use is always allowed.
7. **No external actions.** Sending email, modifying repositories, deploying, executing workflows and writing calendars are refused and audited. Real accounts are never connected.

## Acceptance

- Migration 0009 additive; every adapter disabled on a fresh database; viewers, collectors and anonymous callers get 404.
- A workspace's data is unreachable unless a supplying adapter is enabled for that workspace, and never leaks across workspaces (tested).
- Every refusal and decision is audited; the audit trail contains no payload content.
- Fixture data is labelled in the interface and never presented as real; stale or missing evidence is shown as such, never as an all-clear.
- Three-viewport browser smoke, migration rehearsal from v0.7, full CI.
