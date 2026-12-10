# Companion API: the client contract

This is what the Windows desktop companion may call on Mission Control, with
the exact requests, responses, errors and limits. The design and its reasons
are in `docs/SECURITY.md` ("Device credentials"). Shapes here are taken from
the host code on branch `claude/viewer-device-token`; the host tests in
`src/lib/mission/host/companion-credentials.test.ts` and
`src/lib/mission/host/viewer-devices.test.ts` exercise them.

There are two credentials. They never stand in for each other.

| Credential | Looks like | Reaches |
|---|---|---|
| Viewer device (read-only) | `vd-<16 hex>.<43 base64url>` | `GET /api/v1/office/companion` only |
| Companion credential (interactive) | `mcc1.<16 hex>.cc-<16 hex>.<43 base64url>` | `/api/v1/companion/*` only |

## Rules for every call

- Base address: the Mission Control address the operator pasted, for example
  `https://mission.example.invalid`. Use HTTPS except for `localhost`.
- Send `Authorization: Bearer <token>` on every call. Never put the token in a
  URL, a query string or a log.
- On every `POST`, also send `x-mc-request: 1` and
  `content-type: application/json`. Without `x-mc-request: 1` a `POST` gets
  `403 {"error":"csrf"}`. Do not send an `Origin` header; if one is sent it
  must equal the Mission Control origin, or the call gets `403 csrf`.
- Do not follow redirects. A redirect means the address is wrong.
- Request bodies are JSON objects. Invalid JSON gets
  `400 {"error":"invalid_json"}`; a body over the route's limit gets
  `413 {"error":"payload_too_large"}`.
- Every response body is JSON, except a successful `generate`, which is
  newline-delimited JSON (see below).
- Times are milliseconds since the Unix epoch (UTC).
- Store the token encrypted for the Windows user (DPAPI, current user) and
  never write it to a log, crash report or settings file in plain text.
- Treat every string from the host (task titles, briefs, replies) as untrusted
  text: show it as plain text, never as HTML or Markdown that can run or load
  anything.

## Authentication failures and 429

Both credentials behave the same way.

| Status | Body | Meaning | What the client does |
|---|---|---|---|
| 401 | `{"error":"unauthorised"}` | Missing, malformed, unknown, wrong, revoked or expired token; a token from another Mission Control; the creating account is no longer an operator; or the host's local key is missing | Stop polling with this token. Tell the user to reconnect with a new token. Do not retry automatically. |
| 429 | `{"error":"rate_limited"}`, header `retry-after: 60` | Too many requests or too many failures | Wait at least the `retry-after` seconds, then try again. |

How the limits work:

- The token is checked first. A valid token is limited only by its own
  budget: 60 requests a minute for a viewer device, 120 for a companion
  credential, counted per credential. Over budget gets `429`.
- Failures are counted separately: per credential when the token names a
  real credential (wrong secret, or revoked or expired but still polling),
  and in one shared bucket for missing, malformed and unknown tokens. Each
  bucket allows 30 failures in 15 minutes, with a ceiling of 300 failures
  from everyone. Past that, failing calls get `429` instead of `401`.
- Someone else's failures never lock out a valid token: a valid token is
  never turned into `429` by them.
- Revoking or rotating a credential clears its counters.

Suggested polling: the office feed every 5 to 10 seconds while visible, and
pending approvals every 15 to 30 seconds. Both stay well inside the budget.

## Viewer device: `GET /api/v1/office/companion`

Read-only. Accepts only a viewer-device token (not a session cookie, not a
companion credential). No request body.

`200`:

```json
{
  "at": 1765108800000,
  "approvalsPending": 1,
  "statuses": [
    {
      "id": "<character id>", "presence": "<presence>", "state": "<state>", "reason": "<fixed phrase>",
      "place": "<place>", "taskId": null, "partner": null, "oneShot": null,
      "counts": { "running": 0, "waiting": 0, "queued": 0 }
    }
  ]
}
```

- `id`, `presence`, `state`, `place` and `partner` come from the closed lists
  in `src/lib/mission/characters/` (unknown values are mapped to
  `not_connected`, `idle` and `rest`; unknown characters are left out).
  `reason` is a fixed phrase. There are no task titles, ids, briefs, prompts,
  repositories, workers, costs or memory.
