# v0.8 Business intelligence and integrations

Binding specification: `planning/BUSINESS-INTELLIGENCE-V0.8.md`.

## What exists

- Six workspaces (RDH Coaching, Build AI Here, Tolra ERP, JNR Engineering, Marpet Fabrications, Client websites), up to twelve. Data is keyed per workspace.
- Eleven declared integration adapters: GitHub, Vercel, n8n, Supabase, website uptime, Google Workspace, Microsoft 365, email, calendars, analytics, project management. Each names its documented API, official authentication method and read-only scopes.
- **No network client exists in this release.** The business module contains no code that can contact a service, so nothing can leak, be redirected (SSRF) or be mutated whatever is configured. A "plan" states the documented read request and that it was not sent.
- Per workspace and adapter, everything starts disabled. Enabling requires choosing read scopes from the adapter's list and turns on a labelled **fixture** feed only. The status never reads "connected".
- Interfaces: repositories and pull requests, CI and deployment health, website availability, automation history, failed workflows, task queue, deadlines, revenue, client progress, sales pipeline, and a performance summary. Each appears only when an enabled integration supplies it; otherwise it says unavailable. Stale feeds (over 36 hours) are labelled and not counted.
- Audit trail of every enable, disable, scope refusal, planned or refused action and transfer decision (bounded to 5,000 rows, no payload content).
- Separation: credentials never transfer; client-confidential and financial data cross a workspace boundary only with the exact typed confirmation; unknown kinds are treated as sensitive. The transfer check moves nothing and records the decision.
- Refused and audited always: send email, modify repository, deploy, execute workflow, write calendar, write data, create account.

## Not done, by design

Real accounts, real data, any outbound call, and any write. Fixtures are synthetic and not derived from any real client or business. Replacing a fixture feed with a real read-only adapter needs a separate owner commissioning decision and a network client that goes through the private-address and allow-list controls reviewed in v0.9.
