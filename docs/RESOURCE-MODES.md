# Resource modes

Two different controls both use the word Gaming. This page says what each one changes: scheduling, the local model, how many jobs may run, and budgets. Neither control opens a gate, grants an approval, or moves Global stop.

## The four names on the composer

The switch under the composer is the agents' operating mode. The same value is on the Agents page. Changing it in one place changes it everywhere.

The buttons are in `src/components/mission/workspace/ozo-route-card.tsx`. Each one sends `PUT /api/v1/agents/mode`. The handler is `setMode` in `src/lib/mission/host/agents-store.ts`. A new database starts on `balanced` (`src/lib/mission/host/db.ts`).

| Button | Mode id | Name used for the local model |
| --- | --- | --- |
| Normal | `balanced` | Normal |
| Creative | `editing` | Creative |
| Gaming | `gaming` | Gaming |
| Low resource | `low_resource` | Low resource |

`ozoLocalPolicy` in `src/lib/mission/agents/modes.ts` also calls `ai_development` Normal, because that mode permits interactive AI. The composer does not offer that button. Overnight automation and Maintenance are named Paused there, because they do not permit interactive AI. If the saved mode is one of those, the composer shows that mode's own label.

## What each operating mode admits

The table is `modes` in `src/lib/mission/agents/modes.ts`. Admission is advice. `admit()` always returns `actions: []`. It does not stop a process, change the GPU, or start a job.

| Mode | Work it may admit | Local runs at once | VRAM kept free | Cloud escalation | When work may start |
| --- | --- | --- | --- | --- | --- |
| Gaming | nothing | 0 | 100% | no | any time, but nothing is admitted |
| Low resource | nothing | 0 | 100% | no | any time, but nothing is admitted |
| Creative (Editing) | embedding, maintenance job | 1 | 60% | no | any time |
| Normal (Balanced) | interactive AI, embedding, agent run | 1 | 35% | yes | any time |
| AI development | interactive AI, batch AI, embedding, agent run, evaluation | 2 | 5% | yes | any time |
| Overnight automation | batch AI, agent run, embedding, evaluation, maintenance job | 2 | 10% | no | 23:00 to 07:00 local time |
| Maintenance | maintenance job, evaluation | 1 | 20% | no | any time |

At 07:00 the overnight window has already ended. Hours 23, 0, 3 and 6 are inside it.

Gaming and Low resource refuse every workload even when nothing else is running. The refusal names the mode and says it allows 0 concurrent local runs. Creative refuses interactive AI and agent runs, and it admits one embedding or maintenance job. A second one waits. Balanced admits one interactive run and refuses the next. AI development admits two.

## Scheduling

Dispatch asks `baseCheck` in `src/lib/mission/host/agents-router.ts`. When the mode does not permit an agent run, or the clock is outside the mode's window, the check defers. The task stays queued. Dispatch answers `{ ran: [], stoppedBecause: "nothing_runnable" }`. It does not cancel the task and it does not create another one.

`routeTask` in `src/lib/mission/agents/model-routing.ts` sets `startsWork` to false on every result. A recommendation is advice. Choosing a model does not reserve a budget and does not start the job.

In Gaming and Low resource the recommendation is empty. Local work is refused because the mode admits nothing, and every cloud model is refused because those modes do not allow cloud escalation. In Balanced, routine coding work recommends the local model `qwen2.5-coder:7b` when that model is in the current runtime evidence. A cloud model that would cost money still needs `approve_budget` before it can start. Setting a budget is a separate owner action (`PUT /api/v1/agents/budgets`).

## The local model (Qwen via Ollama)

Ozo's small model is Qwen 3.5 4B, id `qwen3.5:4b-q4_K_M` (`ozoModel` in `src/lib/mission/workspace/ozo-route.ts`). It runs on the desktop's own Ollama, loopback only (`MC_WS_OLLAMA_LOOPBACK`, described in `docs/OZO.md`). Over the private relay the 4B is not used.

`createOzoLocal` in `src/lib/mission/host/ozo-local.ts` loads it only for a request: context 4,096, thinking off, temperature 0, `keep_alive` 30s. Idle holds no timer.

The gate checks three things, in this order:

1. `ozoLocalPolicy(mode).allowed`. This is true only for Balanced and AI development.
2. A heavy app (DaVinci Resolve, Remotion, Whisper).
3. The host's memory-pressure reading.

Creative, Gaming, Low resource, Overnight automation and Maintenance all fail the first check. Ollama is not contacted. The words Ozo shows come from `pausedMessage` in `src/lib/mission/workspace/ozo-route.ts`:

- Mode: `Local model paused in Creative mode: say which tool to use (for example "ask Codex to ..."), or switch to Normal mode.` Gaming and Low resource use the same sentence with their own name. Overnight and Maintenance say Paused.
- Ollama did not answer: `Local model is not running (Ollama did not answer): say which tool to use (for example "ask Codex to ..."), or start Ollama.`
- The model is not installed: `Local model is not installed on this computer (qwen3.5:4b-q4_K_M): say which tool to use (for example "ask Codex to ..."), or ask for it to be pulled with Ollama.`

There is no paid fallback. `run()` returns `{ kind: "offline" }` when the runtime throws, and `{ kind: "missing" }` when the named model is not installed. It does not call another provider.

`qwen4:latest` and `qwen2.5-coder:14b` are the desktop worker's larger models. Ozo's 4B path does not load them.

### Background passes

