# v0.9 security review

Scope: every API route, every execution adapter, local and remote access. Method: reading the code, searching for dangerous primitives, and an executable permission matrix (`src/lib/mission/host/endpoint-review.test.ts`, 100+ probes).

## API permission boundaries

Every route is one of: public (`GET /health`, login), signed-in (state, fleet), collector-only (telemetry, heartbeat), or operator-only (everything under admin, ai, agents, business, resilience, collector management). The matrix test asserts that anonymous callers, viewers and collector tokens never receive a 2xx or a cookie from an operator-only route, that an operator without the custom request header is refused on every mutation, that sessions are not accepted on collector routes, that a revoked collector token is refused, that an expired session stops being an operator, and that unknown routes return 404. Viewers and collectors receive 404, not 403, on operator-only modules so their existence is not disclosed.

## Execution adapters

| Concern | Finding |
| --- | --- |
| Command injection | No `child_process`, `exec`, `spawn` or shell invocation exists anywhere in `src/`. Agents run only the offline fixture adapter. The declared claude_code, codex, n8n and generic_http adapters refuse to execute. |
| SSRF | The only outbound code is the local AI transport (`ai-transport.ts`): IPv4 literals in private ranges only, redirects refused, identity encoding only, response size capped, peer address re-checked per request. Business integrations contain no network client. Agent policy admits only exact, approved, private `http://a.b.c.d:port` destinations; hostnames, metadata addresses, userinfo and look-alikes are denied (tested). |
| Path traversal | Server-generated ids (`bk-` + 12 hex, `inc-` + 10 hex, `t-` ids) are validated by route patterns before they reach a path. Backup files are written under the data directory with mode 0600 and names derived only from the id. Agent filesystem requests must stay inside the agent's own `workspaces/<id>` prefix; traversal, encodings and absolute forms are denied (tested). |
| Privilege escalation | Agents receive only the read and draft tools their template names; forbidden capabilities can never be granted; delegation is bounded, acyclic and approval-gated; budgets are enforced by a table constraint; recommendations never authorise execution (re-validated at dispatch). |
| Data leakage | Untrusted runtime and model output is stored as inert text and not echoed into policy. Handovers refuse credential patterns. Backup passphrases are never stored or logged. Audit detail never holds payloads. Business data is keyed by workspace and the transfer rules refuse credentials outright. |
| Prompt injection | Task text, titles and reports cannot alter a policy: the engine reads structured requests only (tested with injected instructions). |

## Findings and status

- No critical or high finding. 
- Hardening made in v0.9: encrypted backups with authenticated encryption; backup verification that detects tampering; restore rehearsal that cannot modify the live database; free-space checks before backups and vacuum; typed confirmation for backup deletion and vacuum; id generation that cannot produce path-unsafe ids.
- Accepted limits (recorded): login rate limiting is process-wide and resets on restart (documented in SECURITY.md); a single trusted operator role; session cookies depend on the HTTPS origin being configured; the audit log is capped at 5,000 rows and is a visibility aid, not tamper-evident storage; the application has not been penetration tested by an independent party.

## Local and remote access

Mission Control is designed for a private network only. `docs/RECOVERY-V0.9.md` contains the Tailscale design, which keeps the service bound to a private interface and never exposes it publicly. No network configuration is changed by this software.
