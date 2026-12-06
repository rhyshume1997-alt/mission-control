# One owner session: everything that needs you

This collects every step from the overnight work that needs your password, your administrator
approval, an account login or a decision only you should make. Do them in order in one sitting.

Each step says what it unlocks and how to undo it. Steps 1 to 4 are the core, in that order. The steps after step 4 are independent: skip any you
don't want.

Before you start:
- The work is on branch `claude/overnight-implementation`, already on the Lenovo (`~/mission-control`)
  and on the desktop (`C:\Users\rhysh\Projects\mission-control`).
- Its record is in `docs/IMPLEMENTATION-LEDGER.md`.
- Nothing from tonight is deployed, so the dashboard runs exactly as it did yesterday.

## 1. Review the branch (10 minutes, desktop)

```powershell
cd C:\Users\rhysh\Projects\mission-control
git log --oneline c74183f..claude/overnight-implementation
git diff --stat c74183f..claude/overnight-implementation
```

The code changes are all about Ozo's model connection. Tests passed on Linux (the Lenovo) and on Windows;
see the ledger for the details.

## 2. Encrypted backup off the Lenovo first (your passphrase)

The cold backup taken last night stays on the Lenovo. To keep a copy somewhere else, the in-app encrypted
backup (`docs/RECOVERY-V0.9.md`) needs two things only you should provide:
- a passphrase you choose and store yourself (a password manager is ideal);
- a destination: the desktop, or an external drive.

Do not give the passphrase to any AI.

Do this before deploying anything, so there is a copy you can restore from somewhere else.

## 3. Deploy the branch on the Lenovo (sudo)

This changes nothing you can see yet, because Ozo's replies stay off until step 4.

```bash
cd ~/mission-control
git switch claude/overnight-implementation
sudo MC_ENV_FILE=/etc/mission-control/mc.env MC_DRY_RUN=1 ./deploy/install-host.sh   # check the switches it prints
sudo MC_ENV_FILE=/etc/mission-control/mc.env ./deploy/install-host.sh
```

**Undo:** `git switch --detach c74183f`, then run `install-host.sh` again the same way.

## 4. Turn on Ozo's model replies (desktop admin + Lenovo sudo)

Follow `docs/OZO-RELAY.md`, steps 1–6. You need to:
- create the certificates;
- approve one firewall rule that lets only the Lenovo reach port 443 on the desktop's Tailscale address;
- start the relay;
- copy three files to the Lenovo;
- add six lines to `mc.env`;
- redeploy with `MC_OZO_TLS_HOST_DIR`.

Ozo then answers with Qwen 2.5 Coder 14B. Expect the first reply to take about 50 seconds while the model loads.

**Undo:** set `MC_OZO_PAUSED=1` or `MC_OZO_INFERENCE=0` and redeploy, or just stop the relay.

**Your decision: Ozo's model warm-up.** Ozo's spec unloads the model after every reply (`keep_alive: 0`), so
each reply waits about 50 s while the model loads. Both advisers suggest keeping it loaded for 5 minutes
instead. Follow-up replies would then be quick, and memory would still be freed soon after. It is a small code
change, but it trades a little gaming headroom for speed, so it was left for you to decide.

## 5. Do not open Ollama itself to the network

Commissioning step 4 in v1.4 (`docs/COMMISSIONING-V1.4.md`) binds Ollama to the desktop's private address
over plain HTTP so the Local AI page can inspect it. **Skip that step for now.**

The architecture review (ChatGPT, 6 December) asked for the Local AI runtime to use the same mutual-TLS
relay as Ozo instead:
- its own client certificate;
- its own allowed routes;
- model management kept behind its own gate;
- a test proving Ozo's certificate cannot reach management routes.

That code is not written yet. It is the next piece of work.

## 6. Desktop cooling monitoring (your install)

Windows does not report the CPU temperature to Mission Control ("unsupported"), and the pump speed is only
visible in HWiNFO, so neither is being recorded. The architecture review asks for both before the setup is
called finished.

- Install HWiNFO (free for home use) from its official site.
- Turn on its logging, or its shared-memory option, so the readings are kept.
- Leave the pump at the setting you and the builder agreed (90 %, about 2,884 RPM). Nothing here changes it.

