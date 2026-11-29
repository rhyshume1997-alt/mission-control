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
