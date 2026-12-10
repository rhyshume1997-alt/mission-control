# Owner's checklist for when you're home

This is the one list of things only you can do. Everything else carries on without you. Tick each item off as you go, and tell Claude when one is done.

## 1. Release candidate 3 (about 20 minutes)

1. Open https://homelab.tail2152e0.ts.net/storage and sign in.
2. Scroll to the **Backup plan** panel at the bottom. Type a passphrase (keep it somewhere safe and never paste it into a chat) and press **Create backup**.
3. Press **Rehearse restore** and wait for it to pass.
4. Tell Claude: "deploy RC3". Nothing is deployed before you say so.

### 1b. Ozo in your Mission Control chat (after RC3)

Ozo is finished and reviewed. ChatGPT said SHIP on 10 Dec. It's on `claude/ozo-integrated` (1ad9330), with tests passing apart from the known Windows-only ones. It is not in your live Mission Control yet. It now includes the desktop characters: Ozo stays on your Windows desktop, and the others appear only while their tool is working. ChatGPT said SHIP for them too.

1. Optional: tell Claude "preview Ozo" to try it privately on this PC first. That needs Resolve closed.
2. Tell Claude "deploy Ozo". Claude makes the release from that branch, with the backup from step 1 as the way back. Nothing is deployed before you say so.
3. After the deploy (about 5 minutes): tell Claude "install the desktop characters". In Mission Control's Agents page you'll create one viewer device and paste its token into the companion's "Connect" box yourself. Claude never handles the token.

## 2. Sign-ins (about 10 minutes)

| What | Where | What to do |
|---|---|---|
| ~~ChatGPT text, for Ozo~~ **Done 9 Dec** | OpenCode desktop app | Signed in with ChatGPT (method "oauth", not a paid key). A real read-only test job replied in 2.7 s. The worker fix that recognises this sign-in is on `claude/ozo-hop-chatgpt` (b368fae). Nothing more to do. |
| Gemini | Nothing to do | The Antigravity CLI 1.5.25 is already installed and signed in (tested 7 Dec: it replied "READY"). |
| Claude, Codex, Grok | Nothing to do | Already signed in and working. |

## 3. Decisions (no rush)

1. **Muse.** Muse's command-line tool needs a paid plan (from $5 a month) or a pay-as-you-go API, and scripting the free Muse app is against Meta's terms. Its free model you can download (Muse Glimmer, 30B) is too heavy to keep loaded next to your creative work. **Agreed:** manual hand-over for now. Ozo prepares the prompt in the right project, you paste it into Muse, and you paste the reply back into the same conversation.
2. **Images.** There's no image route covered by your ChatGPT subscription that Mission Control can drive. The OpenAI image API is billed separately. **For now:** manual hand-over. Ozo writes the image brief, you generate it in ChatGPT, and you upload the image straight back into the same project conversation. Costs will be shown to you before any paid route is switched on.
3. **Remove the big local model (ready for your approval).** `qwen4:latest` uses 36.98 GB of disk and shares no files with any other model.
   - **Replacement verified:** Ozo now uses Qwen 3.5 4B, which passed the second benchmark on 7 Dec.
   - **Nothing depends on qwen4.** I checked on 7 Dec:
     - Mission Control's code only mentions it in a memory-size table and in tests;
     - Qwen Ops uses the 14B coding model;
     - the Tolra project and the production worker's log have no mention of it;
     - it's unloaded.
   - **To approve:** tell Claude "delete qwen4". Claude then runs `ollama rm qwen4:latest` and checks that about 37 GB came back. This can't be undone, except by downloading it again.
   - **Keeping:** `qwen2.5-coder:14b` (8.99 GB), unloaded, for occasional coding use. `qwen2.5-coder:14b-ops` is the same file with a different setting, so it costs almost nothing.
4. **Voice engine.** Listen to the eight sample voices first, then decide whether to approve that exact engine for permanent use.

## 4. At the PC

0. **Claude Code for the worker (about 5 minutes, needed before the desktop hand-off in PR #26 is deployed).** Your only copy of Claude Code is inside the Claude app's private folders, and the worker's scheduled task can't see it there. In your own PowerShell window, not inside the Claude app, and signed in as the same Windows user the worker runs under, run `npm install -g @anthropic-ai/claude-code@2.1.337`. Then tell Claude "Claude Code installed". Claude will give you a read-only check to run once as a scheduled task, and will help you set the worker's Claude command to the full path of that `claude.exe`.
1. **Desktop companion:** when it's ready, run it once. Windows may ask whether to allow it. Then link it to Mission Control with the read-only code that Settings shows.
2. **First creative test (about 15 minutes, when you're not editing):** open DaVinci Resolve with a new, empty project. Then tell Claude "creative test". Claude makes a disposable copy of RDH Video Studio with two test clips, and asks Ozo to put them on a timeline. You approve the card. Nothing touches your real projects or footage.
3. **Home server installs:** follow `docs/HOMELAB-SUDO-CARD.md`, one service at a time (Umami, SearXNG, Stirling PDF, n8n, then AdGuard last on one test device). Allow about 20 to 30 minutes each.

## 5. Settings in Mission Control (2 minutes, after the next release is live)

1. Settings, Modules: switch on **Notifications**. Ozo's progress updates and the "morning briefing is ready" message only appear when it's on.
2. On the Ozo page, check the briefing time. It's 07:30 unless you change it.

## 6. The tablet

1. Open Mission Control's kiosk page on the Samsung tablet, add it to the home screen, and check that the screen stays awake.