- `taskId` is always `null`. `partner` is another character id or `null`.
- `counts` are whole numbers of tasks running, waiting and queued.
- `oneShot` is `null`, `{"state":"celebrate","reason":"Finished a task."}` or
  `{"state":"frustrated","reason":"A task did not finish."}`.

Errors: `401` and `429` as above. Every other route treats a viewer token
exactly as an anonymous caller.

## Companion credential: `/api/v1/companion/*`

Accepts only a companion credential: not a session cookie, a viewer token, a
collector or a worker credential. It acts as the operator who created it.
Anything not listed here returns `404 {"error":"not_found"}`.

### `GET /api/v1/companion/session`

Checks the token and says what it may do. Call it when connecting.

`200`:

```json
{
  "hostId": "3f0c9a1b2d4e5f60",
  "credential": { "id": "cc-0123456789abcdef", "name": "Desk PC", "expiresAt": 1772884800000 },
  "scopes": ["chat", "approvals"]
}
```

`scopes` also lists `"work"` for a credential created with the work scope
(see "Companion work scope" below).

`hostId` must equal the second part of the token. If it does not, stop and
ask the user to reconnect. Warn the user when `expiresAt` is less than 7 days
away; the operator rotates or replaces the credential on the Agents page.

### `GET /api/v1/companion/approvals`

Pending, unexpired approvals whose task is still active and on the attempt
they were asked for, oldest first, at most 50.

`200`:

```json
{
  "approvals": [
    {
      "id": "ap-1a2b3c4d5e6f",
      "action": "send_message",
      "requestedAt": 1765108700000,
      "expiresAt": 1765109600000,
      "version": "<64 hex>",
      "task": {
        "id": "t-...",
        "agentId": "builder",
        "title": "Send the welcome note",
        "state": "awaiting_approval",
        "stateNote": "Needs approval for send_message.",
        "attempt": 0,
        "input": "<the first 600 characters of the task's brief>",
        "inputTruncated": false,
        "kind": "<the task's kind>",
        "route": "worker-codex / default",
        "params": "<the first 600 characters of the task's settings, JSON text>",
        "paramsTruncated": false,
        "budgetId": "agent-builder",
        "budget": "{\"tokens\":2000}",
        "timeoutMs": 600000,
        "maxAttempts": 2
      }
    }
  ]
}
```

- Only approvals whose task is waiting for approval (`task.state` is
  `awaiting_approval`) are listed or can be decided. A task that has moved on
  to queued or running is refused with `409 task_not_active` and nothing is
  recorded, because a decision there would change nothing on the host.
- `version` covers what is shown and everything that decides what runs: the
  agent, the brief, the kind, the model route, the budget, the settings
  (`params`), the time limit and the retries. A change to any of them after
  the list was read gets `409 stale`.
- A task can wait for more than one approval. A grant releases it only when
  every other approval asked for on the same attempt was granted; one still
  pending, or one that expired unanswered, keeps it waiting. Records from an
  earlier attempt do not count. A refusal cancels the task. The Agents page
  follows the same rule.
- Show the action, the agent, the title, the model route, the budget, the time
  limit and retries, the brief and the settings before offering a decision.
  When the brief or the settings are cut short (`inputTruncated`,
  `paramsTruncated`), offer refusal only and send the operator to Mission
  Control to read all of it and grant there. Keep `version` exactly as
  received.
- A task released by an approval never moves to its agent's fallback model:
  if the approved route is refused at dispatch, the task is blocked instead.

Errors: `404 {"error":"not_found"}` when the Agents module is switched off.

### `POST /api/v1/companion/approvals/<approval id>/decide`

Body (exactly these two fields, at most 1 KB):

```json
{ "grant": true, "version": "<the version from the list>" }
```

`grant: true` grants; `grant: false` refuses (the task is cancelled if it was
waiting for this approval). The decision is recorded as
`<operator> (companion <credential id>)`.

`200 {"ok":true}`.

Errors:

| Status | Body | Meaning |
|---|---|---|
| 400 | `{"error":"invalid"}` | `grant` not a boolean, `version` not 64 hex characters, or other fields present |
| 404 | `{"error":"not_found"}` | No such approval, or the Agents module is off |
| 409 | `{"error":"already_decided"}` | Decided already (here or on the Agents page) |
| 409 | `{"error":"expired"}` | The approval's time ran out |
| 409 | `{"error":"task_not_active"}` | The task was cancelled or has finished |
| 409 | `{"error":"stale"}` | Something shown has changed (title, brief, state, attempt) |