Connecting those readings to Mission Control is a later piece of work.

## 7. Optional: give the Lenovo about 0.5 GB of RAM back (sudo)

The Lenovo has 7 GB of RAM. Ubuntu reserves **512 MB** of it for crash dumps (`kdump`), and it runs a
modem service although there is no modem. Both are safe to turn off on a home server:

```bash
sudo systemctl disable --now ModemManager
sudo apt remove kdump-tools        # then: sudo update-grub && sudo reboot (frees the 512 MB reservation)
```

**Undo:** `sudo systemctl enable --now ModemManager`; `sudo apt install kdump-tools`.

## 8. Optional: tidy the Fleet records

On the Fleet page, two records still describe the old plan:
- **Workstation** says "Collector not installed".
- **Lenovo IdeaPad 3** says "Ubuntu is planned, not installed".

Both machines now report live. Use **Edit record** on each and update the text, so the records match the live collectors.

## 9. Later phases that need accounts (when you want them)

| Phase | What it needs from you | Where it plugs in |
|---|---|---|
| 5. n8n automation | `sudo` to run n8n in Docker on the Lenovo, bound to 127.0.0.1, plus an n8n API key you create | Business → n8n (read-only) |
| 6. Project intelligence | A GitHub fine-grained token with read-only access to the repositories you choose | Integrations → GitHub (read-only) |
| 7. Content workflows | Nothing extra to try them: they draft only and never publish. Publishing anywhere would need your explicit say-so each time | Automations |

Credentials go in files under the integration secrets directory (`docs/BUSINESS-LIVE-V1.2.md`), never in chat.

## 10. Desktop housekeeping (your call)

- **OpenCode with local models.** The AI Sandbox now denies everything except reading, editing and its test commands. Keep that deny-by-default rule in any folder where a local model works unattended. Tonight, with commands blocked, Qwen 4 tried scheduled automations and a sub-agent to get round it, and OpenCode refused them all. Run `python check_permissions.py` in the sandbox after changing its rules.

- **Downloads.** About 8 GB of installers are sitting in your Downloads folder: DaVinci Resolve (3.6 GB), an Ubuntu ISO (2.8 GB), Cursor, VS Code and others. They are yours, so nothing was deleted.
- **Edge.** Edge starts at log-on (`MicrosoftEdgeAutoLaunch`). Turn it off in Settings → Apps → Startup if you don't want it.
- **ASRock A-Tuning** also starts at log-on. It was **left alone** on purpose, because it controls fans and the pump.
- **RAM.** Qwen 4 uses about 12.5 GB of RAM once loaded, and OpenCode about 1 GB more. With your usual apps open, that left 2.7 GB free in tonight's runs. So with 32 GB you can't comfortably game or edit at the same time. The start script refuses to load it without enough RAM spare, and it stops itself when idle. Pick a mode to suit what else you are doing:

  ```powershell
  C:\Users\rhysh\Tools\llama.cpp\start-qwen4.ps1                 # Dev: keeps 4 GB free, stops after 15 idle minutes
  C:\Users\rhysh\Tools\llama.cpp\start-qwen4.ps1 -Mode Everyday  # keeps 6 GB free, stops after 5 minutes
  C:\Users\rhysh\Tools\llama.cpp\start-qwen4.ps1 -Mode Gaming    # keeps 8 GB free, stops after 2 minutes
  ```

  64 GB would remove this limit; that is a purchase, so it is your decision.

## 11. Subscription tools: avoid surprise charges

Checked on official pages on 6 December 2026:
- **Claude Code** (`claude -p`) and **Codex** (`codex exec`) use your plan's allowance when you are signed in with your plan.
- **Never set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `CODEX_API_KEY`** on the desktop where they run. If one is set, these tools switch to pay-per-use API billing without asking.
- The Claude Max $100 monthly credit and the Google AI Pro $10 Gemini credit are **API credit only**.
  - The Claude credit doesn't cover interactive Claude Code.
  - Leave auto-reload off. The credit then simply stops at zero.
- ChatGPT Plus and Pro include **no API access**.
- Mission Control's cloud adapters stay off until you add a key, record prices from the vendor's price list, review its data terms and approve a budget.
- Meta's adapter stays blocked, because its endpoint could not be confirmed.
