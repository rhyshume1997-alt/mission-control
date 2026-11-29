# Business agent library and AI workforce (v0.7, first slice)

Binding requirements: Amendment 1 in [planning/AGENT-ORCHESTRATION-V0.7.md](../planning/AGENT-ORCHESTRATION-V0.7.md). This is part of the existing v0.7 and v0.8 roadmap, not a separate application. Status: **core libraries only, uncommissioned.** Persistence (migration 0008), the scheduler and policy-engine runtime, the control room UI and the v0.8 business adapters are still required before v0.7 is released. Nothing here runs an agent, contacts a provider, sends a message, accesses an account or spends money.

All code is in `src/lib/mission/agents/` and is exercised by `agents.test.ts` (24 tests).

## What exists

| Requirement | Module | Notes |
| --- | --- | --- |
| Closed tool catalogue | `tools.ts` | 18 tools, each `read` or `draft`. No send, post, push, deploy, payment, shell, credential or unrestricted network tool exists. |
| 30 agent templates and invariants | `templates.ts`, `template-contract.ts` | Every template is `inactive`, costs $0, cites evidence, and requires approval for send, external write, spend, publish, commit or push, and new account access. |
| Health-information screen | `phi.ts` | Deterministic heuristic. A second control after the structural one. |
| Universal provider registry | `providers.ts` | Subscription and metered API access are separate billing kinds. Local models are discovered from runtime snapshots. |
| Provider-aware routing and override | `model-routing.ts` | Recommends only. Override never waives an approval. |
| Ten workforce roles | `roles.ts` | Not bound to a provider. Owner assigns a primary and alternatives, or the router chooses. |
| Operating modes | `modes.ts` | Gaming, editing, AI development, overnight automation, balanced, maintenance. Advice only. |
| Cross-provider handovers | `handover.ts` | Five targets, secret refusal, untrusted report attachment. |
| Daily briefing | `briefing.ts` | Six sections, stale and missing evidence handled honestly. |
| Usage and value | `usage.ts` | Measured, manual and estimated kept apart. |
| Evaluation laboratory | `evaluation.ts` | Common-task comparison, evidence thresholds, approval planning. |

## Template catalogue

Generated from the template data. Every template is inactive until commissioned. Tools marked in the catalogue read fixtures until the integration named in `tools.ts` is commissioned.

### Business development

| Template | Output | Tools | Model needs | Schedule | Data and scope |
| --- | --- | --- | --- | --- | --- |
| Website prospect researcher | table | `public_web_fetch`, `site_audit_read`, `draft_document` | research L2 | manual | business internal, approved providers |
| Engineering prospect researcher | table | `public_web_fetch`, `crm_read`, `draft_document` | research L2 | manual | business internal, approved providers |
| Website audit specialist | report | `site_audit_read`, `public_web_fetch`, `draft_document` | reasoning L2 | manual | business internal, approved providers |
| Competitor research analyst | table | `public_web_fetch`, `fixture_documents`, `draft_document` | research L2 | manual | business internal, approved providers |
| Sales opportunity researcher | report | `crm_read`, `analytics_read`, `draft_document` | reasoning L2 | weekly Mon 08:30 | business internal, approved providers |
| Proposal preparation assistant | draft | `crm_read`, `fixture_documents`, `draft_document` | documents L2 | manual | business internal, approved providers |
| Prospect qualification assistant | checklist | `crm_read`, `fixture_documents`, `draft_document` | reasoning L2 | manual | business internal, approved providers |

### Software development

| Template | Output | Tools | Model needs | Schedule | Data and scope |
| --- | --- | --- | --- | --- | --- |
| Repository health monitor | report | `repo_metadata_read`, `ci_logs_read`, `dependency_manifest_read`, `draft_document` | summarisation L2 | daily 07:30 | business internal, approved providers |
| Pull request reviewer | report | `pull_request_read`, `repo_metadata_read`, `test_results_read`, `draft_document` | coding L3 + tools | manual | business internal, approved providers |
| CI failure investigator | report | `ci_logs_read`, `pull_request_read`, `repo_metadata_read`, `draft_document` | coding L3 | on ci_failed | business internal, approved providers |
| Security auditor | report | `repo_metadata_read`, `pull_request_read`, `dependency_manifest_read`, `draft_document` | coding L3 | weekly Sun 06:00 | business internal, approved providers |
| Documentation maintainer | draft | `repo_metadata_read`, `pull_request_read`, `draft_document` | documents L2 | manual | business internal, approved providers |
| Regression test engineer | draft | `pull_request_read`, `test_results_read`, `draft_document` | coding L3 + tools | manual | business internal, approved providers |
| Dependency monitor | report | `dependency_manifest_read`, `repo_metadata_read`, `draft_document` | summarisation L2 | weekly Mon 07:00 | business internal, approved providers |

