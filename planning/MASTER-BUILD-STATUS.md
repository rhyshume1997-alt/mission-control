# Master build status

Persistent hand-over for the autonomous roadmap build (v0.5.0 to v1.0 release candidate). A new engineer can resume from this file and the repository alone. Update it after every meaningful checkpoint.

## Current position

| Field | Value |
| --- | --- |
| Current version in progress | None. Feature freeze in force; v1.4.1 hardening and the v1.4.2 deployment handover are on `main` once merged. Next: owner-supervised installation (`docs/OWNER-CHECKLIST.md`) then `/commissioning`. |
| Branch | none active (`main`) |
| Stable release on `main` | v1.4.2 (deployment handover) at `c74183fc3b6d28ca30ce6f1effa2cdb168d4fc4e` (squash of PR #20, CI 7/7, tree equals reviewed head). Prior: v1.4.1 at `ffe5d6ccb54d74815816cfae4eeb000418555470` (squash of PR #18, tree equals reviewed head; CI 7/7 after one re-run of the browser job, whose first attempt failed in the runner's apt step `playwright install --with-deps`, exit 100, before any project code ran). Prior: v1.4 at `e605e4a33db7e7329987f1257c0de8849a122dce`, v1.3 at `3f25aaa0e5cce0387760d25cc54db8418bed251e`, v1.2 at `ee9a2d997bab8d28d83c55407dbeedd3c7d73aa5`, v1.1 at `f93cba3091972155d7b977d8d1bd3de92032d766`. Prior: v1.0 RC at `1d24ab6d77f7ffcb10aa2165198ed691984f09da`; CI 7/7 on `0ef5bee` independently verified by the owner. |
| Last tag present on the remote | `v0.4.0`. **No tag after v0.4.0 exists on the remote** (see Blockers). |

## Release ledger

| Version | PR | Merge commit | Tag | State |
| --- | --- | --- | --- | --- |
| v0.5 | #6 | `931ffd4` | `v0.5.0` blocked | Merged. main CI 7/7. Merged tree equals the reviewed head tree (`0bb6eb3`). |
| v0.6 | #7 | `c91713f` | `v0.6.0` blocked | Merged. main CI 7/7. Merged tree equals reviewed head tree (`1177788`). Local AI: 14 library + 12 host tests, migration 0007 rehearsed from v0.5. |
| v0.7 | #8 | `24f429d` | `v0.7.0` blocked | Merged. main CI 7/7. Merged tree equals reviewed head tree (`1c8eb14`). 217 mission tests. Migration 0008. |
| v0.8 | #9 | `be81317` | `v0.8.0` blocked | Merged. main CI 7/7. Merged tree equals reviewed head tree (`014da03`). Migration 0009. No network client in the business module. |
| v0.9 | #10 | `11167b4` | `v0.9.0` blocked | Merged. main CI 7/7. Merged tree equals reviewed head tree (`5e37f6b`). Migration 0010. |
| v1.4.2 | #20 | `c74183f` | `v1.4.2` blocked | Deployment handover only (no feature, no migration). Merged, CI 7/7, tree equals reviewed head `74ee810`. Reference archive `node scripts/package-release.mjs v1.4.2` at this commit (Node 22.23.5): sha256 `55d2162637106d83bcf482bebff7eced8136052ef45bcc64741fecd0d2cb066b`, 186 files. |
| v1.4.1 | #18 | `ffe5d6c` | `v1.4.1` blocked | Hardening only: execution safety, token budget enforcement, release archive fixes, installation rehearsal (17 steps), owner checklist. 328 mission tests. No migration. |
| v1.4 | #16 | `e605e4a` | `v1.4.0` blocked | Merged, CI 7/7, tree equals head. Supervised commissioning sequence, guided screens, stop drill, runbook. Migration 0014. 318 mission tests. |
| v1.3 | #15 | `3f25aaa` | `v1.3.0` blocked | Merged, CI 7/7, tree equals head. Evidence-based workflows, proposed actions, run handovers, briefing. Migration 0013. |
| v1.2 | #14 | `ee9a2d9` | `v1.2.0` blocked | Merged, CI 7/7, tree equals head. Seven live read-only integrations, guarded client, migration 0012. Tested with local doubles only. |
| v1.1 | #13 | `f93cba3` | `v1.1.0` blocked | Merged. Real Ollama execution adapter (streamed, bounded, cancellable) behind every live control; tested against a local double only. No migration. |
| v1.0 RC | #11 | `1d24ab6` | `v1.0.0-rc1` blocked | Merged. Merged tree equals reviewed head tree (`4007b94`). 252 mission tests, 73 collector tests, CI 7/7. Migration 0011. |

## Blockers needing the owner

1. **Tag pushes are denied by the session's egress proxy** (HTTP 403 on `git push` of a tag and on the REST `git/tags` and `git/refs` endpoints). This is a policy denial and was not worked around. Create the tag from a normal checkout:

   ```sh
   git fetch origin main
   git tag -a v0.5.0 931ffd4ef0af1bc665e06364dce7a338f0585517 -m "Mission Control v0.5.0 Hardware Intelligence"
   git push origin v0.5.0
   ```

   ```sh
   git tag -a v0.6.0 c91713fa246ec03a9821121f150b92c04012db65 -m "Mission Control v0.6.0 Local AI Intelligence"
   git push origin v0.6.0
   ```

   The same applies to every later release tag; all commands are in the Tag commands section at the end. Each release PR is merged and verified; the tag command is recorded in the ledger.

## Standing rules (from the owner's master directive)

Never automatically authorised: commissioning, installing on the owner's machines, real inference, external accounts, spending, external messages, real business operations, public exposure, firewall or router changes, credential creation or rotation, destructive data operations, privileged OS changes, weakening authentication, unrestricted agent execution. Implement and test only with fixtures and local test doubles. Never rewrite an applied migration. Never claim physical commissioning.

## Architecture decisions

- Modules plug into the existing platform module and permission model (`src/lib/mission/platform/modules.ts`), evidence contracts (`hardware.ts`, `network/contracts.ts`), SQLite migrations in `host/db.ts`, and deterministic Ozo explainers (`hardware-explain.ts`).
- Currency of evidence is judged at question time and fails closed (`hardware-clock.ts`).
- Every external capability has independent permission gates, a host live flag that defaults off, an audit record, and a dry-run path that plans without executing.
- Migrations so far: 0001 to 0007 (0007 local AI). v0.7 adds 0008.
- Controlled-action pattern (reuse for v0.7 and v0.8): independent gates default closed, host live flag default off and forced off in preview and simulation, dry-run plan when a gate is open but the flag is off, audit of every outcome, typed confirmation for destructive actions, runtime output untrusted and never echoed.

## Known defects and limits

- Memory plateau for hardware ingestion is about +21 to +41 MiB in replay against a 20 MiB target. Provisionally accepted by the PM for software release. Lenovo validation is a commissioning gate. The production allocator must not be changed.

## Pending commissioning requirements

Physical Lenovo memory and CPU validation; Windows sensor validation; RTX 5080 driver and Ollama validation; every item in the owner's master directive that is marked never-automatic.

## v0.6: complete

See the ledger. Evidence is in `docs/LOCAL-AI-V0.6.md`.

## v0.7: Agent Orchestration (branch `implementation/v0.7-agents`)

Binding specification: `planning/AGENT-ORCHESTRATION-V0.7.md`, including Amendment 1 (business agent library, provider registry, routing, workforce, handovers, operating modes, usage dashboard, evaluation lab, daily briefing).

**Slice 1 done and tested (24 tests):** `src/lib/mission/agents/*` and `docs/AGENT-LIBRARY-V0.7.md`. 30 templates, closed tool catalogue, provider registry, provider-aware routing with override, ten roles, handovers, operating modes, briefing, usage, evaluation.

**Slice 2 done and tested:** routing corrections (`502e761`), policy engine and task state machine, migration `0008_agents.sql`, `host/agents-store.ts` (transactional budget reservation, single-use approvals, persistent global stop, restart recovery, bounded retries, timeouts, audit), `host/agents-router.ts` (dispatch-time revalidation, scheduler, adapters, handovers), control room UI and Ozo recommendations. Browser smoke covers the owner workflows at three viewports. Details: `docs/AGENT-LIBRARY-V0.7.md`.

**Known limits (recorded, not defects):** only the fixture adapter executes; server-side dispatch of local models has no hardware-derived memory evidence, so it fails closed; real adapters, live provider calls and daily briefing delivery are not enabled and need separate owner commissioning.

**Remaining before release:** CI 7/7 on the final head, mark PR ready, squash merge with pinned SHA, verify merged tree and main CI, record SHA and tag command (tag push is egress-blocked).

**v0.8 dependency:** the read tools in `tools.ts` name the adapters they need (`needs` field). Those adapters belong to v0.8.

## Remaining roadmap

v0.7 remainder, v0.8 business intelligence and integrations, v0.9 resilience, security and recovery, v1.0 release candidate.

## v0.8: Business Intelligence and Integrations

Spec `planning/BUSINESS-INTELLIGENCE-V0.8.md`, docs `docs/BUSINESS-V0.8.md`. Migration 0009. No network client exists in the business module by design. Fixture feeds only.

## v0.9: Resilience, Security and Recovery

Spec `planning/RESILIENCE-V0.9.md`, review `docs/SECURITY-REVIEW-V0.9.md`, designs `docs/RECOVERY-V0.9.md`. Migration 0010. Executable endpoint permission matrix in `host/endpoint-review.test.ts`.

## v1.0 release candidate

Report `docs/RELEASE-V1.0-RC.md`, manual `docs/OPERATING-MANUAL.md`, installs `docs/INSTALL-UBUNTU.md` and `docs/INSTALL-WINDOWS.md`, package script `npm run package`. Migration 0011.

## Commissioning hardening review (v1.4.1)

Feature freeze. Confirmed defects fixed, each with a regression test or a rehearsal step:
1. A workflow's evidence gathering ignored the task's abort signal: cancel or global stop did not stop further outbound requests. The signal now reaches the HTTP client, which aborts the in-flight request and refuses the next.
2. A timeout during a workflow was not noticed afterwards, so a late result could complete as success. Every await is now followed by a guard; a timeout always wins and the late result is discarded.
3. Local inference: the output allowance had a 64-token floor that could exceed a small budget, and input was estimated without margin. The token plan now caps output at half the budget, inflates input estimates by 25 percent, refuses budgets too small for the instructions (at dispatch, before anything is sent), and trims data to fit.
4. Settlement silently clamped usage above the reservation. It now charges the excess as far as the approved limit allows, records an OVERRUN event and note, and states any amount that could not be charged. Runtime-reported usage and the estimate are both recorded.
5. The stored cost basis was cut at 120 characters, hiding the discrepancy note; now 600.
6. The release archive could not build or run: `deploy/Dockerfile` needs sources the archive lacks, and the package filter removed `.output/server/node_modules` so the server failed to start (ERR_MODULE_NOT_FOUND). Added `deploy/Dockerfile.archive` and `deploy/compose.archive.yml` (selected by `install-host.sh` when `src/` is absent) and fixed the filter.

Installation rehearsal: `npm run rehearse` (scripts/rehearse-install.mjs) builds the archive, unpacks it in a disposable directory, validates checksums, contents and shell syntax, validates compose configuration, starts the server with the container's exact command and environment, asserts every live capability is off by default, exercises backups, runs the collector files, then rehearses upgrade and rollback against the previous release (17 steps). Not rehearsable here: Docker image builds and volume commands (no Docker daemon), and Windows (no Windows or PowerShell); the owner checklist marks each command accordingly. Owner checklist: `docs/OWNER-CHECKLIST.md`.

## Final deployment handover (v1.4.2, deployment-only)

Feature freeze held. Only deployment gaps were closed; no product feature, migration or integration changed.
1. `deploy/docker-compose.yml` passes every supported switch explicitly, default `0`: `MC_HARDWARE_LIVE`, `MC_AI_RUNTIME_LIVE`, `MC_AI_ACTIONS_LIVE`, `MC_AGENTS_LIVE`, `MC_BUSINESS_LIVE`, `MC_NETWORK_LIVE`, plus `MC_HARDWARE_COLLECTORS`, `MC_AI_HARDWARE_DEVICE` (empty), `MC_INTEGRATION_SECRET_DIR=/run/integration-secrets` and `MC_OZO_INFERENCE=0`. The project name is fixed (`mission-control`) and the data volume is the named `mission-control_mission-data`, selectable only through `MC_DATA_VOLUME`.
2. Tests (`scripts/compose-stages.test.mjs`) render Compose for every commissioning stage from the dashboard's own generated environment (`envFor`), feed the rendered container environment to the application's `loadConfig`, and assert the exact switches and hardware grants; a revert to origin-only returns every switch and allowlist to off.
3. `deploy/compose.secrets.yml` mounts a host credential directory read-only at `/run/integration-secrets`, only on request; `install-host.sh` refuses unsafe directories and files (mode 700/600, UID 1000, regular files, `<workspace>.<integration>` names).
4. `install-host.sh` takes one settings file (`MC_ENV_FILE`, mode 0600, outside the checkout), refuses a conflicting exported variable, prints the effective switches and data volume, and `MC_DRY_RUN=1` validates without starting anything.
5. `scripts/package-release.mjs` requires an explicit version label, refuses a dirty tree, records label and commit in `VERSION`, and is reproducible: two clean rebuilds of one commit give identical archive bytes (build timestamps and asset-table order, which the bundler varies, are normalised in the archive copy only).
6. `deploy/volume-backup.sh` and `deploy/volume-restore.sh` replace the old `docker volume ls | grep` and `docker volume rm` commands: the volume is named explicitly, backups are verified and checksummed before they get their final name, and restore only writes to a new volume, never deleting or overwriting the upgraded one. Decision logic is tested against a stand-in `docker` (`scripts/volume-scripts.test.mjs`).
7. `docs/OWNER-CHECKLIST.md` rewritten: source-checkout route, exact archive command (`node scripts/package-release.mjs v1.4.2`), settings file workflow, credential placement, per-stage validation and revert, safe upgrade and rollback including pre-handover releases.
Not run, by design: any Docker image build or volume operation (no daemon here), Windows, any real account or device. Installation entry point: `deploy/install-host.sh`.

## Exact next action

All development items are merged. The owner now: pushes the release tags (commands below), installs per `docs/INSTALL-UBUNTU.md` and `docs/INSTALL-WINDOWS.md`, then works through `/commissioning` (runbook `docs/COMMISSIONING-V1.4.md`), commissioning each capability only after its step. Known limits: only local doubles have exercised the Ollama adapter and the seven live integrations; no real account or device has been touched; electricity is not measured at the wall; no independent penetration test.

## Tag commands (blocked by egress policy, record only)

`git tag -a v0.7.0 24f429dc5021e049cddd2e30abc084049c624813 -m "Mission Control v0.7.0" && git push origin v0.7.0` (same form for v0.5.0 at `931ffd4`, v0.6.0 at `c91713f`, v0.8.0 at `be813179c674f32a087aeed88f1dfb48bc79de83`, v0.9.0 at `11167b42d2c0bda2b6a9100a418efcd53c1b2083`, v1.1.0 at `f93cba3091972155d7b977d8d1bd3de92032d766`, v1.2.0 at `ee9a2d997bab8d28d83c55407dbeedd3c7d73aa5`, v1.3.0 at `3f25aaa0e5cce0387760d25cc54db8418bed251e`, v1.4.0 at `e605e4a33db7e7329987f1257c0de8849a122dce`, v1.4.1 at `ffe5d6ccb54d74815816cfae4eeb000418555470`, v1.4.2 at `c74183fc3b6d28ca30ce6f1effa2cdb168d4fc4e`; v1.0.0-rc1 at `1d24ab6d77f7ffcb10aa2165198ed691984f09da`).
