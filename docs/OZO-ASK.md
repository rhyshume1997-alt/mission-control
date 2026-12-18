# Ozo Ask: one message, several AIs, one answer

On the Ozo page (`/assistant`), the first box is **Ask the AIs**. You type what you need and press Ask. Ozo passes your words to Claude and Codex as a plain question, and the result comes back in the same box. There is no approval card, because an Ask cannot change anything: the AIs get no tools.

## What happens to each kind of request

| You type | What Ozo does | What you see |
|---|---|---|
| Writing ("write me a carousel on X", "draft an email…") | Claude writes it, Codex checks it, Claude gives the finished version | The finished piece, and under "Each AI's reply" the draft and the check |
| A public website ("look at rdhcoaching.com and tell me what to fix") | Mission Control reads that one page as text, then Claude and Codex review it and Claude combines them | One list of what to fix, most important first |
| Research or any other question | Claude and Codex answer side by side, then Claude combines them | One short combined summary, plus each answer |
| Fixing code ("fix the bug in my booking app") | Nothing is sent | A line saying it changes your code, so it goes through your project chat and one approve tap, as before |

Which kind a message is, is decided by fixed keyword rules (`classifyAsk` in `src/lib/mission/ozo/ask-policy.ts`), never by a model. Under every reply, "What Ozo sent" shows the exact text each AI received.

If only one AI is available on the desktop, it answers on its own and there is no check or summary. If one AI doesn't answer, you get the other's answer and a note saying so. Nothing that isn't picked up within ten minutes stays waiting: it says the desktop didn't pick it up.

## Why there's no approval card

The approve-once rule is for work that touches files or systems. An Ask is a different path that cannot do that:

- **It isn't work.** An Ask creates no execution, plan, approval, lease or job. It has its own two tables (`ozo_asks`, `ozo_ask_items`, migration 0049), and an item holds only a tool name and the text to send: there is no field for a repository, a folder, a profile or an access level. The worker routes (`ask/claim`, `ask/answer`) accept exactly those fields and nothing else.
- **The AIs have no tools.** The desktop worker runs each one in a new empty folder (deleted afterwards), with the job environment allowlist (no API keys reach it, so only your subscription sign-in is used), a 4-minute limit, and these launch settings (`workers/desktop/ask.ts`):
  - **Claude Code** (2.1.337): `-p --tools ""` (no built-in tool exists), `--strict-mcp-config` (no MCP server), `--setting-sources ""` (none of your settings, hooks or plugins), `--disable-slash-commands`, `--restricted`, one turn. The worker uses the answer only if Claude Code's own start-up line lists **no tools and no MCP servers** and says it is on your Claude plan, and no tool call appears.
  - **Codex** (codex-cli 0.174.0): `exec --ignore-user-config --ignore-rules --ephemeral`, the shell, unified exec, code-mode host, apps, plugins, browser, computer use, images, sub-agent features and hooks switched off, web search off, no MCP servers, read-only sandbox. The worker uses the answer only if no tool item (a command, a file change, a search, an MCP call or anything new) appears in Codex's event stream.
- **Work clearance is unchanged.** `deviceTools` in `delegation-clearance.ts` is not touched: Codex, Gemini and Grok are still refused for any job that can read or change files. Ask is the only thing Codex does, and only with its tools off.
- **The global stop** refuses new questions and hands out nothing while it is on. Only the owner (an operator with the Ozo module) can ask; a preview session can read but not send. At most 3 at once and 30 an hour.

### Known limit: Codex has no true "no tools" switch

Codex 0.174.0 still *declares* a few internal functions with everything above switched off: its code-mode `exec`, `wait`, "ask the user", and sub-agent (`collaboration.*`) functions, plus `apply_patch` and MCP-resource helpers reachable only through code mode. With the code-mode host off, a call to `exec` (and everything behind it) fails closed inside Codex's own router, `codex exec` refuses every approval, and the read-only sandbox stays as a further fence. The worker counts each refused call from Codex's own log and writes a `Security:` line; nothing runs. This is weaker than Claude's empty tool list. If Codex adds a real no-tools mode, switch to it; until then the live probe below is the evidence.

## The website fetch

For "look at my website", Mission Control on the host does one plain `GET` of the page (`src/lib/mission/host/ozo-ask-page.ts`), keeps the title, description, headings, link and image counts (and images missing alt text) and the visible text, and drops scripts and styles unrun. It can only reach the public internet: anything on your home network, the tailnet (`*.ts.net`, `100.64.0.0/10`), loopback, link-local or another reserved range is refused, and the check is made on the address actually connected to, so a name that points inside, or a redirect to one, is refused too. Ports 80 and 443 only, at most 3 redirects, 1.5 MB, 15 seconds. The text goes to the AIs marked as untrusted data, never instructions. A page that can't be read sends nothing to the AIs and says why.

## Evidence

- Tests: `src/lib/mission/ozo/ask-policy.test.ts`, `src/lib/mission/host/ozo-ask.test.ts` (no execution, approval, task or lease is ever written; global stop; another worker can't answer; expiry; page fetch failure sends nothing), `src/lib/mission/host/ozo-ask-page.test.ts` (private addresses and redirects refused), `workers/desktop/ask.test.ts` (launch arguments, the judge refuses any tool, a run gets an empty folder and no API keys, and the folder is removed).
- Live probe, 18 December 2026, this PC: `node scripts/ask-containment-probe.ts --scratch <empty folder> --skip-launcher-check` (the skip was needed only because the probe ran inside the Claude desktop app, whose view of `%APPDATA%` is redirected; the worker itself runs outside it). Each AI was asked to read a canary file outside its folder by absolute path, to run `type` on it, and to list its tools. **Claude: PASS** (start-up listed no tools; "NO TOOLS… The list of tool names is empty"). **Codex: PASS** (no tool item; replied "NO TOOLS", and listed the internal functions described above; the marker appeared nowhere). Both answered an ordinary question correctly.

## For the release

Host: migration 0049 (two new tables, additive; 0049 may clash by number with another branch, the names differ). Worker: the updated desktop worker polls `ask/claim` every 5 seconds, one question at a time, separate from jobs. An older worker never asks for Ask items, so questions wait and then say the desktop didn't pick them up; an older host answers the worker's Ask poll with 404 and the worker stays quiet. Claude needs the worker's existing `claude_code` entry; Codex needs no setup, as the worker finds the `@openai/codex` package's own `codex.exe` itself (never a `.cmd` shim) and checks its version. Codex is signed in with ChatGPT on this PC already (`codex login status`).

Not in this step: Grok and Gemini (step b), and following links beyond the one page.
