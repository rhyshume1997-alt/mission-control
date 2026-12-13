# Ollama did not answer

Ozo says **Local model is not running (Ollama did not answer)** when its small local model cannot be reached. That sentence is the `offline` reason in `pausedMessage` (`src/lib/mission/workspace/ozo-route.ts`). It is not the sentence for a missing model, a paused mode, a heavy app, or low memory. Those use different words.

This note says how Mission Control and the desktop worker find Ollama, the likely causes in order, and how to run the read-only check. The check was not run against the live desktop while this note was written.

## Where the call goes

Ozo's model name is `qwen3.5:4b-q4_K_M` (`ozoModel` in `src/lib/mission/workspace/ozo-route.ts`).

| Who | Address | What it calls | Time limit |
|---|---|---|---|
| Ozo, when Mission Control is on the same computer | `MC_WS_OLLAMA_LOOPBACK`, and only if that is `http` on `127.0.0.1`, `localhost` or `[::1]` | `GET /api/tags`, then `POST /api/chat` for a real request | 8 seconds for the model list, 60 seconds for the chat |
| Ozo, when that setting is unset, or Mission Control is a preview or a simulation | nowhere | the `offline` sentence is returned with no call | none |
| Desktop worker | `worker.json` `executors.ollama.endpoint`, default `http://127.0.0.1:11434` | `GET /api/version` and `GET /api/tags` while it checks in; `POST /api/chat` for a job | 5 seconds for the check-in, then the job's own limit |
| AI Models probe | the runtime address saved by the operator, private addresses only | `GET /api/tags` (and version, ps, show) | the probe transport's own timeout |

`qwen2.5-coder:14b` and `qwen4:latest` are other local models. Ozo does not use them for this path. `qwen4:latest` is the larger model, not the 4B. A name counts as a Qwen 4B only when it says `4b` as its own size (`qwen3.5:4b-q4_K_M` does; `14b` does not).

The worker offers a model only when it is both installed and listed in `worker.json`. This check does not open `worker.json`.

## Likely causes, in order

1. **Mission Control is not pointed at this computer's loopback.** `MC_WS_OLLAMA_LOOPBACK` is unset, or Mission Control is running on the homelab. Ozo then has no local client and prints the sentence without calling Ollama. A pass on the desktop does not mean the homelab can see it. Over the private relay, the 4B is not used.
2. **Ollama is not running.** No `ollama.exe` (and no running Ollama service). The model list throws, and that becomes `offline`.
3. **Ollama is listening somewhere else.** `OLLAMA_HOST` is not `127.0.0.1:11434`, so nothing accepts the address Ozo and the worker use. A listener on a Tailscale address alone does not answer `127.0.0.1`.
4. **`GET /api/tags` does not succeed in time.** Ozo waits 8 seconds. The worker's check-in waits 5 seconds. A timeout, a connection refusal, a non-OK status, or a body that is not JSON is `offline` for Ozo. The worker marks Ollama unverified and offers no models.
5. **The 4B model is missing, or it is marked remote.** The sentence then is **Local model is not installed**, not "did not answer". A tags row with `remote_host` or `remote_model` is left out, so it counts as missing even if the name matches. `qwen2.5-coder:14b` and `qwen4:latest` do not satisfy this check.
6. **The chat itself failed.** If the list works and the model is installed, a later `POST /api/chat` that throws inside the 60 second budget is still reported as "Ollama did not answer", unless you cancelled it (that one says it did not answer in time). This check does not send a chat, so it cannot show that case.

A different sentence means a different cause: Creative, Gaming or Low resource mode; DaVinci Resolve, Remotion or Whisper running; or low memory. Those are pauses. They are not an Ollama outage.

## Command

On the desktop, from the Mission Control repo:

```
node scripts/diagnose-ollama.mjs
```

That uses `http://127.0.0.1:11434`. An optional argument is accepted only when it is that same origin (`localhost` and `[::1]` count). Any other address is refused and is not contacted.

The script reads the process list, `sc query Ollama`, and `netstat`. It then sends one `GET /api/tags` with redirects refused and an 8 second limit. It prints one line per check and a final `RESULT`. It does not start Ollama, pull a model, send a chat, or write anything.

## What each line means

| Line | Pass | Fail |
|---|---|---|
| `base` | The address is the loopback origin Ozo allows. | Ozo would not call this address. Nothing was requested. |
| `process` | `ollama.exe` is in the process list, or the Ollama service reports RUNNING. A stopped service is fine when the app is running. | Neither is true. Start Ollama yourself. This script will not. |
| `port` | Something is listening on port 11434 on loopback (`127.0.0.1`, `0.0.0.0`, `[::1]` or `[::]`). | Nothing is, or the listener is not on loopback, so `127.0.0.1:11434` cannot connect. Check `OLLAMA_HOST`. |
| `tags` | `GET /api/tags` returned a successful HTTP status. | It timed out, refused the connection, or returned an error. This is the direct "did not answer" case. |
| `round-trip` | The tags call finished, and the line is how many milliseconds it took. A slow success is still a pass. | There is no time because the call did not succeed. The tags line says why. |
| `model` | `qwen3.5:4b-q4_K_M` is in the list and is not a remote alias. | It is absent, the body was unreadable, or the row is remote. The line lists what is installed. Another Qwen 4B name is mentioned and still fails, because Ozo asks for this exact name. |
| `RESULT` | Every line passed. | One or more lines failed. |

Exit code 0 means `RESULT pass`. Exit code 1 means `RESULT fail`.

## Not a fix

A pass means this computer's loopback Ollama answered and has the 4B model installed. It does not change Mission Control's setting, the worker file, or a mode that is pausing the model. A fail names the first broken check. The script does not repair it.
