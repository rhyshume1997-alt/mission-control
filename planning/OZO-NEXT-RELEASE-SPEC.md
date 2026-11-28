# Ozo local AI implementation specification

**Status:** Local inference direction approved in principle. This specification requires separate implementation approval.
**Baseline:** Mission Control v0.2.0, commit `2abadb2154e33908487b0effd0e21e61bc08895e`.
**Proposed release:** v0.3.0 as the next increment. The Ozo work moves ahead of the network increment in the original planning roadmap if approved.

## User outcome

An operator can open Ozo, choose an approved local model and a personality mode, have a streamed conversation, and return to that conversation later. A disconnected model host is shown clearly. Saved history stays readable while inference is offline.

Keep Ozo’s configurable display name, illustrated character and broken-ring navigation icon. The first increment covers text chat, history, controlled personal memory, mode selection and model selection. Voice, attachments, document retrieval, AI tools, action execution, hosted providers, model downloads and cloud fallback are outside this increment.

## Local inference

- **Proposed first adapter:** Ollama on the Windows RTX 5080 desktop. The Lenovo continues to host Mission Control, SQLite and the UI. Choose a provider version and verify its API and deployment details before implementation. CI uses only a deterministic fake provider on loopback.
- Expose one server-owned adapter behind separate Ozo and inference flags. Inference defaults off. Configure the provider endpoint through trusted deployment configuration outside the browser and database. Use a fixed, authenticated private route to one approved host. No caller-supplied URL, redirects, discovery, or generic reverse proxy. Validate host identity and pin the permitted origin. Reject public egress and fail closed on address or certificate changes.
- Build requests from known fields. The adapter can list locally installed models and stream text chat. Provider options and timeouts are server-owned. Provider errors return a small set of UI messages. Logs and diagnostics exclude prompts, responses, system instructions and provider credentials.
- Start with a single active generation for the host. Proposed ceilings are a 4 KiB user message, 8,192 input tokens including system instructions, 1,024 output tokens, 15 seconds to connect, 60 seconds without output and 5 minutes overall. Use a conservative tokenizer estimate until a model-specific tokenizer is verified. Enforce byte and token ceilings server-side. Trim the oldest complete turns before sending an over-budget context and tell the operator when earlier context was omitted. Keep trimmed turns in history.
- Stream through an authenticated, CSRF-protected POST using a bounded event stream. Events carry only text deltas, completion, cancellation or a sanitised failure. Abort upstream when the browser cancels, disconnects, or the module is disabled. A second generation receives a busy response. Never automatically retry or fail over. If the provider is unavailable, keep history accessible. An explicit retry uses a new request ID and references the existing user turn so history does not duplicate the prompt.


## Conversation history

- Add an additive migration using the existing SQLite migration runner. Scope conversation and turn queries by workspace and owner user ID derived from the session. First release access is operator-only. Preserve the existing role model and reject collector credentials. User identity, workspace and permissions come from the server, not request parameters.
- Store conversation ID, owner, title, timestamps, and default model and personality IDs. Store ordered turns with role, text, generation status and the effective model and personality preset version for that turn. Persist a server generation identifier and a client request ID unique within the conversation. Retrying the same ID after a lost response must return the existing generation status rather than start another request.
- Append the user turn and pending generation record atomically. Commit the completed response once. On stop or failure, mark the generation terminal and explicitly label any saved partial text. On restart, mark abandoned generations interrupted. Delete aborts active work and must prevent the late completion from recreating the conversation.
- Provide a paginated list, open, rename and delete. Render model responses as escaped text in the first release. Keep prompts and responses out of telemetry, notifications, the audit event payload, client storage and service-worker caches. Use a no-store response for conversation and inference routes.
- Proposed ceiling is 100 conversations per operator, 200 messages per conversation, and 20 MiB of text per operator. Display usage and refuse new writes cleanly at limits. No automatic history expiry in this draft. Deletion frees logical quota, while older encrypted backups can retain copies until their retention window expires.
- Full SQLite snapshots include conversations and must be treated as confidential. Rehearse a separate-volume restore with conversation data and the existing credential safeguards. Routine profile and telemetry restore retains the live conversation store. A binary rollback uses a verified v0.2.0 snapshot on a separate volume. The newer volume stays preserved with its WAL and SHM. Review restored accounts, clear sessions and revoke restored collector credentials before reopening access.

## Controlled personal memory

Memory is an optional collection of facts and preferences the operator explicitly saves. Conversation history remains separate. Ozo can use the current conversation without using personal memory. Persistent memory starts off and has a separate toggle under Ozo settings.