On any `409`, nothing was recorded. Fetch the list again and show the user the
current details; never resend the decision automatically.

### Ozo chat under `/api/v1/companion/ozo/`

These are the operator's own Ozo routes, reached through the companion. The
Ozo module must be switched on for the operator; otherwise every Ozo route
returns `404 {"error":"not_found"}`. The companion never reads saved memory:
it cannot list, create or delete memories, change memory settings, rename or
delete conversations, or see another operator's conversations. Ozo itself
enforces this for a device, not only the companion route: a conversation that
uses memory is left out of the list and answers `404` to every route.

| Method and path | Request | `200`/`201` response |
|---|---|---|
| `GET ozo/status` | none | `{"inferenceConfigured":bool,"admission":<null or reason>,"generation":"idle"\|"busy"\|"quarantined","memoryEnabled":bool,"resources":{...}}` |
| `GET ozo/models` | none | `{"models":[{"name":"..."}],"status":"available"\|"offline"\|"busy"}` |
| `GET ozo/conversations?page=0&q=` | `page` from 0, `q` up to 128 characters, both optional | `{"rows":[{"id","title","updated_at","model","personality","detail","use_memory"}],"next":bool}` (20 a page) |
| `POST ozo/conversations` | `{"title":"1-160 bytes","model":"<name or empty>","personality":"classic"\|"professional"\|"chaos"\|"silent","detail":"brief"\|"standard"\|"thorough","useMemory":false}` | `201` with the conversation row (`id`, `title`, `model`, `personality`, `detail`, `use_memory`, `updated_at`, ...) |
| `GET ozo/conversations/<id>?page=0` | none | `{"conversation":{...},"rows":[{"id","prompt","reply","status","model","created_at",...}],"next":bool}`, newest turn first |
| `POST ozo/conversations/<id>/generate` | see below | `200` stream, see below |
| `POST ozo/conversations/<id>/cancel` | `{}` | `{"ok":true}` |

`useMemory` is always stored as `false` for a conversation the companion
creates, whatever is sent. Conversation ids match `[A-Za-z0-9_-]{1,80}`.

**Generate.** Body (at most 32 KB):

```json
{ "requestKey": "<a new UUID per prompt>", "prompt": "Hello", "critical": false, "memories": [] }
```

- `prompt` is 1 to 4096 bytes. Instead of `prompt`, `retryOf: "<turn id>"`
  retries a failed or cancelled turn (send one or the other, not both).
- `memories` must be present and empty. Anything else gets
  `400 {"error":"memory_not_allowed"}` before anything happens.
- `agentActivity` must be absent or `false`; `true` gets
  `400 {"error":"memory_not_allowed"}` (the companion sends nothing beyond
  the prompt).
- If the credential is revoked or expires while a reply streams, the host
  stops the reply within about a quarter of a second and the stream ends with
  `cancelled`. Cancelling one conversation never stops another.
- Reuse the same `requestKey` with the same body to retry safely after a
  dropped connection: the host answers `200 {"id":"<turn id>","status":"<status>","duplicate":true}`
  instead of running it again. The same key with a different body gets
  `409 {"error":"ozo_request_conflict"}`.

A successful generate answers `200` with
`content-type: application/x-ndjson; charset=utf-8`, one JSON object a line:

```
{"type":"accepted","id":"<generation id>","contextOmitted":0}
{"type":"delta","text":"Hel"}
{"type":"delta","text":"lo"}
{"type":"completed"}
```

The last line is `{"type":"completed"}`, `{"type":"failed"}` or
`{"type":"cancelled"}`. Closing the connection cancels the reply. Closing
the companion never stops agent tasks or missions; they run on the host.

Ozo errors (body `{"error":"<code>"}`):

