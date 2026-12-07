# Qwen Ops (versioned copy)

Qwen 2.5 Coder 14B on this desktop's Ollama, driven through OpenCode, taking operations from Mission Control and from a
local queue, and returning results graded from the real tool events. How it fits into Mission Control, the operation
list, the security model and the owner-run cut-over are in `docs/QWEN-OPS.md`.

| File | What it is |
| --- | --- |
| `ops-worker.mjs` | Mission Control's ops worker: enrol, claim, start check before each step, graded results |
| `ops/run-op.mjs` | The only way an operation runs: allowlist and parameter checks, then a fixed program; prints an evidence record |
| `ops/scripts/*.ps1` | The named read-only PowerShell scripts |
| `ops/probe.mjs` | The read-only probes (`health`, `worker`, `resources`, `homelab`, `config`) |
| `ops/toolcall-adapter.mjs` | The loopback adapter that turns Qwen's text tool calls into real ones (unchanged) |
| `qwen-ops.mjs` | The local file queue (`submit`, `serve`, `result`, `status`), as before |
| `supervisor.mjs` | Keeps the adapter, the runner and (once enrolled) the ops worker running; logon start as before |
| `lib/allowlist.mjs` | The closed list of operations and their parameter types |
| `lib/grading.mjs` | Grading steps from OpenCode's tool events |
| `lib/credential.mjs` | The Mission Control credential, encrypted with Windows DPAPI for the current user |
| `lib/config.mjs` | Reads `qwen-ops.local.json` (machine paths and hosts; no secrets) |

Not in the repository (see `.gitignore`): `qwen-ops.local.json`, `opencode.json`, `Modelfile`, and the `state`, `queue`,
`reports`, `workspace` and `data` folders. The owner's working `opencode.json` and `Modelfile` are copied in unchanged at
cut-over, with one added permission line.

Tests: `node --test tools/qwen-ops/test/*.test.mjs` (also part of `npm run test:mission`).
