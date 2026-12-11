# Services and integrations

One model says whether a service is working, and every screen uses it: the Integrations page, the n8n centre and anything that later asks "is this connected?". The rules are code (`src/lib/mission/integrations/status.ts`) with a test for every transition. The browser never decides a state; the server computes it from evidence on every request (`GET /api/v1/integrations/overview`, operator only), and no request can suggest one.

## The five states

| State | Meaning | What puts it there |
|---|---|---|
| **Not configured** | Nothing is set up. | No address, key, collector or worker exists. |
| **Configured but unverified** | Set up, but nothing real has been seen. | Configured with no real attempt yet; or the only data is fixture or simulated; or it has never answered. |
| **Connected** | The provider itself answered and accepted our credential, recently. | A real, validated reply within the stale limit, but not every required capability check has passed recently. |
| **Operational** | Connected, and doing its job. | Real authentication fresh, and every required capability check (for n8n: read workflows, read executions) fresh and passing, and no reported problem. |
| **Degraded or unavailable** | Something is wrong, or we no longer know. | The latest attempt failed; or the last answer is older than the stale limit; or a required check failed; or the service reports a problem; or a reading is dated in the future. |

## Rules, in order

1. Not configured always wins when nothing is set up.
2. Fixture, simulated or absent evidence is Configured but unverified. It can never be Connected or Operational, however fresh it looks, and no evidence time is claimed from it.
3. A future-dated reading (more than five minutes ahead) means the clock cannot be trusted: Degraded.
4. If the most recent real attempt failed, Degraded, with the failure reason in plain English.
5. If the last real answer is older than the integration's stale limit, Degraded and marked stale. **Stale evidence is never Operational and never Connected.**
6. A problem the service reports about itself (for example Uptime Kuma monitors offline): Degraded.
7. A failed required check: Degraded, naming the check.
8. Fresh authentication but a required check not yet passed, or aged: Connected.
9. Fresh authentication and every required check fresh and passing: Operational.

Time only moves an integration down. Operational falls to Connected when a check ages and to Degraded when the authentication ages. Nothing becomes healthier by waiting, and only a new real, successful reading brings it back up.

**Connected needs real authentication.** A saved key, an address in a settings file or an open port is configuration, not contact. **Operational needs more than authentication**: the capability checks must succeed too.

A Degraded integration keeps the time it was last verified and shows why it is failing. If it was never verified, it says so.

## Stale limits

| Source | Evidence | Stale after |
|---|---|---|
| n8n | Read of workflows and executions with the read-only key. Re-read when a page asks and the last read is over 30 seconds old. | 5 minutes |
| Uptime Kuma | The Lenovo collector's report of Kuma's status page. | 3 minutes |
| Device collectors | The collector's heartbeat. | 3 minutes or three reporting intervals |
| Desktop workers | The worker's heartbeat. | 2 minutes |
| Business connections (GitHub, Vercel and so on) | The owner's last refresh. Refreshes are manual. | 24 hours |

## Fixtures and simulation

* A preview session or a simulation host marks every source simulated. Nothing is Connected or Operational there, and the page says so.
* Business integrations enabled with fixture data appear under "Demonstration data, not real", outside the status counts. They are never mixed with real connections.
* Demonstration approvals (from the platform simulation) are counted apart from real approvals waiting on agent tasks.
* Tests: `status.test.ts` (every transition and the simulated-never-real rule), `overview.test.ts`, `integrations-host.test.ts`.

## What the overview shows

Installed services with their state and last verification; approvals waiting; infrastructure health (Uptime Kuma monitors, device collectors, desktop workers); automation activity from n8n; and genuine worker activity (jobs running, recently finished). Where a source is not configured it says so; it never shows invented figures.

## Access

`GET /api/v1/integrations/overview` and `GET /api/v1/integrations/n8n` are operator only and GET only. Anyone else, signed in or not, gets the same `404 not_found` as the other operator routes. Any other method from the operator gets `405`. There is no migration: the overview reads existing tables.