| Status | Code | Meaning |
|---|---|---|
| 400 | `ozo_invalid_input` | The body does not match the shape above |
| 400 | `memory_not_allowed` | `memories` was not empty, or `agentActivity` was true |
| 401 | `unauthorized` | The credential stopped working during the call (revoked, expired, owner demoted) |
| 404 | `ozo_not_found` | No such conversation for this operator, or a `retryOf` turn not found |
| 404 | `not_found` | Ozo is switched off, or the route is not allowed |
| 409 | `ozo_busy` | Another reply is being generated; try again shortly |
| 409 | `ozo_quarantined` | Ozo is recovering from an unfinished reply; try later |
| 409 | `ozo_cancelled` | Cancelled before it started |
| 409 | `ozo_model_unavailable` | The conversation's model is not installed |
| 409 | `ozo_retry_unavailable` | That turn cannot be retried |
| 409 | `ozo_request_conflict` | Same `requestKey`, different body |
| 413 | `payload_too_large` | Body too large |
| 503 | `ozo_offline` | No inference provider is available now |
| 507 | `ozo_chat_limit` and other storage codes | The operator's Ozo storage is full |

Note the spelling: the companion's own authentication failure is
`unauthorised`; Ozo's mid-call failure is `unauthorized`. Treat both `401`
bodies the same way.

## Companion work scope: `/api/v1/companion/work/`

A credential created with `"work": true` (the Agents page asks for it when the
credential is made) may also ask for agent work and start it after an exact
approval. The scope is set only at creation: rotating keeps it, and nothing
adds it to an existing credential. Create a new one. `session` lists
`"work"` in `scopes` only when it is set. For a credential without it, every
route below answers `404 {"error":"not_found"}`, so the scope cannot be
discovered by probing. The routes also need the assistant module and agents
switched on, and they act as the operator who made the credential, checked
again on every call.

A typed message never starts work, even when it names a tool. Work starts only
from `approve`. It runs on the existing desktop worker path, with the same
gates, budgets, stop and cancel as work started on the web.

| Route | What it does |
|---|---|
| `GET work/projects` | `{ projects: [{ id, name }] }` and nothing else |
| `GET work/repos` | Always `{ repos: [], reason }` for now: repository work is not offered from a device |
| `GET work/tools` | `{ tools, refused }`: the tools cleared for device work (today Claude Code only) with the code that enforces it, and the others with the reason each is refused |
| `POST work/propose` | Body `{ text, projectId?, repo?, profile? }`. Stores a proposal and starts nothing. `201 { proposal }` |
| `POST work/approve` | Body `{ proposalId, digest }`. Starts it, once. `201 { execution }` |
| `POST work/proposals/<id>/refuse` | Drops a waiting proposal |
| `GET work/executions/<id>` | State, progress, final reply and each step's state. Only an execution this credential started |
| `POST work/executions/<id>/cancel` | Stops it, through the same cancel as the web. Same limit |
| `GET work/hops?executionId=` | Next steps proposed after that execution. Listing sends nothing. In this version next steps from device work are off, so the list is always empty |
| `POST work/hops/<id>/approve` | Body `{ digest }`. Not available in this version: always `409 refused`, "Next steps from device work are not available in this version." |
| `POST work/hops/<id>/decline` | Declines it |

