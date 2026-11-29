# Master build status

Persistent hand-over for the autonomous roadmap build (v0.5.0 to v1.0 release candidate). A new engineer can resume from this file and the repository alone. Update it after every meaningful checkpoint.

## Current position

| Field | Value |
| --- | --- |
| Current version in progress | v0.6 Local AI Intelligence |
| Branch | `implementation/v0.6-local-ai` |
| Stable release on `main` | v0.5 at `931ffd4ef0af1bc665e06364dce7a338f0585517` (squash of PR #6, reviewed head `5c12953`) |
| Last tag present on the remote | `v0.4.0`. **`v0.5.0` is not on the remote** (see Blockers). |

## Release ledger

| Version | PR | Merge commit | Tag | State |
| --- | --- | --- | --- | --- |
| v0.5 | #6 | `931ffd4` | `v0.5.0` blocked | Merged. main CI 7/7. Merged tree equals the reviewed head tree (`0bb6eb3`). |
| v0.6 | | | | In progress |
| v0.7 | | | | Not started |
| v0.8 | | | | Not started |
| v0.9 | | | | Not started |
| v1.0 RC | | | | Not started |

## Blockers needing the owner

1. **Tag pushes are denied by the session's egress proxy** (HTTP 403 on `git push` of a tag and on the REST `git/tags` and `git/refs` endpoints). This is a policy denial and was not worked around. Create the tag from a normal checkout:

   ```sh
   git fetch origin main
   git tag -a v0.5.0 931ffd4ef0af1bc665e06364dce7a338f0585517 -m "Mission Control v0.5.0 Hardware Intelligence"
   git push origin v0.5.0
   ```

   The same applies to every later release tag. Each release PR is merged and verified; the tag command is recorded in the ledger.

## Standing rules (from the owner's master directive)

Never automatically authorised: commissioning, installing on the owner's machines, real inference, external accounts, spending, external messages, real business operations, public exposure, firewall or router changes, credential creation or rotation, destructive data operations, privileged OS changes, weakening authentication, unrestricted agent execution. Implement and test only with fixtures and local test doubles. Never rewrite an applied migration. Never claim physical commissioning.

## Architecture decisions

- Modules plug into the existing platform module and permission model (`src/lib/mission/platform/modules.ts`), evidence contracts (`hardware.ts`, `network/contracts.ts`), SQLite migrations in `host/db.ts`, and deterministic Ozo explainers (`hardware-explain.ts`).
- Currency of evidence is judged at question time and fails closed (`hardware-clock.ts`).
- Every external capability has independent permission gates, a host live flag that defaults off, an audit record, and a dry-run path that plans without executing.
- Migrations so far: 0001 to 0006. v0.6 adds 0007.

## Known defects and limits

- Memory plateau for hardware ingestion is about +21 to +41 MiB in replay against a 20 MiB target. Provisionally accepted by the PM for software release. Lenovo validation is a commissioning gate. The production allocator must not be changed.

## Pending commissioning requirements

Physical Lenovo memory and CPU validation; Windows sensor validation; RTX 5080 driver and Ollama validation; every item in the owner's master directive that is marked never-automatic.

## v0.6 progress (branch `implementation/v0.6-local-ai`)

Implemented and locally validated: library, host, UI, docs (`docs/LOCAL-AI-V0.6.md`), browser smoke, migration rehearsal from v0.5, bench. Local CI equivalent green: template 256, mission 144, collectors 73, typecheck, lint, audit, build, production smoke, browser smoke.

Findings fixed on the way: a pre-existing phone overflow on the AI Models page; legacy contradictory fixture panels removed.

Self-review result: no material findings. SSRF, path, command-injection, data-leak and gate-bypass behaviours are each pinned by a test.

## Exact next action

Open the draft PR for v0.6, wait for the seven checks, verify no review findings, mark ready, squash merge with the head SHA pinned, verify the merged tree equals the head tree and main CI, then record the merge in the ledger. Tag `v0.6.0` cannot be pushed from this session (see Blockers). Then begin v0.7 Agent Orchestration: write `planning/AGENT-ORCHESTRATION-V0.7.md` first.
