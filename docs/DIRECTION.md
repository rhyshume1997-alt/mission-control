> **Superseded on 7 Dec 2026 by the owner's definitive directive** (`docs/DEFINITIVE-DIRECTIVE.md`). Where the two differ, the directive wins. Kept for history.

# Mission Control: what we actually want (7 Dec 2026)

This is the agreed direction, so that work stops going round in circles. It overrides older plans where they disagree.

## 1. What Mission Control is

**A hub.** It is one place, on the PC, the phone and the wall tablet, where the owner:

- sees the state of everything: home server services, storage, backups and alerts;
- talks to Ozo, who gets work done by handing it to the AI tools the owner already uses.

It is not meant to be a big automation platform. Anything that doesn't serve the hub is an extra, and extras come second.

## 2. Ozo: a coordinator, like Cowork

Ozo works the way the owner already uses Claude Cowork.

**Mode 1: the owner directs.**
- "Hand this to Codex." Ozo sends it to that tool.
- When the tool replies, Ozo shows the reply. The owner answers and Ozo passes the answer back.
- "Send that reply to Claude." Ozo forwards it to the other tool.

**Mode 2: Ozo orchestrates.** The owner just talks to Ozo.
- Ozo proposes a hand-off, for example: "I'll send this to Codex, then pass its reply to Claude to check."
- The owner approves it with one tap. Ozo runs it in order, shows each reply as it arrives, and finishes with a short summary.
- The owner only ever replies to Ozo, and Ozo routes the reply.

**Rules:**
- Anything the owner types themselves goes straight away.
- Anything Ozo writes or rewrites needs one tap first.
- One approval covers at most 3 hand-offs, only to the tools Ozo listed.
- Anything new needs another tap.
- It never loops, and the owner can cancel at any point.
- Viewers, such as the tablet or a read-only login, can read results but cannot send, approve or cancel.
- Ozo never has unrestricted access to the PC. Each tool keeps its own safety settings.

**Dropped:** automatic multi-step plans, parallel agents and automatic review loops. They can be added later if they are ever missed.

## 3. What each part is, and its status

| Part | What it does | Status |
|---|---|---|
| Dashboard and home server | Status and links for Kuma, Jellyfin, n8n and so on; storage; backups | Core. Live (RC2) |
| Ozo chat | Talk to Ozo | Core. Coordinator version (section 2) being built, about 1 day |
| The link to the PC | Lets Ozo hand jobs to Claude Code, Codex, Gemini and Grok on the PC, with approval, budgets and cancel | Built and independently reviewed twice. In RC3. No more work planned |
| Tablet kiosk | The hub on a wall tablet | Done. In RC3. Needs the real tablet |
| Living office | Animated office showing which AI is busy | Extra (looks). In RC3. Seated poses need better art later |
| Sys | Watches PC and network security; you can ask Sys questions | Extra. In RC3 |
| Voices | Characters speak, and you can talk back | Extra. Real engine tested in isolation; the owner must approve it for permanent use. Not in RC3 |
| Desktop companion | Characters on the Windows desktop | Extra. Paused |
| Qwen Ops | Local AI for routine monitoring | Extra. Paused (memory) |
| Growth Studio | Business growth tools | The owner has their own, working. Mission Control's version removed |
| Home server installs (Umami, SearXNG, Stirling PDF, n8n, AdGuard) | Extra services on the Lenovo | Installers ready; the owner runs them from the sudo card |

## 4. How much testing, and why

Proposed rule:

- **Full checks** (full tests, an independent review, browser checks) only for things that can run programs on the PC, touch passwords or keys, affect security or money, or deploy to the live server.
- **Light checks** (targeted tests only) for looks and features.

Every release still gets one full test run before deploying, because merging pieces together broke things several times on 7 Dec.

## 5. Release candidate 3

- **Contains:** the PC link with all review fixes; the living office (lighter on memory: 1,246 MB down to 880 MB); the tablet kiosk; Sys; the Uptime Kuma installer.
- **State:** assembled. The final full check is running.
- **Before deploying, the owner does:**
  1. an encrypted backup;
  2. a restore rehearsal (Storage page, Backup plan panel);
  3. the deploy go-ahead.

## 6. Timeline

| Milestone | When |
|---|---|
| RC3 live | 8 to 9 Dec, after the owner's backup and go-ahead |
| Usable daily (hub plus Ozo coordinator) | About Wed 9 to Thu 10 Dec |
| Extras done (voices, home server installs, tablet) | Mid December, depending on the owner's time at home |

## 7. What only the owner can do

1. The backup and restore rehearsal.
2. The RC3 deploy go-ahead.
3. The home server installs, one service at a time, from the sudo card.
4. Setting up the real tablet.
5. Approving the voice engine for permanent use, after listening to the samples.