### Build AI Here

| Template | Output | Tools | Model needs | Schedule | Data and scope |
| --- | --- | --- | --- | --- | --- |
| AI skill developer | draft | `fixture_documents`, `draft_document` | documents L3 | manual | business internal, approved providers |
| Automation designer | draft | `automation_history_read`, `fixture_documents`, `draft_document` | reasoning L3 | manual | business internal, approved providers |
| AI education writer | draft | `fixture_documents`, `public_web_fetch`, `draft_document` | documents L2 | manual | business internal, approved providers |
| Market research analyst | report | `public_web_fetch`, `fixture_documents`, `draft_document` | research L2 | manual | business internal, approved providers |
| Product opportunity researcher | table | `analytics_read`, `fixture_documents`, `draft_document` | reasoning L2 | manual | business internal, approved providers |
| Skill quality reviewer | checklist | `fixture_documents`, `draft_document` | reasoning L3 | manual | business internal, approved providers |

### RDH Coaching (client information protected, no health information)

| Template | Output | Tools | Model needs | Schedule | Data and scope |
| --- | --- | --- | --- | --- | --- |
| Content research assistant | report | `public_web_fetch`, `draft_document` | research L2 | manual | client confidential, local only |
| Content script assistant | draft | `fixture_documents`, `draft_document` | documents L2 | manual | client confidential, local only |
| Business performance analyst | report | `analytics_read`, `crm_read`, `draft_document` | summarisation L2 | weekly Mon 08:00 | client confidential, local only |
| Client administration assistant | draft | `calendar_read`, `crm_read`, `draft_document` | documents L2 | manual | client confidential, local only |

### Infrastructure

| Template | Output | Tools | Model needs | Schedule | Data and scope |
| --- | --- | --- | --- | --- | --- |
| Homelab health monitor | report | `hardware_evidence_read`, `storage_evidence_read`, `draft_document` | summarisation L2 | daily 06:45 | business internal, local only |
| Local model performance analyst | report | `runtime_inventory_read`, `hardware_evidence_read`, `draft_document` | reasoning L2 | weekly Sun 09:00 | business internal, local only |
| Storage monitor | report | `storage_evidence_read`, `hardware_evidence_read`, `draft_document` | summarisation L2 | daily 07:00 | business internal, local only |
| Backup verification assistant | checklist | `backup_inventory_read`, `storage_evidence_read`, `draft_document` | summarisation L2 | daily 06:30 | business internal, local only |
| Automation failure investigator | report | `automation_history_read`, `draft_document` | reasoning L2 | on automation_failed | business internal, approved providers |
| Resource scheduling assistant | table | `hardware_evidence_read`, `runtime_inventory_read`, `task_proposal` | reasoning L2 | manual | business internal, local only |
## Guarantees and how they are enforced

- **Inactive and free.** The schema fixes `state` to `inactive` and `maxCostUsd` to `0`. A test iterates all 30.
- **No outward action.** The tool list is a closed enum. A template naming any other tool fails to parse. Approval for send, publish, spend, push, external write and new accounts is added by the validator to every template and role.
- **RDH client protection.** RDH templates must be `client_confidential`, `local` provider scope and `excludesHealthInformation`. A client-confidential template can never use a non-local provider. They have no tool that supplies health data. The input screen blocks common health vocabulary and identifiers. It is a heuristic: it reads only the first 200,000 characters and cannot recognise every way health information is expressed, so a non-match is not proof of absence.
- **Subscription is not API access.** `subscriptionCoversApi` is the literal `false`. A subscription can only be reached by manual handover or an official CLI, has no metered budget, and its remaining allowance is reported as unknown. Prices and usage are manual entries. The registry contains only generic placeholder cloud providers. Real vendors, models, prices and allowances must be entered by the owner from official documentation.
- **Routing.** Local first for routine work, cloud only when local cannot meet the capability, privacy or mode constraints. A chargeable route is startable only if the approved budget covers the estimated cost, the price is recorded, the provider is commissioned and its privacy is reviewed. An unknown price is never treated as free. Every alternative stays visible and the owner may choose any of them, but an override of a blocked route stays blocked and says what is missing.
- **Modes.** An admission result carries an empty `actions` list by type. There is no process termination, operating-system change or GPU configuration change in the module.
- **Handovers.** Credentials (token, key and private-key patterns) are refused by field name without echoing them. Repository paths must be relative. Task content is quoted after a statement that it is data, and the boundaries follow it unconditionally. A returned report is stored as bounded, digested, untrusted evidence. GitHub remains the source of truth.
- **Briefing and usage.** Evidence older than 36 hours is shown as stale and not counted. A source that is not connected is "unavailable", never an all-clear. Unknown costs are never zero, and no saving or value is shown unless the owner entered it.
- **Evaluation.** Only tasks every compared model attempted count. A model needs at least three runs before it can influence routing, adjustments are bounded to plus or minus ten and relative to the group, and speed and cost are not in the quality score. Chargeable evaluations and physical benchmarks return `needsApproval` and start nothing.

