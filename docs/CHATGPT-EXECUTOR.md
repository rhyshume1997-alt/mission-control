# ChatGPT executor

The desktop worker can print `chatgpt not available`, and the Agents page can show `chatgpt (not verified)`. This page lists the causes in the order to check them, and the steps that fix them. The only route is **Sign in with ChatGPT** in the OpenCode desktop app. An API key is refused. There is no fallback.

The diagnostic below is read-only. It does not sign in, store a token, call an API, change `worker.json`, or change what any executor is cleared to do.

## What those two sentences mean

| Where you see it | What it is | Where it comes from |
| --- | --- | --- |
| Worker log: `chatgpt not available` | ChatGPT is switched on, and its check did not pass. The reason is not printed on this line. | `workers/desktop/worker.ts`, `refreshInfo` |
| Agents page: `chatgpt (not verified)` | The same check. The page does not show the reason. | `src/components/mission/workers-panel.tsx` |
| Ozo, when you send work | If the stored reason starts with "needs sign-in", Ozo tells you to open the OpenCode desktop app and choose Sign in with ChatGPT. Any other reason is quoted. | `src/lib/mission/host/workspace-relay.ts`, `mustBeInstalled` |
| Chat tool list: `ChatGPT (needs sign-in)` | ChatGPT stays disabled until a worker reports it verified. | `src/lib/mission/workspace/chat-gates.ts`, `authorOptions` |

The heartbeat does store the reason (`src/lib/mission/workers/protocol.ts`, `executorInfo.reason`, written by `src/lib/mission/host/worker-store.ts`). Ozo reads it. The worker log line and the Agents page both drop it, so "not available" on its own does not say which check failed. That display gap is unchanged here. Use the diagnostic.

If ChatGPT is missing from the executor list entirely, it is switched off. That is a different line from "not available".

## How the worker decides

`workers/desktop/executors.ts`, `chatGptStatus`, then `chatGptExecutor.info`. The check gives up after 20 seconds and then says "OpenCode did not answer in time". Each question has its own limit:

1. `opencode-cli --version`, within 8 seconds. The version must be 2.4 or newer. The npm package (1.19.6, and anything older than 2.4) is refused. It cannot read the desktop app's sign-in.
2. `opencode-cli models`, within 15 seconds. At least one `openai/...` model must be listed. Ollama and OpenCode models do not count.
3. `opencode-cli auth list`, within 15 seconds. Only a ChatGPT plan sign-in counts (the line shows oauth, ChatGPT or subscription). An API key is a failure. Anything that is not recognisably that sign-in is a failure. No secrets are read from this listing.

Before a job starts, `chatGptExecutor.run` asks again and refuses unless the same check passed. The per-job file from `chatGptConfig` names the `openai` provider and no key, no endpoint and no `Authorization` header. `workers/desktop/env.ts` (`jobEnv`) never passes `OPENAI_API_KEY` or any other key into that process. A job is read-only, owner-started, and always a new session.

Recorded on 8 December 2026 (`docs/DESKTOP-WORKER.md`): the command line answered `opencode v2.4.5` and listed no `openai/` model, so the worker reported "needs sign-in". A real signed-in `auth list` has not been seen. If OpenCode words a genuine sign-in differently, ChatGPT stays off rather than risk billing.

## Causes, most likely first

1. **Not signed in** (checks `models`, then `sign_in`). This is the recorded state from 8 December 2026. No `openai/` model is listed, or `auth list` shows no OpenAI connection. The worker's reason starts with "needs sign-in".
2. **An API key is connected** (check `billing`). OpenCode has an OpenAI API key. The worker refuses it because that key is billed separately from the ChatGPT plan. It does not use the key. Remove the key and use Sign in with ChatGPT. Do not point the worker at a key instead.
3. **The command path is out of date** (check `binary`). The default path is one version folder, `%APPDATA%\ai.opencode.desktop\cli\2.4.5-x64\opencode-cli.exe` (`defaultChatGptCli` in `workers/desktop/config.ts`). An OpenCode update leaves that path empty. The diagnostic names the version folder that is there now.
4. **The old npm `opencode` is configured** (check `version`). Version 1.x, or anything below 2.4, cannot read the desktop app's sign-in. The command must be the desktop app's own `opencode-cli.exe`.
5. **The command did not start** (check `runs`). The file is there, but `--version` did not answer within 8 seconds (blocked, or slow the first time).
6. **The sign-in wording was not recognised** (check `sign_in`). `auth list` mentions OpenAI, but not as a plan sign-in and not as an API key. ChatGPT stays off.
7. **The check was too slow** (check `timing`). The three questions took longer than 20 seconds, so the worker reports "OpenCode did not answer in time" even when a slower check would have found the real reason. The diagnostic waits for each question and names every failure.
8. **ChatGPT is switched off** (check `config`). `executors.chatgpt.enabled` is not true, so the worker never lists it. You do not see "not available" for ChatGPT in that case. Pass `--config` so the diagnostic can see the switch. It still does not edit the file.

Clearance is not one of these causes. ChatGPT stays read-only, and it is never used for work started from a device. Passing every line clears nothing else. Codex, Gemini and Grok are unchanged.

## What to do

1. On the desktop, run the diagnostic. It only reads the ChatGPT switch, the command and the prefix arguments from `worker.json`. It does not print the worker secret.

   ```text
   node scripts/diagnose-chatgpt.ts --config %LOCALAPPDATA%\MissionWorker\worker.json
   ```

   Add `--static` to check the file path and run no program. Add `--command` or `--prefix-arg` only when you want to try a path without editing `worker.json`.

2. Read the first line that says `FAIL`, and the `fix:` under it. The `RESULT` line names that check.

3. To sign in: open the OpenCode desktop app as the same Windows user the worker runs as. Choose Sign in with ChatGPT. If an OpenAI API key is connected there, remove it first. Do not paste a key into the worker, into the environment, or into this tool.

4. If the binary check names a newer version folder, set `executors.chatgpt.command` to that folder's `opencode-cli.exe` and restart the worker. The diagnostic does not edit the file.

5. Run the diagnostic again. When every check passes, the next heartbeat should report ChatGPT verified. The worker log will show the version instead of "not available". The work is still read-only, and a device still cannot start it.

The diagnostic asks the three questions, then asks them again through the worker's own check (including the 20 second give-up). The last `INFO` line is that second answer. It also sets `OPENCODE_DISABLE_AUTOUPDATE` for those child processes so the check itself does not ask OpenCode to update. Names of `OPENAI_` variables in the shell are printed. Their values are not read.

## What the diagnostic will not do

- Sign in, or run `auth login` or `auth add`.
- Store or print a token, the worker secret, or an API key value.
- Call an API. `models` and `auth list` are local listings from the OpenCode command line.
- Change `worker.json`, clearance, or the global stop.
- Start a ChatGPT job.

## Tests

`workers/desktop/chatgpt-diagnosis.test.ts` feeds fixtures for each failing check, and fails if any ChatGPT path treats an API key as usable. The script test runs a fake executable in a temporary folder. No live OpenCode and no live `worker.json`.

## NOT RUN

A diagnosis against the owner's real OpenCode install and the live `%LOCALAPPDATA%\MissionWorker\worker.json` was not run. This change must not sign in, call an API, or touch that configuration. The recorded sign-in state remains the 8 December 2026 note in `docs/DESKTOP-WORKER.md`: version `opencode v2.4.5`, no `openai/` model listed.