- The operator can add a memory manually or choose **Save to memory** on selected text. Show an editable preview and require confirmation. The model cannot create, edit, delete, approve, or silently extract memories. No background summarisation, automatic inference about the operator, or vector index.
- Store each entry separately in SQLite with its workspace, session-derived owner, plain text, category, timestamps and optional source-turn reference. Save only the selected text. A conversation may use memory only after the operator enables it for that conversation. For each turn, let the operator inspect and select the entries to include. Show which entries were sent with the turn.
- Treat memory as untrusted contextual data. Keep it separate from system policy and send it only to the approved local adapter. Memory content carries no permissions and cannot trigger an action, network request or other write. Do not store secrets as memory, and keep memory text out of logs, telemetry, notifications and audit payloads.
- Provide list, edit, forget and clear-all controls. Deleting an entry immediately prevents future retrieval. On edit, deletion or disabling memory, cancel active generations that used the affected entries before accepting more turns. Content already sent to the local provider or quoted in history and retained backups may still exist. The UI explains these limits before deletion. Deleting a conversation removes its source links without silently deleting separately confirmed memories.
- Apply the same operator-only workspace and ownership checks as history. Proposed ceilings are 100 entries per operator, 1 KiB per entry, five selected entries per turn and a 512-token memory budget within the overall context. Refuse new writes once full. Full encrypted snapshots include memory. Routine profile or telemetry restore leaves live memory intact.

## Personality modes

| Preset | Proposed behaviour |
| --- | --- |
| Balanced | Clear and practical with moderate detail. Default. |
| Concise | Lead with the answer, then provide essentials. |
| Coach | Explain reasoning and offer manageable next steps. |
| Technical | Include assumptions, trade-offs and implementation detail. |

Keep Ozo recognisably ridiculous across all four modes: playful, theatrically overconfident about harmless chores, and capable of a dry aside. An illustrative line is “The council of tiny ninjas has reviewed your to-do list. It recommends doing one thing.” Keep facts clear, drop the jokes during serious or sensitive exchanges, and avoid making up actions, certainty or measurements for the sake of a joke. Concise limits the banter, Coach uses it for encouragement, and Technical keeps it away from commands and critical details.

Store the selected preset per conversation and allow changes for future turns. Keep presets versioned and implemented server-side. The operator selects an allow-listed preset. A mode adjusts tone and response shape while keeping privacy, permissions, network policy and resource limits identical. Free-form system prompts and permission-bearing personalities are deferred.

## Model selection

- Present only models installed on the approved local host and explicitly allowed by the server. Show installed identity and availability, and provenance or resource estimates only when known. Never list an invented model or imply that an installed model fits the desktop.
- Prefer one explicitly configured default. Remember a model per conversation. Changing it affects future turns and leaves prior attribution intact. If a model disappears or goes offline, disable Send for that selection and let the operator explicitly choose another approved model.
- Review the initial model and context budget after measuring the actual desktop, including VRAM headroom alongside the normal Windows session. Keep model installation and updates outside Mission Control.

## Character and activity states

Use the approved illustrated ninja portrait and retain the existing broken-ring navigation icon. The configurable display name defaults to Ozo. Renaming changes labels only. Continue using approved local assets with a still fallback. Preserve reduced-motion support and readable status text.

| State | What drives it |
| --- | --- |
| Idle | No active generation, completion, cancellation or offline. Offline also displays a distinct text status. |
| Thinking | The server accepted a generation and is waiting for the first text delta. |
| Responding | The server is streaming text for that generation. |
| Listening | Reserved for real microphone capture in a later release. |
| Executing | Reserved for an approved action reported by a future authorised executor. |

Keep the last two states available only as labelled development previews in this release. Model output, personality, memory and animation assets cannot change the authoritative state, grant permission or start work. Late provider events after cancellation must not reactivate the animation.

## Acceptance gates

| Area | Required evidence before release |
| --- | --- |
| Offline and cancellation | Simulate an offline provider, timeout, malformed stream, client disconnect and mid-stream flag change. Each generation ends cleanly, no cloud traffic occurs, and history remains readable. |
| Access and network | Viewer, collector and another account cannot read or write history or invoke inference. Cross-origin requests, endpoint substitution and redirects fail closed. An inbox or approval change cannot start generation. |
| Persistence and quotas | Verify SQLite upgrade, owner-scoped pagination, duplicate request IDs, deletion during generation, interrupted restart, quota limits and backup restore. Verify that none of the sensitive content enters audit logs. |
| Memory | Verify opt-in, explicit confirmation, owner isolation, quotas, selection visibility, disabled behaviour, editing and deletion, cancellation on revocation, and backup boundaries. Memory content cannot create another memory or change authority. |
| Interaction | Verify model and preset selection, attribution of old turns, error and retry states, keyboard control, reduced motion, and desktop, tablet and phone layouts. |
| Physical commissioning | Separate operator approval and measured session on the Lenovo and Windows desktop. Verify private connectivity, no fallback and acceptable latency, RAM and VRAM under representative load. Physical tests are outside the implementation authorisation. |

Implementation order after review is permissions and migration, fake adapter and persistence, UI and streaming, then a separately approved local-provider commissioning rehearsal. Any live or external activation needs its own approval.

## Decisions for review

1. Bring local Ozo inference forward to v0.3.0.
2. Use Ollama as the first adapter and agree on its private transport and first supported model.
3. Confirm the four presets, Ozo’s comic voice, operator-only history and the explicit memory selection flow.
4. Approve or revise the proposed request, concurrency and history limits before implementation.

[Platform foundation and rollback](https://github.com/rhyshume1997-alt/mission-control/blob/2abadb2154e33908487b0effd0e21e61bc08895e/docs/PLATFORM-FOUNDATION.md) · [Planning PR #2](https://github.com/rhyshume1997-alt/mission-control/pull/2)