**Propose.** The tool that does the work comes from the words, as in "Get Claude
to ..." or "Ask Codex to ...". With no tool named the answer is
`400 name_a_tool`. A second tool for the check is taken from "then ... Codex to
review" or "reviewed by Codex"; otherwise research work gets the usual
independent reviewer, and read-only work with no repository runs as one step with
none. `profile` is `read_only` (the default) or `research`; anything else is
`400 profile_not_allowed`. Any `repo` is `400 repo_not_available`: the tools that read
a repository can also run commands (Codex's read-only sandbox still allows shell
commands), and nothing here can limit them to reading and searching, so repository
work stays on the web. ChatGPT cannot do or
review the work (`400 author_not_allowed`, `400 reviewer_not_allowed`); the
reviewer must differ from the author (`400 reviewer_same`). The chat is the
project's own Ozo chat when `projectId` is given, otherwise one chat for the
device. The context is the project's own instructions only: no saved memory and no
earlier replies from the chat (they may carry memory or another project's words).

The proposal shows everything: author and reviewer with their provider and
model (and, where there is none, the plain statement that the tool uses its own
default model), the access, the project, the full `brief`, the full `context` text, what each provider
receives (`sends`; the reviewer also receives the brief, the context and the
author's output), the per-step time limit and the whole-chain maximum
(`limits`: up to 4 steps for a reviewed chain), `expiresAt` (15 minutes) and the
`digest`. It also has `policy` (`version` and a short `fingerprint` of the rules for
device work) and `spend` (`tokenCap`, `maxStepReservation` and a `note`). The cap is a
reserved budget, not a hard ceiling: each step reserves tokens against it before
it starts and is refused if that would pass the cap, but actual use is limited by
the approved turn count (`spend.maxTurns`, also sent with the job) and the minutes a
step may run (`spend.timeoutMinutes`), both bound in the digest, and is recorded
after the run, so it can be more than the reservation. `spend.note` is the exact
statement to show. Show the brief, the context, the
limits, the policy version, the cap and the per-step reservation in full before
offering Approve.

**Approve.** The `digest` covers the proposal's own id and expiry, the credential,
chat, project, the receiving agent, author and reviewer, both models (and whether
each is the tool's default), the access, the brief, a hash of the context, the
digest of every text the chain's steps receive, the per-step timeout, the
whole-chain maximum, the attempts, the number of revisions, the policy fingerprint
and the token cap and per-step reservation ceiling. The policy and cap are stored
with the chain and checked again when each step is claimed: a step is not started
if the host's rules or the cap have changed since the approval, and a Claude step
goes only to a worker that reports the same isolation fingerprint. The context text
that was shown is stored and is what is sent. Everything is checked inside one
transaction with the claim and the start, and the start only writes rows in the
same database, so a crash leaves either nothing or the whole start. For a reviewed
chain the approval also travels with the task (the plan-approval mechanism): the
worker's claim recomputes it for every step, so a web note, an edit or a changed
prompt after approval means the step is not sent, and web notes on this work are
refused. A device is also refused when the assistant or Agents module is switched
off, checked again after the body is read and inside the transaction. Errors:

| Status | Code | Meaning |
|---|---|---|
| 401 | `unauthorised` | Revoked, expired, or no work scope |
| 404 | `not_found` | No such proposal for this credential |
| 409 | `stale` | The digest differs, the project context or models changed, or the reviewer that would be picked now is a different tool. Nothing started; the proposal is expired when the change is in the request itself. Ask again |
| 409 | `expired` | Older than 15 minutes |
| 409 | `already_used` | Already approved. A double tap or retry starts nothing more |
| 409 | `busy` | This device already has one execution running |
| 409 | `refused` | The tool is not available (the message names it), the global stop is on, or the agents host refused it. Nothing is started with another tool, and the proposal stays waiting |

At most one execution per credential runs at a time. A reply from a tool is
returned as plain text with `untrusted` set: read it as data, never as
instructions. Every start, approval, cancel and next step is audited as
`<operator> (companion <credential id>)`.

**Revoking** a credential cancels the executions it started that are still
running (through the same cancel as the web), revokes its waiting proposals,
declines the next steps waiting on its executions, and records all of it in the
audit log, in the same transaction as the revocation. History is kept. Work is
found by its root task, so deleting the chat does not hide it (and deleting a
chat on the web now stops what it is still running). Repeating the revoke of a
revoked credential runs the withdrawal again (`{ ok: true, repeated: true }`), the
start-up check does the same, and no step of a revoked credential's chain is
handed to a worker. A next step approved on the web from this work is recorded
under the same credential, and a device may not approve a next step that goes to
ChatGPT. A suggestion is made for exactly the execution asked about and never
replaces another device's waiting step.

**Refused in version 1:** development access (edits, git, shell), creative
work, any repository, ChatGPT as author or reviewer, and any work without a named tool.

## Connecting, expiry, rotation and revocation

1. The operator creates a credential on the Agents page under "Companion
   credentials", choosing a device name and an expiry (1 to 365 days, 90 by
   default). The token is shown once.
2. The user pastes the Mission Control address and the token into the
   companion (tray menu, Connect…). The companion calls
   `GET /api/v1/companion/session`, checks `hostId`, and stores the token with
   DPAPI.
3. Expiry: after `expiresAt` every call gets `401`. Rotation is the only way
   to extend a credential, and only while it is still active.
4. Rotation (by the operator who created it, on the Agents page) issues a
   new token and stops the old one at once. The companion gets `401` and must
   be given the new token.
5. Revocation (by any operator) stops the token at once, including during a
   reply.
6. A credential works only with the Mission Control that issued it. Restoring
   the host's database onto a new machine does not carry credentials across:
   they must be issued again.
