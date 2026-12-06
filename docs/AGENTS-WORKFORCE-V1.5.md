# Personal AI workforce (v1.5)

Status: **built and tested on the development machine only. Not deployed, not commissioned.** No real cloud provider was called while building or testing this. Every cloud test used an injected fake fetcher. The four cloud presets ship switched off, with no model, no price and no approved spend. n8n is **deferred**: nothing in this release talks to n8n.

The workforce sits on top of the existing agent registry, queue, budgets, approvals and global stop. It adds names, guidance, groups, conversations, memory and schedules. It does not add any tool, permission or approval. Those still come only from each agent's template and policy, and the host enforces them outside the model.

## What the owner can do

On the Agents page, the **Your workforce** panel sits above the control room. From it the owner can:

- give each registered agent a name, an avatar (an emoji or initials, plus a colour), a personality, written instructions, a group, a preferred model, a fallback model, a schedule, a scheduled prompt, a token budget per message and a time limit;
- switch an agent on or off. Pause, resume and retire use the existing status controls;
- create business groups, then pause or resume a whole group. A paused group's queued work waits; it is not cancelled;
- talk to an agent. Each message becomes a queued task at priority 8. The reply appears in the conversation, with live progress while a local model generates;
- add, edit and delete an agent's memories, and accept or reject the memories the agent proposes;
- see each agent's runs: model, tokens, API cost, the profile version used and the review state;
- in Ozo, read the **Agent watch**. For each agent it shows runs in the last day, failures and time-outs, blocked tasks, tasks queued for more than an hour, pending approvals and memory proposals, plus budgets with less than a fifth left. It is read-only. Names, titles and notes are quoted as untrusted text.

## Safety rules the code enforces

| Rule | Where |
| --- | --- |
| The owner's guidance and memories go in a separate, quoted user message, never in the system message. They cannot change the template's rules. | `agents/workforce.ts` `planChat`, `guidanceMessage` |
| Older turns are dropped first so the prompt and reply fit the budget. A message that cannot fit is refused rather than truncated silently. | `planChat` |
| Each agent's conversation and memory are read only by its own id. One agent cannot see another's. | `host/agents-workforce-store.ts` |
| An agent's memory proposals are not used in any prompt until the owner accepts them. Proposals that look like credentials are dropped. There are at most 3 per reply and 50 memories per agent. | `proposedMemories`, `propose` |
| Every profile save is a new version. Each run records the version it used (`agent_runs.profile_version`). | migration 0015, `store.complete` |
| Only one local agent generation runs at a time, whatever the operating mode allows. | `routeVerdict` in `host/agents-router.ts` |
| A shared inference lease: an agent starts only when nothing holds it. Ozo is meant to take it too, but wiring Ozo to it is outside this change. | `host/inference-lease.ts`, `ctx.inference` |
| Fallback happens only when the preferred model cannot start, and never from a local model to a cloud one. Cloud work may fall back to local. Moving to a non-cloud route drops the task's API reservation. | `fallbackAllowed`, `store.setRoute` |
| A scheduled run happens once per slot. The slot is written in the same transaction as its task, so a restart or a second tick cannot repeat it. After an outage, one catch-up at most, and only within six hours. Timezones are named (for example Europe/London) and handle clock changes. | `dueSlot`, `agent_schedule_slots` |
| Nothing is scheduled while global stop is on, the schedule gate is closed, the agent is switched off or its group is paused. | `scheduleDue` |
| Interrupted runs are put back in the queue when the host starts. | `store.recover()` in `createAgents` |

## Cloud providers (all switched off)

There are four disabled presets: `cloud-openai`, `cloud-anthropic`, `cloud-google` and `cloud-meta`. Before a cloud run can start, every one of these must be true. Otherwise the task is blocked and the note says which checks failed.

1. The host is live (`MC_AGENTS_LIVE=1`) **and** cloud is switched on (`MC_AGENTS_CLOUD_LIVE=1`).
2. The provider is commissioned: status `connected`, verified by the owner, privacy terms reviewed, metered API billing and an approved budget above zero.
3. The model is registered, with its price recorded from the vendor's own price list.
4. The agent's data is allowed to leave the machine.
5. The API key file exists: `agents.<providerId>` in the integration secrets folder (`MC_INTEGRATION_SECRET_DIR`, or `integration-secrets` in the data folder). The key goes only in a request header, never in the body or the URL.
6. The task's API budget covers the worst-case cost of the request.
7. The global spending cap is set: budget `cloud-cap`, dimension `api_usd_micro`, and it covers the task. A cloud run reserves against both the agent's budget and `cloud-cap`.

The request and reply shapes for each vendor are based on their published APIs as understood at build time. **They must be checked against each vendor's current documentation when the owner commissions that vendor.** None of them has been called.

## The ticker

In a production build (`NODE_ENV=production`, not a preview session or platform simulation) the host checks once a minute. It expires overdue runs, then creates due scheduled turns if the schedule gate is open, then dispatches queued work if the run-tasks gate is open. A check never overlaps the one before. In development and in tests the ticker is off. Use the control room's schedule and run buttons instead.

## Endpoints

All of these are under `/api/v1/agents/` and need an operator session. Every change needs the agents module switched on and the `x-mc-request` header.

| Method and path | Purpose |
| --- | --- |
| `GET state` | Now includes `workforce`: groups, profiles with schedule text, usage per agent, proposed memory counts, cloud status, the lease holders and the ticker's last check. |
| `GET agents/:id/workforce` | The agent's profile and version, its last 200 messages and its memories. |
| `PUT agents/:id/profile` | Save a new profile version. |
| `POST agents/:id/chat` | Queue a message. Needs the schedule gate. Refused if the agent is paused, retired or switched off. |
| `POST agents/:id/memories` | Add a memory. |
| `PUT` / `DELETE agents/:id/memories/:mid` | Edit or delete a memory. |
| `PUT agents/:id/memories/:mid/decision` | Accept or reject a proposal (`{ "accept": true }`). |
| `PUT` / `DELETE groups/:id` | Save or delete a group. A group with agents in it cannot be deleted. |
| `PUT groups/:id/paused` | Pause or resume a group. |

## Storage

Migration `0015_workforce.sql` adds `agent_groups`, `agent_profiles`, `agent_profile_versions`, `agent_messages` (500 kept per agent), `agent_memories` and `agent_schedule_slots`, and adds `profile_version` to `agent_runs`.

## Tests

- `src/lib/mission/agents/workforce.test.ts`: schedules and timezones, conversation planning, memory proposals, fallback rules, the four cloud request shapes and replies, cost, preset and blocker checks, and Ozo's agent watch.
- `src/lib/mission/host/agents-workforce.test.ts`: groups, profiles and memory isolation; chat gating, pause and switch-off; idempotent schedules across a restart and under global stop; cloud-to-fixture fallback with no local-to-cloud fallback; a chat against an Ollama test double, including waiting for the lease, memory proposals and history; cloud blocked by default, then one commissioned run against a fake fetcher, charged to both budgets.

## Not done

- n8n is deferred.
- No cloud provider is commissioned, and none has been called.
- Ozo does not yet take the inference lease. The lease is exported on the host context as `inference` for that.
- The workforce panel has not been checked in a browser or against the deployed host.
