# Mission Control v0.7 Agent Orchestration: binding specification

Status: binding. Baseline: v0.6 on `main` (`c91713f`). Reuses the platform module and permission model, the v0.6 gate, dry-run and audit pattern, `ai/routing.ts` and v0.5 evidence currency. **No real agent execution, no autonomous external action and no activation of any adapter.** Execution uses deterministic fixtures and local test doubles only.

## Scope

A central agent registry, task queue, scheduler and control room with a deterministic policy engine, budgets, approvals, audit and failure recovery. Adapters for local, cloud and external execution (Claude Code, Codex, Ollama, n8n, generic) are declared interfaces that stay disabled.

## Requirements

| ID | Requirement |
| --- | --- |
| A1 | **Registry**: agents with id, role, capabilities, adapter kind, enabled flag, concurrency limit and default budgets. Disabled by default. |
| A2 | **Tasks**: priority, dependencies (acyclic, bounded depth), schedule (once or interval, with a minimum interval), queue position, state machine `queued, blocked, awaiting_approval, running, succeeded, failed, cancelled, timed_out` with only the legal transitions. |
| A3 | **Budgets** per task and per agent per day: wall time, tokens, money, tool calls. Exhaustion stops work and is recorded, never silently continued. Cost is zero for local adapters and cloud adapters stay disabled. |
| A4 | **Concurrency and limits**: global and per-agent concurrency caps, queue length cap, timeout on every run, cancellation of any task, bounded retries with backoff and a hard attempt ceiling. |
| A5 | **Policy engine**, deny by default: tool allowlist, approved destinations (private IPv4 literals only by default), filesystem boundaries inside an isolated workspace, permitted actions, and explicit approval requirements for sensitive actions. Policy is evaluated by deterministic code. No model output can change it. |
| A6 | **Untrusted data**: agent instructions, documents, web pages and outputs are data. They are length-bounded, stripped of control characters, never executed, and never able to alter policy, approvals or routing. |
| A7 | **No uncontrolled delegation**: an agent cannot spawn agents or tasks except through a policy-allowed `delegate` action with a depth limit of 2, a per-task child cap, and the parent's remaining budget as a ceiling. Recursion and cycles are refused. |
| A8 | **Global stop**: one operator action halts the scheduler, refuses new runs and cancels running work. It stays on across restarts until an operator clears it. Per-agent and per-task cancel as well. |
| A9 | **Approvals**: actions marked sensitive park the task as `awaiting_approval` until an operator approves that exact action. Approval is single-use, expires, and is bound to the task and action digest. |
| A10 | **Isolated workspaces and reproducible records**: each run records the adapter, policy version, inputs digest, budgets, and ordered events, so a run can be reviewed and replayed against the fixture adapter. Outputs are stored as bounded evidence with digests. |
| A11 | **Health and recovery**: agent health from recent outcomes, stuck-run detection by heartbeat, and on restart any `running` task is marked failed with a recovery note and retried only if policy allows. |
| A12 | **Ozo** recommends an agent and a model for a task using deterministic matching of capabilities, health, budgets and v0.6 routing. It recommends only and never starts work. |
| A13 | **Control room UI** replacing the fixture page: active, queued, blocked, awaiting approval, failed and completed work, global stop, per-task cancel, budgets, health, with text and not only colour. |
| A14 | **Gates and flags**: `register`, `schedule`, `execute` are independent, closed by default. `MC_AGENTS_LIVE` defaults off and is forced off in preview and simulation. With the flag off, execution runs only the deterministic fixture adapter, and external adapters return a dry-run plan. |
| A15 | **Audit** of every state change and every policy decision with the rule that applied. No prompt or output content in the audit, only digests and lengths. |

## Risks and controls

| Risk | Control |
| --- | --- |
| Prompt injection alters behaviour | A5, A6: policy and approvals are code, content is data. Tests inject instructions into inputs and outputs. |
| Runaway loops or spend | A3, A4, A7: hard ceilings and attempt limits. |
| Privilege inheritance | A5: an agent holds only the tools its policy grants. No shell, filesystem, credential or network access by default. |
| Stuck or crashed runs | A11 with heartbeat and restart recovery. |
| Approval replay | A9: single use, digest bound, expiring. |
| Operator cannot stop it | A8: global stop persists and is checked before every dispatch. |

## Acceptance criteria

