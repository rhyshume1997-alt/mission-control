# Mission Control v1.0 release candidate

## What this is
A private command centre for one trusted operator, built v0.1 to v1.0. **Every live capability is off by default.** The software has not been physically commissioned and must not be described as such: no real collector, runtime, account, integration or storage has been connected by this build process.

## Roadmap delivered
| Version | Delivered | Migration |
| --- | --- | --- |
| v0.5 | Hardware intelligence: epochs, rollups, gaps, coverage, bounded storage | 0005, 0006 |
| v0.6 | Local AI: private Ollama inspection, estimator, routing, gated actions, Ozo explanations | 0007 |
| v0.7 | Agents: registry, queue, scheduler, policy engine, transactional budgets, approvals, global stop, recovery, provider registry, routing corrections with dispatch-time revalidation, handovers, usage, evaluation, control room | 0008 |
| v0.8 | Business workspaces, eleven declared integrations (fixture only, no network client), scoped enablement, separation rules, audit trail | 0009 |
| v0.9 | Encrypted verified backups, restore rehearsal, maintenance, incidents, rotation, configuration check, endpoint permission matrix, security review, recovery designs | 0010 |
| v1.0 RC | Capability register, commissioning centre, readiness checklist, tablet controls, accessibility and consistency audit of every page, install packages, operating manual | 0011 |

## Validation (this branch)
- Mission test suite: 252 passing (libraries, host, migration rehearsals, endpoint permission matrix, negative tests for budgets, approvals, policy, recovery, corruption and tampering). Collector suite: 73 passing.
- Browser smoke at desktop (1920x1080), tablet (800x1280) and phone (390x844): hardware, network, local AI, agents, business, resilience, commissioning and tablet controls, plus an audit of 15 pages at all three sizes for landmarks, a single heading, accessible names and overflow. The audit found and fixed: a missing heading on unavailable modules, unnamed inputs, a missing main landmark on the tablet page, and a phone overflow on Docs.
- Lint, typecheck, production build, auth invariant and dependency audit run in CI (7 jobs).
- Installation archive builds, unpacks and passes its own SHA256SUMS check.

## Known limits (not defects)
- Only an offline fixture adapter executes agent work; the declared Claude Code, Codex, n8n, generic HTTP and Ollama adapters refuse to execute.
- Business feeds are labelled fixtures. Real read-only adapters need their own network client, review and commissioning.
- Server-side dispatch of local models has no hardware-derived memory evidence yet and fails closed.
- Wake on LAN has a gate and a plan but no sender. Tailscale, NAS and storage are written designs.
- Login rate limiting is process-wide and resets on restart; one trusted operator role; no independent penetration test.
- Release tags cannot be pushed from the build sandbox (egress policy); exact commit SHAs and tag commands are in planning/MASTER-BUILD-STATUS.md.

## What the owner does next
Follow docs/INSTALL-UBUNTU.md and docs/INSTALL-WINDOWS.md, enrol collectors, take and rehearse a backup, then commission capabilities one at a time from Settings (the register lists each prerequisite). Nothing is commissioned until you decide.