Low resource sets `ozoLocalPolicy().background` to false. Its note says "No local AI work and no background passes." `docs/OZO.md` says the same. No production code reads that flag. The local-model gate reads `allowed`, which is already false for Creative, Gaming and Low resource, so all three keep Qwen unloaded. Gaming sets `background` to true and still does not load the model.

What is enforced for Gaming and Low resource is: no workload is admitted, concurrency is 0, the whole VRAM reserve is kept, cloud escalation is off, and Qwen is not contacted.

## Budgets, gates and Global stop

`setMode` writes the `mode` row in `agent_control` and an audit line, `Agent operating mode changed`. It does not write budgets, gates, tasks, approvals, or `global_stop`.

Gates start closed (`register`, `schedule`, `execute` all false). Putting any mode, including a mode the composer does not show, leaves them closed. After the owner opens them, a mode change leaves them open. An unknown mode such as `turbo` is refused with HTTP 400 and the saved mode stays as it was.

Global stop starts released. A mode change leaves it released. Engaging stop (`PUT /api/v1/agents/stop`) cancels every unfinished task and releases reservations. Further mode changes leave the stop engaged and leave those tasks cancelled. Releasing the stop does not queue them again.

A task that is waiting for approval stays waiting through every mode. The pending approval can still be granted afterwards. A mode change does not grant it, deny it, or use it.

## Switching mode does not copy or drop a task

One queued task keeps its id and stays queued while the mode moves through Gaming, Low resource, Creative and back to Balanced. Dispatch in Gaming runs nothing and leaves that task queued. Dispatch in Balanced runs it once. A second dispatch does not run it again. A cancelled task from an earlier stop stays cancelled beside it. The task count does not grow and does not shrink.

## When Ollama cannot be reached

`ollamaSnapshot` in `src/lib/mission/ai/ollama.ts` builds the reading. If the version request throws, the snapshot is:

- `status`: `unreachable`
- `models`: `[]`
- `loaded`: `[]`
- `errors`: `["unreachable"]`

A timeout uses the same status and the same empty model lists. Its error code stays `timeout`, so a slow runtime is not described as a refused connection. A transport error that is not one of the named runtime errors is stored as unreachable. The snapshot lists no models from an earlier reading.

`runtimeSnapshot` in `src/lib/mission/ai/contracts.ts` refuses a snapshot whose status is not `reachable` and which still lists models or loaded models. The message is "an unreachable runtime reports no models". `ingest` in `src/lib/mission/host/ai-store.ts` parses that contract before it writes. A rejected snapshot changes nothing.

`explainLocalAi` in `src/lib/mission/ai/explain.ts` says the runtime "is unreachable". It does not add a "Loaded:" line. A runtime counts as current only when it is enabled, its status is reachable, and the reading is less than five minutes old (`runtimeFreshMs`).

The local brain, in Balanced, calls `models()`. If that call throws, the result is `{ kind: "offline" }` and `complete()` is not called.

Dispatch refreshes a runtime before it claims local work (`refreshEvidence` in `src/lib/mission/host/agents-router.ts`). A normal unreachable reading is a valid snapshot and is stored, so the new status replaces the old one. If storing the new snapshot throws, the previous snapshot is left in place. A stored unreachable snapshot is not treated as current. A previous reachable snapshot remains current until it is five minutes old.

## The desktop worker's Gaming

This is a different switch. The worker reports `Dev`, `Everyday` or `Gaming` (`workerModes` in `src/lib/mission/workers/protocol.ts`). It is not `gaming` and it is not Low resource.

`admit` in `src/lib/mission/workers/admission.ts` keeps RAM free on top of what the job needs:

| Worker mode | RAM kept free |
| --- | --- |
| Dev | 4 GiB |
| Everyday | 6 GiB |
| Gaming | 8 GiB |

A Qwen 4 job that just fits Dev is deferred in Gaming. The reason is "Gaming mode keeps 8.0 GB free". There is no force override. The same function still refuses a restricted executor (Codex, Gemini, Grok) in every worker mode, including when plenty of RAM is free, and it still refuses a subscription executor on a job the owner did not start. Those refusals are final (`defer: false`). A memory refusal is "try again later" (`defer: true`).

Footprints recorded on 6 December 2026, in the same file: Qwen 4 about 13.5 GB of RAM and 13.8 GB of VRAM; Qwen 2.5 Coder 14B about 2 GB of RAM and 10.5 GB of VRAM. Unknown models use a larger default rather than being treated as small.

The worker's mode does not call `setMode`, `setGates` or `setStop`.

## Tests

`src/lib/mission/resource-modes.test.ts` locks the table above, the local-model gate, routing, the worker headroom, an unreachable Ollama, and one temporary host that switches every mode.

Already covered elsewhere, and left as they are:

- `src/lib/mission/agents/agents.test.ts` admits by workload, concurrency, window and VRAM, and routes Gaming away from local and cloud.
- `src/lib/mission/workspace/ozo-route.test.ts` locks `ozoLocalPolicy` and the paused sentences.
- `src/lib/mission/host/ozo-local.test.ts` shows Creative, Gaming and Low resource do not contact Ollama.
- `src/lib/mission/host/agents-host.test.ts` shows Gaming defers a queued task, and Global stop cancels work and restarts nothing.
- `src/lib/mission/ai/ai.test.ts` and `src/lib/mission/host/ai.test.ts` cover an unreachable snapshot and a rejected ingest.
- `src/lib/mission/workers/workers.test.ts` covers the three RAM headrooms.

## NOT RUN

- No live Ollama. The unreachable checks use a fake transport that throws.
- No live Mission Control host. The mode-switch check uses a temporary data directory and closes it.
- The composer switch was not walked in a browser.
