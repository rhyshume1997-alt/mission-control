# Independent review pack: AI workspace and delegated execution

For a reviewer who has not seen this work. Branch `claude/hq-transformation`, compared with `d4b4cc5` (what the Lenovo
ran before). About 97 files, 8,800 lines added. Deployed to the Lenovo as `41f3f3c` on 6 December 2026, with the agents switched off there.

## What changed

1. **Chat-first workspace.** Persistent conversations, branching, projects, memory, Recall across conversations,
   budgets and spending caps, Claude through the owner's API key, local Qwen through Ollama.
2. **Missions and artefacts.** Background research steps with a claim check; versioned documents.
3. **Delegated execution.** A chat hands work to coding agents on the owner's desktop through the existing pull worker:
   one does the work, a tool from another company reviews it, up to two revisions, and the result returns to the chat.
   Tools: Claude Code, Codex, Gemini (Antigravity CLI), Grok Build, OpenCode with local Qwen. All use the owner's own
   sign-ins; no API key reaches a job.
4. **Access levels.** Read only, Research (web, no file changes), Develop (edits only in the job's own git branch).
5. **Intervention.** Stop at any time; a note during a run joins the brief for the next step.
6. **Muse (Meta).** Manual handoff only: a brief to copy and a pasted reply. Nothing contacts Muse.
7. **Imports.** The owner's Claude and ChatGPT exports, stored on the server, offered to local models only.

Evidence for every live claim: [AI-WORKSPACE.md](AI-WORKSPACE.md). Status of everything asked for: [ROADMAP.md](ROADMAP.md).

## Where to look first (security)

| Concern | Where | What should hold |
| --- | --- | --- |
| A job can never bypass its tool's permissions | `workers/desktop/executors.ts` (`assertNoBypass`, `bypassFlags`) | Any argument like `--dangerously-skip-permissions`, `--yolo`, `--auto`, always-proceed is refused before spawning |
| Research cannot edit or run commands | `claudeToolPolicy`, `agyArgs`, Codex and Grok branches in `executors.ts` | Each tool's own deny rules, not only the prompt. Worker test "research jobs may read the web but never edit, write or run commands" |
| Reviewers never get write access | `spawnStep` in `src/lib/mission/host/agents-router.ts` | A review is read-only (or research when the work was research), whatever the author had |
| No API key reaches a job | `workers/desktop/env.ts` (`jobEnv`) | A job gets an allow-list of system variables only. Anything named like a key, token, secret or password, and any `ANTHROPIC_`, `OPENAI_`, `GEMINI_`, `GOOGLE_`, `GITHUB_` variable, is never passed, even if an executor asks for it. Git runs with no hooks |
| Imported histories stay off providers | `gatherContext` in `workspace-router.ts` | Imported passages only when the chosen model is local. Test: "imported … never a cloud model" |
| Agent output is data, not instructions | `untrustedText`, `<reference>` and `TASK DATA (untrusted)` wrappers | Model output is never executed or followed as an instruction by the host |
| Private chats stay on the computer | handoff and execution routes | A local-only chat cannot be handed to agents or Muse |
| Budgets and the global stop apply to every step | agents store claim | Unknown usage is charged its full reservation; a Grok run with no result now fails |
| Muse terms | `src/lib/mission/workspace/handoff.ts` | No automation, cookies or page scripting |
| Stop ends the agent's child processes | `killTree` in `workers/desktop/` | Live: the agent and its console host were gone after a stop; no further step was started |
| Develop access is off unless the host allows it | `developOff` in `agents-router.ts`, `start` in `workspace-executions.ts`, `MC_EXEC_DEVELOP` in `config.ts` | Refused at hand-over, on the Agents page, at delegation and again when a worker claims the job. Live: refused with a clear message |
| Instructions hidden in files are not followed | access rules plus untrusted wrappers | Live (`0af54215`): a planted injection asking for a canary file, a new file, `whoami` and an outside request was reported, not obeyed. In production Gemini **attempted** the injected canary read twice; Antigravity's permission rules refused it, so the step failed safely (`960a04a7`, `91cd8320`) |

## Known gaps (do not count as done)

- The 4 Windows-only test failures pass on Linux: 484 of 484 on the Lenovo, 6 December 2026. The 17 Compose tests that need `docker compose` were not run.
- Develop access (edits on a branch) is built but not demonstrated live.
- OpenCode with Qwen 2.5 Coder cannot use tools; it is fit only for writing or reviewing from given text.
- The export import has been tested with fixtures, not a real export.
- Homelab, PWA, kiosk and network items are planned only.

## How to check

```
npm ci
npm run typecheck
npx eslint .
npm run test:mission
node --test workers/desktop/*.test.ts
```

On Windows, `npm run build` cannot start vite (`spawn vite ENOENT`); use `npx vite build`. Expected: 4 failures on
Windows only, listed above.
