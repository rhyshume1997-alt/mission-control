# Owner's checklist for when you're home

This is the one list of things only you can do. Everything else carries on without you. Tick each item off as you go, and tell Claude when one is done.

## 1. One deploy of everything: ✅ DONE

**12 Dec: deployed.** Stages 1 to 9 are complete, the first test job passed, and ChatGPT closed Acceptance 1 with no objections. The two job switches stay Closed during a 24-hour stability watch. **Left for you:** the cold backup tomorrow, between 07:40 and 19:40. The final sign-off is at 19:40 at the earliest, once all 8 stability checks pass.

### What the deploy covered (kept for reference)

**Updated 11 Dec.** This replaces the old "deploy RC3" and "deploy Ozo" steps. Everything is now merged into `main`, and you deploy it in one go from a single guide: **`FINAL-DEPLOY.md`**, which has been sent to you. ChatGPT reviewed it. Read "The short version" first. Stages 1 and 2 only read, and take about 30 minutes. Stop at any STOP box that doesn't pass, and send Claude what it says. AI jobs stay off on day 1.

1. **Now, from your phone (10 seconds):** in Mission Control, open Agents and tap **Global stop**. Until you deploy, the live Ozo can still start jobs without asking you.
2. **When the guide arrives:** follow it. It has 10 stages, each with a point where you can stop, and it starts with a backup. Never skip the backup: going back after this deploy means restoring it.
3. **At the PC, after the deploy:** press F11 in the Claude app, then run the walking test. Also update the worker, check the tablet and turn on HWiNFO.
4. **Desktop characters:** after the deploy, create one viewer device in Mission Control's Agents page and paste its token into the companion's "Connect" box yourself. Claude never handles the token.

`claude/ozo-integrated` is **not** deployed. The parts of it that are still needed are being moved into `main` through a reviewed pull request (`claude/ozo-carry`).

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

0. **Desktop hand-off (PR #27).** ~~Install Claude Code where the worker can see it~~: done on 10 Dec, at your request. Claude Code 2.1.337 is installed outside the app, and the read-only check passed 12 of 12 from the worker's own scheduled task. What's left:
   1. ~~Merge PR #27~~: merged on 10 Dec at 23:35 (c50db74). All 7 CI checks passed.
   2. After the merge, Claude sets the worker's Claude command to the full path of that `claude.exe` (no extra arguments), updates and restarts the worker, then runs one small test job. Nothing is deployed before you say so.
1. **Desktop companion:** when it's ready, run it once. Windows may ask whether to allow it. Then link it to Mission Control with the read-only code that Settings shows.
2. **First creative test (about 15 minutes, when you're not editing):** open DaVinci Resolve with a new, empty project. Then tell Claude "creative test". Claude makes a disposable copy of RDH Video Studio with two test clips, and asks Ozo to put them on a timeline. You approve the card. Nothing touches your real projects or footage.
3. **Home server installs:** follow `docs/HOMELAB-SUDO-CARD.md`, one service at a time (Umami, SearXNG, Stirling PDF, n8n, then AdGuard last on one test device). Allow about 20 to 30 minutes each.

## 5. Settings in Mission Control (2 minutes, after the next release is live)

1. Settings, Modules: switch on **Notifications**. Ozo's progress updates and the "morning briefing is ready" message only appear when it's on.
2. On the Ozo page, check the briefing time. It's 07:30 unless you change it.

## 6. The tablet

1. Open Mission Control's kiosk page on the Samsung tablet, add it to the home screen, and check that the screen stays awake.
