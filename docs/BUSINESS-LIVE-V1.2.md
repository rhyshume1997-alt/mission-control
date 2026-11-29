# v1.2 Connected business intelligence (read-only)

Real, read-only integrations. **Every one is off until you place a credential, connect it and approve it, per workspace.** Development and CI use a local double of the network client; no real account has been contacted by this build. This supersedes the v0.8 statement that no network client exists; that remains true for the fixture feeds.

## Integrations, in priority order
| Integration | Documented API | What it reads | Credential |
| --- | --- | --- | --- |
| GitHub | REST (`api.github.com`) | open pull requests, check state of the default branch, recent Actions runs, last push | fine-grained token: Metadata, Pull requests, Checks, Actions, read only, limited to listed repositories (at most 5) |
| Vercel | REST (`api.vercel.com`) | latest deployment per project and its state | team-scoped token, read |
| Website availability | plain HTTPS GET to sites you name (at most 5) | status, response time, certificate days left | none |
| n8n | public API of your own instance | recent executions (failures), workflow names | API key from your instance |
| Supabase | Management API (`api.supabase.com`) | project health status | personal access token (acts as your account: use one made only for this) |
| Google Workspace | Calendar API, OAuth refresh | upcoming events as deadlines (titles withheld unless you opt in) | OAuth client plus refresh token, `calendar.readonly` |
| Microsoft 365 | Graph, OAuth refresh | upcoming calendar entries as deadlines | app registration, delegated `Calendars.Read`, refresh token |

Email content is never read. Analytics and project tools are not implemented.

## Controls (all must be satisfied)
1. Host switch `MC_BUSINESS_LIVE=1` (default off, forced off in preview and simulation).
2. The integration is enabled for the workspace with read scopes chosen from its catalogue entry; a request whose scope you did not grant is never made.
3. A credential file `<MC_INTEGRATION_SECRET_DIR>/<workspace>.<integration>` (default `data/integration-secrets/`), mode 0600, at most 4 KB. It is never accepted through the API, stored in the database, logged or returned. Files readable by other users are refused.
4. **Connect** records settings only (validated strictly; unknown keys refused). **Approve** needs you to type `CONNECT <integration> <workspace>`.
5. **Refresh** is owner-initiated only (nothing runs in the background), at most once a minute per integration, at most 20 requests (fewer for most), 30 seconds in total.

## Network controls
One client for all of it: GET only (plus the documented OAuth token refresh), https only (plain http only to a private address literal for your own n8n), exact vendor hostnames, default port only, no credentials in URLs, no redirects, no cookies, JSON only, identity encoding, 1 MiB per response, 8 s per request. Link-local and cloud-metadata addresses, the unspecified address and multicast are refused under every rule. Vendor hosts and public-site probes must resolve to public addresses; the connection is made to the address that was validated, so a rebinding answer cannot redirect it. Vendor error bodies are never surfaced.

## Data handling
Rows are normalised and bounded, control characters removed, and stored as per-workspace snapshots with their fetch time. A failed refresh keeps the last good snapshot with its true age; feeds older than 36 hours are labelled stale and not counted. Disconnecting deletes the snapshots. Live figures are labelled live, fixtures labelled fixture; the two are never mixed under one label. Another workspace can neither read nor borrow a connection or credential.

## Audit
Every request is recorded (workspace, integration, who, host and path, status or failure code). No query string, token or payload is recorded.

## Interfaces
Repository and pull request status, CI summaries, deployment status, website availability, automation execution history and failure reports, calendar deadlines, Supabase health, performance summary. Revenue, pipeline and client progress remain fixtures until a source exists.

## Commissioning
Capability `business-live` lists four prerequisites (least-privilege credential, file placement, scope and host acceptance, a first refresh reviewed against the vendor's own dashboard).