## Orchestration runtime (migration 0008)

Everything below is off by default. Registering agents, scheduling tasks and running tasks are three independent gates, all closed on a fresh database. A host live flag (`MC_AGENTS_LIVE`, default off, forced off in preview and simulation) is required before any non-fixture adapter could run, and none is implemented in this release.

- **Registry.** An agent is created from a template and receives exactly the read and draft tools the template names. Its policy grants no actions, destinations or delegation. It can be paused or retired; a retired agent cannot return.
- **Queue and scheduler.** Persistent tasks with priority, run-after time, dependencies (acyclic, at most 8, depth 6), bounded attempts (hard ceiling 5), exponential backoff and a deadline. A daily or weekly template creates at most one task per slot and only with the schedule gate open.
- **Concurrency.** Two tasks in total and one per agent may run at once.
- **Budgets.** Tokens, API spend (micro-dollars) and runtime seconds. A dispatch reserves the requested amount inside one immediate transaction using a guarded update, so two tasks cannot spend the same remaining budget. A table constraint (`reserved + spent <= limit`) refuses an over-commit even if application code were bypassed. A task whose budget is missing or exhausted is blocked, never started. Completion settles actual use and returns the rest. A failed, timed-out, cancelled or interrupted run is charged in full because its use is unknown. Limits cannot be lowered below committed amounts.
- **Cost measurements.** API charge, local electricity and local hardware use are separate columns. Unmeasured is null, not zero. The fixture adapter records an API charge of zero and states that no model was called.
- **Dispatch-time revalidation.** A stored recommendation is evidence only. At dispatch the host re-evaluates the agent's policy for every template tool, the operating mode and window, adapter availability and, for any real adapter, the full route against current evidence (unverified providers, stale hardware, unknown context or fit all block). Anything unresolved blocks the task; a mode restriction only defers it.
- **Approvals.** Single use, bound to task, action and attempt, expiring after 15 minutes. A replay finds the grant already used. A denial cancels the task.
- **Global stop.** Persisted. Engaging it cancels every unfinished task, charges running work conservatively and blocks claims until released. Releasing it restarts nothing. It survives a host restart.
- **Restart recovery.** On start, work recorded as running is failed with a note, charged conservatively and retried only within its bounds (or cancelled if stop is engaged). Recovery is idempotent.
- **Timeouts and cancellation.** Expiry is evaluated against recorded start times. A task cancelled while an adapter is running is not completed afterwards.
- **Audit.** Every owner action and refusal is written to the audit log. Every task state change is an event.
- **Adapters.** `fixture` (offline, deterministic, labelled) is the only executable adapter. `ollama`, `claude_code`, `codex`, `n8n` and `generic_http` are declared interfaces that return a plan and refuse to execute.
- **Interface.** The Agents page is now a control room: gates, operating mode, global stop, task creation with the template's tools and permissions and a model recommendation, queue, approvals, output review, budgets, the 30-template library, providers and role preferences, copyable handovers, usage and the evaluation laboratory. Ozo shows advisory recommendations derived from recorded state, each citing its evidence.

### Owner workflows covered by tests with isolated fixtures

Register an independently installed Ollama runtime (appears as a provider); add ChatGPT, Claude and Gemini as manual-handover providers and set preferred roles; create a task from a template; receive a recommendation (advice, no authorisation); review required tools and permissions; generate a copyable handover and attach a returned report as untrusted evidence; review outputs; compare model performance; cancel queued work; switch between gaming, editing and overnight modes.

## Not done in this release

Real execution adapters, live provider calls, daily briefing delivery, adapters that feed the data tools (v0.8), hardware-derived memory evidence for server-side dispatch of local models (absent evidence fails closed, so local models cannot be auto-started), and commissioning of any provider or template. Those need separate owner approval.