1. All seven CI checks pass and every requirement has positive and negative tests, including policy bypass attempts, injection strings, cycle and recursion attempts, retry exhaustion, budget exhaustion, timeout, cancellation, restart recovery, approval replay and global stop persistence.
2. Migration 0008 is additive and rehearsed from v0.6 with old-binary refusal.
3. Browser smoke at desktop, tablet and phone for the control room.
4. No real agent, adapter, network call or external service is needed by CI.

## Out of scope

Executing any real agent, Claude Code, Codex, n8n or cloud call. Business integrations (v0.8).

## Amendment 1: business agent library, provider registry, workforce and evaluation

Owner directive adding these requirements. v0.6 is already released, so they are incorporated into **v0.7** (core libraries, registry, routing, workforce, handovers, modes, usage, evaluation, briefing) and **v0.8** (the business integrations that feed the templates). No separate application is created. Everything stays inactive until separately commissioned. No unsolicited messages, external actions, private account access or real spending.

| ID | Requirement |
| --- | --- |
| B1 | **Template library**: 30 templates in five groups (business development 7, software development 7, Build AI Here 6, RDH Coaching 4, infrastructure 6). Each defines objective, input requirements, output contract, permitted tools, preferred model capabilities, schedule, resource budget and approval requirements. All are `inactive` until commissioned. A validator enforces the invariants for every template. |
| B2 | **Closed tool catalogue**. Templates may use only catalogued tools, each declared `read` or `draft`. No tool can send, post, push, deploy, pay, run a shell or write outside an isolated workspace. |
| B3 | **RDH client protection**: RDH templates carry a client-confidentiality class, are restricted to local providers where client data is present, and exclude personal health information. A deterministic input screen blocks health information from general-purpose agent workflows. It is a heuristic with documented limits, so the structural control (no tool that supplies health data) is primary. |
| B4 | **Provider registry** for local and cloud providers: models, capabilities, context limits, status, authentication method, cost where available, usage where available, tool and vision support, coding capability, performance history and a data-privacy class. Subscription access is modelled separately from metered API access, and a subscription is never assumed to grant API access or unlimited use. Usage and prices are manual entries and are never invented. Where no official integration exists the provider is `manual_handover`. |
| B5 | **Local models are discovered, not hardcoded**: any model reported by an authorised runtime (v0.6) becomes a registry entry. Capabilities come from the catalogue when it matches, otherwise they are `unknown`. |
| B6 | **Provider-aware routing**: deterministic, considers complexity, capabilities, privacy, latency, free VRAM (v0.6 estimator), operating mode, allowances and potential cost. Defaults to local for routine work, escalates when local cannot meet the requirement, never marks a chargeable request as startable without an approved budget, and exposes every alternative so the owner can override any recommendation. A routing recommendation never starts work. |
| B7 | **Workforce roles**: ten configurable roles (chief operating officer, software architect, software developer, security reviewer, research analyst, creative director, automation engineer, business development researcher, quality assurance engineer, content assistant). A role names capability requirements and preferred and alternative models, not a fixed provider, plus tools, budgets and approvals. Different roles may resolve to different models. |
| B8 | **Cross-provider handovers** (ChatGPT, Codex, Claude Code, Gemini tools, local agents) with objective, context, repository, branch, commit, files, decisions, completed and outstanding work, acceptance criteria, security boundaries and the exact next action. A complete copyable prompt is generated. Secrets are refused or redacted. A returned report is attached to the task as untrusted, digested, bounded evidence. GitHub stays the source of truth for software. |
| B9 | **Operating modes**: gaming, editing, AI development, overnight automation, balanced and maintenance, each defining permitted workloads, concurrency, a VRAM reservation and scheduling windows. Admission is advisory and an admission result can never contain a process kill, operating-system change or GPU configuration change. |
| B10 | **Usage and value dashboard** that keeps measured, manually entered and estimated figures separate, never zero-fills an unknown cost, and never invents subscription usage or savings. |
| B11 | **Evaluation laboratory**: identical tasks compared across models on correctness, test pass rate, time, tokens, memory, tool-call reliability, human corrections and cost. Results adjust routing only when the evidence is sufficient. Physical benchmarks and chargeable evaluations require explicit approval. |
| B12 | **Daily briefing** composed deterministically from evidence: opportunities, completed tasks, failed automations, infrastructure problems, deadlines and decisions awaiting the owner. Stale evidence is labelled and not counted as current. Fixtures demonstrate the workflow end to end. |

### Delivery split

This amendment's pure libraries (`src/lib/mission/agents/`) are the first v0.7 slice. Persistence (migration 0008), the control room, scheduler and policy-engine runtime, business adapters (v0.8) and the UI remain required before v0.7 is released.
