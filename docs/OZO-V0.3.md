# Ozo v0.3 draft · implementation, threat model and rollback

**Scope:** v0.2.0 foundation plus operator-owned local chat, saved conversations
and controlled personal memory. Development and CI use deterministic fixtures
or offline mode. The inference flag defaults off. This branch is for review.

## Provider contract and private transport

The first adapter pins **Ollama 0.40.19**. The tagged upstream Go contract
was reviewed before implementing the adapter. It defines `GET /api/version`,
`GET /api/tags`, `POST /api/show` and streamed `POST /api/chat`. The adapter
expects bounded JSON from metadata routes and NDJSON from chat. It validates
the installed model name and manifest digest, rejects remote model metadata,
and checks the model’s declared context and completion capability. The
version pin resolves to upstream commit
`8ae8acb81afba9c3c67adf08190964eb7d1207ef`. The tagged `ChatRequest` defines
`model`, `messages`, `stream`, `think`, `truncate`, `shift`, `keep_alive`
and `options`. Ozo sends `stream: true`, `think: false`, `truncate: false`,
`shift: false`, `keep_alive: "5m"` (was `0` until the owner chose a 5-minute warm-up on 6 December 2026), `options.num_ctx: 8192` and
`options.num_predict: 1024`. The tagged handler streams newline-delimited
`ChatResponse` records with model and message fields, `done`, and terminal
reason and usage metrics when supplied. Ozo accepts only `stop` or `length`
with both prompt and output counts in bounds. Missing or incompatible
metrics fail closed. Only text deltas reach the
browser. [Tagged API types](https://github.com/ollama/ollama/blob/v0.40.19/api/types.go) ·
[Tagged server routes](https://github.com/ollama/ollama/blob/v0.40.19/server/routes.go) ·
[Tagged environment controls](https://github.com/ollama/ollama/blob/v0.40.19/envconfig/config.go)

The commissioning design has three boundaries.

1. The browser talks only to Mission Control using the existing HTTPS session
   and CSRF controls. Browser configuration has no endpoint or provider
   credentials. Ozo history, memories, model queries and inference require
   operator role, enabled assistant module, the matching session and the
   household workspace. Conversation and memory lookups include owner.
2. Mission Control connects to TCP 443 on one fixed private IPv4 address.
   A configured DNS name ending in `.internal` is used as the TLS identity
   and Host header. The connection uses the numeric address directly and
   bypasses DNS and proxy configuration. A private server CA, certificate
   hostname validation, exact SHA-256 leaf pin, and a dedicated client
   certificate are required. HTTP errors and redirects end the request.
3. An operator-managed mTLS relay must be bound to one private interface on
   the authorised desktop. Permit only the Lenovo source address in the
   firewall and narrow tailnet grants when applicable. Require the dedicated
   client identity and reject other certificates, even ones issued by a
   shared CA. Allow only the four exact method/path pairs above and forward
   them solely to Ollama on loopback. Terminate TLS at the relay and preserve
   streaming without buffering, HTTP redirects, compression or body logging.
   Ollama uses `OLLAMA_HOST=127.0.0.1:11434`, `OLLAMA_NO_CLOUD=1`,
   `OLLAMA_NUM_PARALLEL=1`, and `OLLAMA_DEBUG_LOG_REQUESTS=false`. Block
   internet egress from the relay and inference process. Block other local
   Ollama clients during commissioning to preserve the dedicated execution
   boundary. Model files and manifests must be administered offline across
   this trust boundary and remain fixed while Ozo is serving.

Future commissioning uses trusted service configuration. The v0.2-style
Compose deployment has no inference credential mounts or opt-in. No
deployment environment settings are changed by this PR.

| Setting | Meaning |
| --- | --- |
| `MC_OZO_INFERENCE` | `1` enables the adapter only in a separately approved deployment. Preview sessions and platform simulation suppress the real adapter. |
| `MC_OZO_HOST`, `MC_OZO_IPV4` | TLS identity and fixed private IPv4 of the authenticated relay. |
| `MC_OZO_CERT_SHA256` | Exact uppercase colon-separated leaf certificate fingerprint. |
| `MC_OZO_CA_FILE`, `MC_OZO_CLIENT_CERT_FILE`, `MC_OZO_CLIENT_KEY_FILE` | Readable private mounts for service credentials. Keep the key outside the checkout. |
| `MC_OZO_MODELS` | JSON array of at most 16 explicit local `name:tag` and raw SHA-256 `digest` pairs. No default production model. |
| `MC_OZO_PAUSED` | Server admission closes when set to `1`. The admission interface also reserves gaming, GPU pressure and desktop-offline reasons. No device polling or GPU probing is introduced. |

Before enabling inference on commissioned equipment, independently verify
certificate identity and rotation, denied access from other peers, relay
route restrictions, no provider egress, exact provider version and approved
manifest digest. Measure performance with the desktop’s actual RAM, GPU
and normal workloads before approving a model. Tagged contract review and
fake provider tests do not verify an installed relay or Ollama process.

## Generation lifecycle and quotas

The browser submits one CSRF-protected POST and receives capped NDJSON.
A request key and payload hash make exact retries idempotent per conversation.
Changed payloads conflict. An explicit retry of an unsuccessful turn
references its original user message. Generation and its output capacity
are reserved in the same SQLite transaction. Only one active generation
or metadata preflight for generation is allowed per process.

There is also a durable single upstream fence. Before an inference request
is sent, assume the provider may start work. A closed socket, abort, timeout,
malformed stream or unconfirmed upstream exit does not release the fence.
**Confirmed upstream termination** requires one fully validated terminal
frame, all response budgets satisfied, and clean completion of the HTTP
body. A terminal frame followed by extra bytes in any chunk, a duplicate
terminal frame, an over-budget delta or incomplete HTTP framing never
acknowledges termination. Ozo holds the terminal delta until it has checked
the whole body. The existing inactivity and overall deadlines bound this
wait.

**Successful response completion** also requires current authorisation and
durable recording of the completed turn. Confirmation is evidence about
the upstream generation. It grants no permission and does not by itself
mark the turn successful. If validation or cancellation leaves termination
ambiguous, retain the durable fence.
Ozo blocks further generations while quarantined, including after reboot.
There is no runtime force-unlock or retry loop.

A later recovery rehearsal must stop Mission Control, drain or stop the relay,
stop and verify termination of the dedicated inference worker, and prevent
any other caller from restarting work. After verified termination and an
encrypted backup, a trusted owner may clear only the `ozo_fence` row in the
offline database using `BEGIN IMMEDIATE; DELETE FROM ozo_fence; COMMIT;`.
Start the worker and app only after reviewing the connectivity, process,
and database state. Clearing the fence against a running or unverified
provider is unsafe.

| Limit | Enforcement |
| --- | --- |
| One active generation | Process admission plus a persistent SQLite fence before dispatch. |
| 4 KiB user message | UTF-8 content limit. HTTP JSON bodies have their own 32 KiB limit. |
| 8,192 input tokens | Provider combined context capped at 8,192 with automatic truncation and context shift disabled. The client’s deliberately conservative context estimate leaves room for output. Estimates are not token counts. Terminal prompt counts are checked when received. |
| 1,024 output tokens | Explicit provider generation option and terminal count verification. |
| Independent bytes | 24 KiB serialized messages, 16 KiB response text, 64 KiB per provider frame, 4 MiB total provider stream and bounded metadata. |
| Deadlines | 15 seconds to establish a connection. Metadata also has a 15-second per-request deadline. Generation has 60 seconds inactivity and five minutes overall. |
| Per operator | 100 conversations, 100 paired turn slots per conversation, 100 saved memories and 20 MiB logical budget. |
| Global | 64 MiB logical Ozo budget, including the reserved 16 KiB response allocation, saved partial replies, memory and row allowances. A 256 MiB guard covers the tracked database, WAL, SHM and rolling pre-restore snapshot. This guard is not a filesystem quota. |

Completed replies are stored once. Cancelled or failed replies may retain
bounded partial text. Revocation, memory changes and conversation deletion
discard the partial reply for the affected operation. A hard crash can lose
in-memory deltas. Pending rows become interrupted on start and release
their storage reservation. A late response cannot recreate a deleted
conversation. One app process per volume remains the supported configuration.

Ozo checks the session, role, module grant and resource admission before
dispatch, for each emitted delta and at a short polling interval during
generation. Selected memories are resolved under the signed-in owner before
dispatch. Editing, forgetting, clearing or disabling included memories
cancels affected generations. Previously received browser text, provider
buffers and old backups may retain copies. Ozo does not promise permanent
erasure from those locations.

## Conversation, character and memory

History stays available with inference disabled. Search conversation titles
and saved text, rename, delete, and paginate through conversations and turns.
Search uses SQLite’s basic case folding. History persists the model name and
digest, personality, preset version, independent detail setting and terminal
status. Model selection changes future turns only. Select an installed
approved model explicitly. There is no substitute or automatic failover.

Personal memory starts off. Enabling it globally and for a conversation leaves
individual entries unselected by default. Show the exact selected text before
send. A changed entry invalidates the selection and requires review before
it can be sent. Add memories manually or by reviewing selected turn text, then confirm.
Historical provenance stores entry identifiers without duplicating private
text. Its current content may have changed. Memories are untrusted user
context and cannot grant authority or change system policy.

Classic Ozo is the default. Professional Ozo, Chaos Ozo and Silent Ninja
change tone. Brief, Standard and Thorough are independent detail settings.
The prompt shares the same accuracy and security instructions in every
mode. The explicit critical-incident toggle applies the same professional
instruction across all personalities. All modes receive a professional
communication instruction for critical situations. A model can miss an
unmarked incident or fail to follow tone instructions, so this is not an
incident detection or safety guarantee.

Keep the approved portrait and broken-ring icon. The assistant selects
approved local assets using a presentation registry. Live state follows
the server’s stream. Listening and executing remain labelled simulations.
Preview gestures can blink, stretch, doze and celebrate without changing
authority or generation status. A still portrait and text status remain
available with reduced motion.

## Threat model

| Threat | Control and remaining dependency |
| --- | --- |
| Browser session theft or viewer escalation | Operator-only, owner-scoped APIs, current session and module checks during streams, no-store responses, no browser persistence. Existing private dashboard ingress and account hygiene remain required. |
| Endpoint substitution, DNS rebinding or intercepted requests | No caller endpoint, fixed private address, TLS with both identities and a leaf pin, exact relay route allowlist, no redirects. Firewall and relay settings require separate commissioning. |
| Remote inference or tool abuse | Local name and digest allowlist, remote metadata rejected, fixed request shape and no tools, commands, downloads or fallback. Relay/firewall egress rules cover provider-side behaviour. |
| Model output or memory masquerading as instructions | Untrusted text is rendered by React as escaped content and passed only as user context. It does not drive permissions, network requests or action state. |
| Slow or malformed stream and cancellation without acknowledgement | Byte and time limits, bounded output queue, terminal validation and durable fencing. An uncertain provider requires offline recovery. |
| Sensitive data in operational surfaces | No conversation text, memory, model errors, prompt or provider credentials in audit, telemetry or diagnostics. Keep gateway body logs and Ollama request logs off. Full snapshots contain private data and require encryption. |
| Storage or capacity exhaustion | Global and per-operator budgets include pending output. DB storage tracking is advisory to host free-disk controls. Quota accounting reads bounded application tables. Large-volume latency still needs measurement. |

## Migration and rollback

`0003_ozo.sql` is additive. Existing tables are unchanged. Take and
verify a pre-upgrade encrypted v0.2.0 snapshot. v0.2.0 refuses the upgraded
schema. Roll back the binary using the pre-upgrade snapshot on a separate
volume, keeping the newer volume and its WAL/SHM together. Before reopening
access, review restored accounts, clear sessions and revoke old collector
tokens. Routine profile and telemetry restore keeps current Ozo history
and memory. For snapshots above the browser backup limit, use the existing
offline maintenance CLI. Older encrypted backups may still contain copies of deleted
content. [Platform rollback](PLATFORM-FOUNDATION.md) · [Security and recovery](SECURITY.md)

## Verification and measurements

CI uses no physical GPU or live provider. The host suite injects fixed
local fixtures to cover concurrency, malformed data, resource exhaustion,
replay, revocation, interruption, memory deletion and redaction. Chromium
covers offline interaction, rename and history, memory confirmation, four
personality choices, independent detail, character previews and the phone
layout. Release commissioning still requires a separate authenticated relay
and real-model rehearsal. The actual v0.2.0 migrator was also exercised with
a disposable database, upgrade, old-binary schema refusal and separate-volume
snapshot recovery.

Run `node scripts/measure-ozo.mjs` with Node 22 after installing dependencies
to obtain the disposable-host resource samples below. This is a direct host
fixture, with a 4 KiB prompt and 16 KiB synthetic reply. It does not measure
model resources or peak usage.

| Disposable host stage (Node 22.23.5) | Process RSS | JS heap used | Tracked SQLite files | Logical Ozo bytes |
| --- | ---: | ---: | ---: | ---: |
| Idle | 128,823,296 B | 15,466,080 B | 304,696 B | 0 B |
| Prompt plus pending reservation | 129,085,440 B | 16,048,536 B | 354,136 B | 21,151 B |
| After synthetic reply | 129,085,440 B | 16,760,744 B | 391,216 B | 21,151 B |

These snapshots came from the isolated Linux workspace. They are not Lenovo
benchmarks or evidence about RTX 5080 utilisation. The Compose memory limit
remains 768 MiB.
