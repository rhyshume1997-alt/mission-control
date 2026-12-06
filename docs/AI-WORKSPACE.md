# AI workspace: status report

Branch `claude/hq-transformation`, commits `2bb6b4f` onwards. **Not deployed.** The Lenovo still runs `d4b4cc5`.
Everything below was run on the owner's Windows desktop against a development server (`vite dev`, 127.0.0.1:5180),
with a test operator account and a scratch data folder. Local model: `qwen2.5-coder:14b` through Ollama 0.40.21 on loopback.

## Acceptance tests

| # | Test | Result | Evidence |
|---|------|--------|----------|
| 1 | Claude reply streamed, then reopened | **Pass, live** | Claude Sonnet 5.5 streamed a reply in 7 chunks over 1.7 s, cost $0.0015; reopening the chat shows it with model and cost |
| 2 | Qwen with no cloud usage | **Pass, live** | Usage page: 33 local requests, 60 591 input tokens, cost 0, Anthropic spend 0 |
| 3 | Model switching | **Pass, live** | Same chat: Claude answered, then Qwen continued the conversation; both labelled with their model |
| 4 | Cross-chat memory with a reference | **Pass, live** | Chat A (project A) stated a made-up code name. A new chat in project A with Recall answered it and cited chat A |
| 5 | Project isolation | **Pass, live** | The same question from project B: "No matching earlier conversation was found", no references |
| 6 | Genuine research: Build AI Here, five YouTube ideas | **Pass, with quality caveats** (below) | Missions `2ac02bda`, `88673c97`, `98a9bc8e`, `5358336d`, all local only |
| 7 | Two or more genuine runtimes | **Pass, live** | Mission `9594445d`: Claude researched (with web search) and reviewed, Qwen drafted and revised. Total $0.156 |
| 8 | Persistence after leaving | **Pass, live** | Mission `2ac02bda`: server stopped mid-step at 14:56:47; the new server took over at 14:58:43 and finished at 14:59:39 |
| 9 | Artefact reuse | **Pass, live** | A new chat with artefact `de61d73e` attached listed its five titles and showed the artefact as a reference |
| 10 | Security and spending | **Pass, live** | 3 Claude requests, $0.157, all settled to actual cost. With the conversation cap lowered to $0.001, a Claude request was refused and nothing was sent; the cap was then restored. Key never returned to the browser. Private-address refusal is fixture-tested |
| 11 | Office reacts to real events | **Pass, live** | During mission `5358336d` the office showed "Live · 1 working", with the draft step running on the local Qwen model |

## Research quality (test 6), honestly

What works:

- Every source is real: Hacker News, GitHub and Wikipedia public APIs, logged per call.
- The last two runs cite only sources that exist.
- The deliverable says which model did each step. It states plainly that a local-only review is a self review, not an independent check.

What was wrong, and what changed:

1. **Local prompts were silently cut.**
   - Ollama loaded Qwen with its default 4096-token window, so long prompts lost their start: the reviewer could not see source S1, and the revision drifted off task.
   - The loopback client now uses the same settings as the private Ozo transport: 8192-token window, 1024-token reply cap, and an error instead of truncation.
   - Mission and chat prompts are fitted to that window.
2. **An invented reference passed review.**
   - Qwen's self review flagged "The Budget Lab at Yale" but still said ACCEPT.
   - Now any review that names unsupported claims forces a revision.
3. **Claim check (ChatGPT's recommendation).**
   - For every line citing `[S#]`, the numbers and multi-word names must appear in the cited sources.
   - Flags go to the reviewer, force a revision, and are listed in the deliverable.
   - It matches text, so it cannot prove a claim true.
4. **Noisy GitHub results.** Repositories now need over 50 stars and a push in the last year, and repository search runs on the first query only. Years are dropped from queries.

With Claude as researcher and reviewer (mission `9594445d`), the ideas became specific, each with an honest "evidence gap". Examples: buying a local AI machine, and building without making slop. The engagement figures match their sources. The claim check's one remaining flag was a false one (a capital at the start of a sentence), since fixed.

Still weak:

- The ideas are generic AI topics. Nothing public about Build AI Here itself was found, and the evidence is mostly Hacker News titles and points.
- This is about as good as keyless search and a 14B local model get. Expect better with Claude as researcher (web search) and reviewer (a different runtime), which needs the key.

## What needs the owner

1. Done: the Anthropic key is saved on the development server. Enter it again on the Lenovo after deployment. The app cannot see your credit balance; it tracks its own spending against the $90 cap.
2. Approve deployment of this branch to the Lenovo.
3. Enrol the desktop worker, for the Claude Code, Codex and Gemini command-line routes. Until then they show "needs worker".

## Tests

- `npm run typecheck`: pass.
- `npx vite build`: pass.
- `npm run test:mission`: 449 of 453 pass. The 4 failures (213, 221, 222, 275 subtest 5) are the known Windows-only file-mode checks.
- Workspace tests (`src/lib/mission/host/workspace*.test.ts`): 19 of 19 pass, using fixtures labelled as such.
