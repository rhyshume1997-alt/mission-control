# Owner's checklist for when you're home

This is the one list of things only you can do. Everything else carries on without you. Tick each item off as you go, and tell Claude when one is done.

## 1. Release candidate 3 (about 20 minutes)

1. Open https://homelab.tail2152e0.ts.net/storage and sign in.
2. Scroll to the **Backup plan** panel at the bottom. Type a passphrase (keep it somewhere safe and never paste it into a chat) and press **Create backup**.
3. Press **Rehearse restore** and wait for it to pass.
4. Tell Claude: "deploy RC3". Nothing is deployed before you say so.

## 2. Sign-ins (about 10 minutes)

| What | Where | What to do |
|---|---|---|
| ChatGPT text, for Ozo | OpenCode desktop app (Desktop shortcut "OpenCode") | Open the providers or connect screen, choose **OpenAI**, then **Sign in with ChatGPT**, and finish in the browser. Usage counts against your ChatGPT plan, with no extra charge. |
| Gemini | Nothing to do | The Antigravity CLI 1.5.25 is already installed and signed in (tested 7 Dec: it replied "READY"). |
| Claude, Codex, Grok | Nothing to do | Already signed in and working. |

## 3. Decisions (no rush)

1. **Muse.** Muse's command-line tool needs a paid plan (from $5 a month) or a pay-as-you-go API, and scripting the free Muse app is against Meta's terms. Its free model you can download (Muse Glimmer, 30B) is too heavy to keep loaded next to your creative work. **Recommendation:** manual hand-over for now. Ozo prepares the text, and you paste it into Muse.
2. **Images.** There's no image route covered by your ChatGPT subscription that Mission Control can drive. The OpenAI image API is billed separately. **For now:** manual hand-over. Ozo writes the image brief, you generate it in ChatGPT, and you drop the file into the project's inbox. Costs will be shown to you before any paid route is switched on.
3. **The big local model.** `qwen4:latest` uses 36.98 GB of disk and shares no files with anything else. It's unloaded and not needed for Ozo. Deleting it frees about 37 GB, but only if you say so.
   - `qwen2.5-coder:14b` and `qwen2.5-coder:14b-ops` share the same 8.99 GB file. Deleting one frees almost nothing; deleting both frees about 9 GB. The ops copy is the old Qwen Ops model.
4. **Voice engine.** Listen to the eight sample voices first, then decide whether to approve that exact engine for permanent use.

## 4. At the PC

1. **Desktop companion:** when it's ready, run it once. Windows may ask whether to allow it. Then link it to Mission Control with the read-only code that Settings shows.
2. **Home server installs:** follow `docs/HOMELAB-SUDO-CARD.md`, one service at a time (Umami, SearXNG, Stirling PDF, n8n, then AdGuard last on one test device). Allow about 20 to 30 minutes each.

## 5. The tablet

1. Open Mission Control's kiosk page on the Samsung tablet, add it to the home screen, and check that the screen stays awake.
