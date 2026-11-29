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

## Not done yet

Migration 0008 and persistence, the scheduler, queue, retries, timeouts, cancellation and global stop runtime, the policy-engine enforcement point, approvals storage, execution adapters (all declared, none implemented), the control room and library UI, daily briefing delivery, the v0.8 adapters that feed the tools, and the usage and evaluation dashboards. Commissioning of every provider and template is a separate owner decision.
