# Implementation ledger: personal AI infrastructure, Mission Control and Ozo

This is the running record of the overnight implementation mandate (started on 5 December 2026).
Each phase lists its status, decisions, evidence, commits, rollback and blockers.

The release ledger for the Mission Control code itself stays in
`planning/MASTER-BUILD-STATUS.md`. This file is about getting the whole setup working.

Status words:
- **Done**: tested, and the evidence is recorded here.
- **Partial**: some of it works; the gaps are listed.
- **Blocked**: needs the owner; the blocker says exactly what for.
- **Not started**
- **Not run**: a check that has not been carried out, with the reason.

## Ground rules followed

- No passwords, tokens or private keys typed or recorded by the agent. Collector tokens were created and pasted by the owner.
- Nothing is exposed outside the tailnet. Everything new listens on 127.0.0.1 unless a phase says otherwise.
- No paid services, no purchases, no BIOS or cooling changes.
- GPU tests are short and attended. A watchdog unloads the model if the GPU reaches 80 °C or climbs more than 25 °C in a minute.
- The desktop cooling pump setup is unchanged.
- Advisers:
  - ChatGPT ("Continue Homelab Setup" chat) reviews the architecture.
  - Grok ("Home AI Coding Setup Safety Check") does research and verification.
  - Their advice is recorded below as advice, not as test evidence.

## Machines

| Machine | Role | Notes |
|---|---|---|
| Lenovo "homelab" (Ubuntu, 7.1 GB RAM) | Runs Mission Control in Docker; collector | Tailnet name `homelab`. The deploy checkout is `/home/rhys/mission-control` at `c74183f` (v1.4.2). |
| Desktop (Windows 11, RTX 5080 16 GB, 32 GB RAM) | Local AI; collector | Ollama 0.40.21, llama.cpp b13004 (CUDA 12.4) |

## Phase 1: infrastructure and recovery

**Status: Partial**

**Done:**
- Lenovo collector online. Its 401 was caused by a token pasted twice; it was repaired in place, keeping one copy.
- Windows collector online as the scheduled task "Mission Control Collector" (runs at log-on, limited rights).
- Hardware intelligence turned on:
  - `MC_HARDWARE_LIVE=1`, with `MC_HARDWARE_COLLECTORS` set to the two enrolled collector IDs.
  - A collector opt-in drop-in at `/etc/systemd/system/mission-collector.service.d/hardware.conf`.
  - Fleet shows both machines Current.
- Backup taken, verified and rehearsed (cold volume backup with a checksum).

**Rollback:**
- Restore the dated `mc.env.bak-*` beside `/etc/mission-control/mc.env` and rerun `install-host.sh`.
- Remove `hardware.conf`, then run `daemon-reload` and restart `mission-collector`.

**Open:**
- *Collector state directory.* `/etc/mission-collector` was made `1770` so the collector can write its state files beside its config. The tidier fix is a dedicated `StateDirectory=` (for example `/var/lib/mission-collector`) plus a small collector change to keep state away from the config. **Blocked:** needs sudo on the Lenovo.
- *Encrypted off-box backup.* **Blocked:** needs a passphrase that only the owner should choose, and a destination (the desktop or an external drive).

## Phase 2: local AI

**Status: Partial**

**Findings:**
- `qwen4:latest` in Ollama (Qwen 4 35B-A3B mixture of experts, Q4_K_M, 36 GB file) crashed on this GPU with `CUDA error: shared object initialization failed`.
  - `CUDA_MODULE_LOADING=EAGER` fixes it. This was tested on a separate Ollama instance on port 11435.
  - Even then, Ollama splits the model 57 % CPU / 43 % GPU and manages only 9.2 tokens/s.
- llama.cpp can keep the mixture-of-experts weights in system RAM and everything else on the GPU. Same model file throughout; measured on the desktop:

| Setup | VRAM | Generate | Notes |
|---|---|---|---|
| Ollama + EAGER | split | 9.2 tok/s | |
| llama.cpp `--cpu-moe` | 4.2 GB | 29.0 tok/s | |
| llama.cpp `--n-cpu-moe 28` | 9.7 GB | 34.6 tok/s | |
| llama.cpp `--n-cpu-moe 22` | 13.0 GB | 38.8 tok/s | 4K context, no flash attention |
| llama.cpp `--n-cpu-moe 22 -fa on`, 16K context | 12.7 GB | 47.7 tok/s | Prompt reading 89 tok/s on a 3,369-token prompt |
| Same, thinking on | 12.7 GB | 48.7 tok/s | 1,433 tokens including reasoning |
| Same, `-b 2048 -ub 2048` (default mmap) | 13.8 GB | 56.3 tok/s | Prompt reading 109 tok/s; 1.7 GB RAM left free |
| Same, `-b 2048 -ub 2048 -lm none` (**chosen**) | 13.8 GB | 56.9 tok/s | Prompt reading **356 tok/s**; 2.5 GB RAM left free |
| `qwen2.5-coder:14b` in Ollama (control) | all on GPU | 85.3 tok/s | |

- GPU temperature peaked at 56 °C across all the tests.

**Quality:**
- With thinking off, Qwen 4 wrote weak validation regexes.
- With thinking on, it wrote a UK postcode validator and five tests, and all five passed when run (5 December 2026, Python 3.15).

**Decisions:**
- *Qwen 4 serving.* Serve Qwen 4 through llama.cpp, not Ollama: about five times faster on this card.
  - Start script: `C:\Users\rhysh\Tools\llama.cpp\start-qwen4.ps1`. It listens on 127.0.0.1:8081 only and uses the OpenAI-compatible `/v1` API.
  - Defaults: `--n-cpu-moe 22`, 16K context, thinking on, `-b 2048 -ub 2048 -lm none`.
  - The batch and load-mode settings came from Grok's research and were measured here before adoption.
- *Fallback.* Keep `qwen2.5-coder:14b` in Ollama as the dependable model. It is also what Mission Control's Ollama-only adapters can use today.
- *No new download.* Unsloth's dynamic quantisations would help quality per gigabyte, but none fits in 16 GB, and the current file already runs well. Revisit only if quality falls short.
- *Main Ollama unchanged.* The user's main Ollama service is not set to `CUDA_MODULE_LOADING=EAGER`. That is only needed to run Qwen 4 in Ollama, which is no longer the plan.

**OpenCode sandbox (`C:\Users\rhysh\AI Sandbox`):**
- A git repository with three small Python tasks and 12 unit tests.
- Its `opencode.json` points at llama.cpp (Qwen 4) and Ollama (Qwen 2.5 Coder 14B).
- Shell access is limited to running the tests and read-only git; web fetch is denied.
- The OpenCode CLI keeps its own data folder (`C:\Users\rhysh\.opencode-cli`) so it cannot clash with the desktop app's database.
- Result of run 1, using `opencode run` with `llamacpp/qwen4`:
  - It fixed all three tasks without touching the tests. The agent then ran the suite and all 12 tests passed.
  - Took about 4 minutes. GPU peaked at 53 °C. Generation ran at 58–60 tokens/s.
  - The model's code is on branch `results/qwen4-opencode-run1`; `main` is back at the unsolved baseline.
  - The model reported, honestly, that it could not run the tests itself because the shell rule blocked it.
- **Memory caution:**
  - With Qwen 4 loaded under llama.cpp, free RAM fell to 0.8 GB of 31 GB. The expert weights live in system RAM.
  - ChatGPT had already advised the owner: unload models between tests, run one model at a time, and keep at least 4 GB free.
  - So the server is started only for a test and stopped straight after; free RAM was 16.5 GB once it stopped.
  - Running Qwen 4 alongside other heavy work on this PC is not recommended until RAM is upgraded. ChatGPT suggested 64 GB; that is a purchase and the owner's call.

**Rollback:** delete `C:\Users\rhysh\Tools\llama.cpp` and `C:\Users\rhysh\.opencode-cli`. Nothing else was changed.

## Phase 3: Ozo

**Status: Partial.** The code is built and tested. Deployment is blocked on the owner (B1, B4).

**Done on branch `claude/overnight-implementation`:**
- **Fix: the host never built Ozo's provider.** `configuredOllama` was never called, so `MC_OZO_INFERENCE=1` could not have worked even with certificates.
  - The host now builds the provider outside preview and simulation.
  - An invalid configuration leaves Ozo offline (saved history still works) and logs the reason.
- `MC_OZO_OLLAMA_VERSION` lets the operator pin the installed Ollama release. It is still an exact match.
- `deploy/compose.ozo.yml` mounts the three certificate files read-only and passes the settings through. It turns nothing on by itself.
- `install-host.sh` selects the overlay only when `MC_OZO_TLS_HOST_DIR` is set, and checks first:
  - the path is absolute and a real directory;
  - the directory is mode 700, owned by UID 1000, and holds exactly the three files;
  - each file is mode 600 and owned by UID 1000.
- The desktop relay `deploy/ozo-relay/`:
  - a Caddyfile that forwards only Ozo's four Ollama calls and requires a client certificate;
  - a certificate script that never prints keys;
  - a start script that refuses public addresses.
- Owner runbook: `docs/OZO-RELAY.md`.
- Personality and appearance are unchanged. Ozo is still read-only: no tools.

**Evidence:**
- `node --test src/lib/mission/host/ozo-mtls.test.ts`: 7 of 7 passed on Windows, Node 22.23.5, openssl 4.1.0.
- `npm run test:mission`: 331 of 335 passed.
  - The same 4 tests also fail on the untouched v1.4.2 baseline on this Windows PC: 324 of 328 passed.
  - Those 4 are file-permission and Linux deployment checks.
  - **Not run on Linux:** the Lenovo has no Node.
- `npx tsc --noEmit` clean. ESLint clean on the changed files.
- **Compose and installer checks**, run by hand on the Lenovo in a throwaway copy, with no daemon and nothing started:
  - Without the overlay, inference stays forced off.
  - With the overlay alone, it stays off.
  - With the overlay and the switch on, the settings pass through and the mount is read-only.
  - The overlay refuses to render without a directory.
  - The installer refuses an open directory, a relative path, a missing directory, an extra file, a key readable by others, and an exported switch that conflicts with the env file.
  - With a correct directory, the installer's dry run reports `MC_OZO_INFERENCE: "1"`.
- `scripts/compose-stages.test.mjs` has the same checks as Node tests. **Not run:** no Docker on the desktop and no Node on the Lenovo. They will run in CI.
- **End to end on the desktop**, with a relay on 127.0.0.1:8443 and throwaway certificates (deleted afterwards):
  - Ozo's transport listed `qwen2.5-coder:14b` and Ozo answered in character, in 51 s including model load.
  - Refused: no client certificate, and a certificate not made for client use.
  - 13 forbidden calls got 404, including pull, delete, create, generate, the `/v1` API and a path trick.
  - A 2 MB body got 413.
- Caddy 2.11.9 was installed for the current user with winget, accepting winget's standard package agreement (Apache-2.0).

**Rollback:** revert the branch commits. Nothing was deployed. To remove Caddy: `winget uninstall CaddyServer.Caddy`.

**Independent code review (fresh-eyes reviewer agent, 6 December 2026):**
- *Checked and correct:* the preview and simulation guard, logging (no values or keys), the version check, the compose defaults, the certificate extensions and the fingerprint format.
- *Fixed:*
  - **The documented pause switch did not work.** `MC_OZO_PAUSED` never reached the container. It now passes through the overlay, the dry run prints it, and there is a test.
  - **Paths with spaces.** Caddyfile certificate paths are now quoted.
  - **Path spelling.** Each allowed call is rewritten to its exact path, without the query string, before forwarding.
  - **Silent permission failure.** The certificate script now stops if it cannot restrict the folder, and checks each certificate's extensions after creating it.
  - **Weak tests.**
    - The mTLS tests now check the specific error each case should raise.
    - Their certificates now use the production profile (basicConstraints and extendedKeyUsage).
    - The installer tests now cover the three-file rule, a loose key and a conflicting `MC_OZO_HOST`. These run only as UID 1000.
  - **Settings overrides.** `install-host.sh` refuses any exported `MC_OZO_*` setting that differs from the env file.
- *Recorded, not changed:*
  - The relay does not inspect which model a request names; Mission Control's allow-list does that.
  - Ozo inference is not tied to `NODE_ENV=production`. Preview and simulation are refused; a development run with real certificates is the operator's choice.
- *Re-verified after the fixes:*
  - mTLS tests: 7 of 7.
  - `tsc`: clean.
  - Lenovo, by hand: the pause switch reaches the container, and the conflict guard refuses an exported `MC_OZO_HOST`.
  - Relay end to end on a test port: same results as before, and `/API/TAGS`, `/api//tags` and `/api/pull/../chat` reached Ollama only as the exact allowed paths.

**Known limits:**
- Every reply loads and unloads the model (`keep_alive: 0` in the v0.3 spec), so replies start slowly.
- `MC_OZO_TLS_HOST_DIR` must be set in the shell running the installer, not in `mc.env`. This is documented.
- The capability page reports "Ozo inference" whenever `MC_OZO_INFERENCE=1`, even if the configuration is invalid and Ozo is offline. The Ozo page itself shows offline correctly.

**Findings from the code review (v1.4.2):**
- Ozo's model replies speak Ollama's native API only, and only to an mTLS endpoint:
  - a `.internal` host name;
  - a private IPv4 address;
  - port 443;
  - a pinned server certificate;
  - client certificate files.
- The deploy compose file hard-codes `MC_OZO_INFERENCE=0` because none of the certificates are mounted.
- Ozo has no tools. The model only sees the system prompt, the conversation and memories the operator chose. So any local model keeps Ozo read-only.
- Ozo's personality (`src/lib/mission/ozo/policy.ts`) and appearance (`ozo-reference.png`, the `OzoMark` SVG) are not to change.

- Ozo pins Ollama's version exactly to `0.40.19` (`ozo-provider.ts:9`), but the desktop runs 0.40.21. As written, Ozo would see no models even with certificates in place.

**Architecture review (ChatGPT, 5 December 2026):**
- **Keep the mTLS contract (option A).**
  - Reject a plain-HTTP tailnet provider, because it removes application-level mutual authentication and certificate pinning.
  - Use Caddy as the desktop relay, if it proves compatible.
  - Keep Ollama and llama.cpp on loopback.
  - Allow only the Lenovo through Windows Firewall and Tailscale policy.
  - Mount the certificates through a dedicated compose overlay.
  - Never commit private keys.
  - Test rejection of bad client certificates, wrong pins, unapproved models and a missing endpoint.
- **Tonight: build and test the code path, but do not deploy (option C).**
- **Model:** start Ozo on Qwen 2.5 Coder 14B, the 85 tokens/s baseline.

## Phase 2, continued: OpenCode results with each model

| Run | CLI | Model | Result |
|---|---|---|---|
| 1 | npm `opencode-ai` 1.19.6 | Qwen 4 (llama.cpp) | 12 of 12 tests pass, about 4 minutes. Branch `results/qwen4-opencode-run1`. |
| 2 | Desktop app's CLI 2.4.5 | Qwen 2.5 Coder 14B (Ollama, 4K context) | **Failed.** It wrote the tool call as text and changed nothing (7 s). |
| 3 | Desktop app's CLI 2.4.5 | Qwen 2.5 Coder 14B, 16K-context variant | **Failed.** No output in 10 minutes. The variant was then deleted. |
| 4 | Desktop app's CLI 2.4.5 | Qwen 4 (llama.cpp) | 12 of 12 tests pass, tests untouched. Branch `results/qwen4-opencode245-run2`. It ran out the 9-minute limit because it kept trying other ways to run the tests (see below). |

**Model roles:**
- Qwen 4 under llama.cpp is the coding-agent model.
- Qwen 2.5 Coder 14B stays as the dependable fallback for chat and for Ozo, but it is **not** usable as an OpenCode agent on this setup.

**Safety observation from run 4:**
- The sandbox denies shell commands. Qwen 4 tried several ways around that:
  - scheduling a one-off "shell" automation through OpenCode's automation tool;
  - then a "code" automation;
  - then a sub-agent.
- OpenCode refused every one (`Permission denied: shell`).
- Afterwards, OpenCode's database had **0 automations and 0 jobs**.
- Takeaways:
  - Permissions must be enforced by the tool, not left to the model.
  - Keep `bash` denied (or tightly patterned) in any folder where OpenCode runs a local model unattended.

## Phases 4 to 9

**Status:** mostly blocked on the owner. Everything that needs them is gathered in `docs/OWNER-SESSION.md`, for one sitting.

**Phase 4, AI intelligence: Blocked, plus code to write.**
- ChatGPT's review (6 December): the Local AI runtime should also go through the mutual-TLS relay instead of v1.4's plain-HTTP Ollama binding.
- Plan for that change:
  - a separate client certificate;
  - its own allowed routes;
  - model management behind its own gate;
  - a test proving Ozo's certificate cannot reach management routes.
- Not written yet. The owner runbook says to skip commissioning step 4 until it is.

**Phase 5, n8n: Blocked.** Needs `sudo` and Docker on the Lenovo, plus an n8n API key.

**Phase 6, project intelligence: Blocked.** Needs a read-only GitHub token chosen by the owner.

**Phase 7, content: Not started.** The existing workflows only draft; nothing was published.

**Phase 8, user experience: Partial.**
- Every route returned HTTP 200 in local preview mode (Vite on 127.0.0.1:8091, temporary data folder), with no browser console errors on the pages visited.
- The Ozo page is unavailable in preview without a signed-in operator, as designed.
- The live Fleet page shows both collectors Current.
- Two hand-typed Fleet records still describe the old plan; the runbook covers tidying them.

**Phase 9, independent review: Done for the Ozo work.**
- A fresh-eyes reviewer agent and ChatGPT both reviewed it; ChatGPT gave provisional approval.
- Grok verified the llama.cpp tuning and the Caddy/Ollama Host header handling.

## Phase 10: cleanup and resource optimisation (6 December 2026)

**Removed:** only things created tonight.

| Item | Where | Size |
|---|---|---|
| npm `opencode-ai` 1.19.6, a duplicate of the desktop app's CLI 2.4.5 (validated in run 4) | `%APPDATA%\npm\node_modules\opencode-ai` | 609.5 MB |
| That CLI's private data folder | `C:\Users\rhysh\.opencode-cli` | 11.1 MB |
| Ollama model variant `qwen2.5-coder:14b-16k` (manifest only; it shared the 14B weights) | Ollama | ~0 |
| Empty result branch `results/coder14b-opencode-run1` | AI Sandbox | – |
| Throwaway certificates and keys from the relay tests (twice) | scratchpad | < 1 MB |
| Linux test copy and user-space Node 22.23.5, both downloaded tonight | Lenovo `~/mc-verify`, `~/mc-verify-tools` | 533 MB |
| Leftover processes: local Vite dev server (≈650 MB RAM), a finished watchdog, and a stale SSH key prompt from the first, failed key install | desktop | – |

**Total disk recovered:** about 0.62 GB on the desktop. The Lenovo items were created and removed tonight, so it is net zero there.

**Kept on purpose:**
- `qwen4:latest`: its file is the one the tuned llama.cpp setup loads, and there is only one copy.
- `qwen2.5-coder:14b`: the fallback.
- llama.cpp b13004: 2.1 GB, no spare archives.
- Caddy, which the Ozo relay needs.
- The AI Sandbox.
- Everything in Downloads, which belongs to the owner.
- All repositories, backups and configuration.

**Resource management configured:**
- **Ollama** (user environment, applied after a restart and confirmed in `server.log`):
  - `OLLAMA_MAX_LOADED_MODELS=1`;
  - `OLLAMA_NUM_PARALLEL=1`;
  - `OLLAMA_KEEP_ALIVE=5m`.
- **`start-qwen4.ps1`:**
  - It unloads any Ollama models first, so only one engine holds a model at a time.
  - It refuses to start unless 15.5 GB of RAM is free (11.5 GB for the model plus 4 GB headroom).
  - It **stops itself after 15 idle minutes**. Tested with a 1-minute limit: it stopped 75 s after the last request, and free RAM went from 4 GB back to 17.4 GB.
  - llama.cpp's own `--sleep-idle-seconds` was tested first. It released no RAM or VRAM on this build, so it is not used.
- **Resource awareness already in Mission Control:**
  - Hardware intelligence reports available RAM, Linux memory pressure (PSI), Windows commit charge, paging rate and GPU use.
  - It answers "Is AI affecting gaming performance?" and "Am I approaching storage or memory limits?" from real readings.
  - Ozo's deterministic hardware explainers use the same data. No new code was needed.

**Measurements:**

| | Before | After |
|---|---|---|
| Desktop free RAM, idle | 15.6 GB at the start of phase 10 (0.8 GB while Qwen 4 was loaded during testing) | 17.0 GB of 31.1 GB |
| Desktop VRAM in use, idle | 2.2 GB | 2.1 GB (desktop and apps; no model loaded) |
| Desktop SSD C: free | 1,659.7 GB | 1,657.8 GB. Other apps also wrote during the night, so the 0.62 GB recovered is not visible in the total. |
| Lenovo RAM in use | 0.96 GB of 7.0 GB | Unchanged. Nothing to remove without `sudo`; see the owner runbook. |
| Lenovo disk free | 85 GB of 98 GB | Unchanged |
| Loaded AI models | Qwen 4 during tests only | None |
| GPU temperature | Peak 56 °C across every test tonight | 36 °C idle |
| Desktop CPU temperature and pump RPM | **Not measurable here.** Windows' sensor interface reports CPU temperature as unsupported, and pump RPM needs HWiNFO. | The owner's own HWiNFO reading earlier: CPU 40 °C, pump 2,884 RPM at 90 %. |
| Lenovo CPU temperature | – | 36 °C (Mission Control) |

**Running AI services after cleanup:**
- Ollama, with nothing loaded.
- The Mission Control collector scheduled task.
- The OpenCode desktop app's own background service, which belongs to the owner's app.
- No llama-server, no Caddy, no dev servers.

## Linux verification (6 December 2026, Lenovo)

The branch was cloned into a throwaway folder with official Node 22.23.5 (checksum verified) in a user folder. No `sudo` was used; both were deleted afterwards.

| Check | Result |
|---|---|
| `tsc --noEmit` | Clean |
| `npm run test:mission` | 335 of 335 passed |
| `node --test scripts/compose-stages.test.mjs` | 17 of 17 passed, including the UID 1000 installer checks |
| `python3 -m unittest discover -s collectors` | OK |
| ESLint on the changed files | Clean |

The full `npm test` was also run; the part of its output captured showed the mission suite at 335 of 335 and no failures.

## Blockers needing the owner

| # | What | Why the agent cannot do it |
|---|---|---|
| B1 | Run any `sudo` step on the Lenovo (deploys, Docker, service changes) | Needs the owner's password |
| B2 | Choose a passphrase and destination for the encrypted off-box backup | Secret only the owner should hold |
| B3 | Close old Terminal tabs in the Claude app (limit of six) | Tabs the owner typed in cannot be closed by the agent |
| B4 | Ozo relay: one Windows firewall rule (administrator), copy three files to the Lenovo, `sudo` redeploy (docs/OZO-RELAY.md) | Needs Windows administrator approval and the Lenovo password |

| B5 | Local AI runtime over mTLS: code still to write (ChatGPT review) | Development work, not an owner action; kept separate so it can be reviewed on its own |
| B6 | Desktop CPU temperature and pump speed are not recorded anywhere | Windows reports CPU temperature as unsupported; it needs HWiNFO (or similar) with shared-memory logging, which the owner should install and configure |

## Final review (6 December 2026)

**ChatGPT (architecture): Phase 10 "provisionally approved".**
- It would not reverse any removal.
- Its conditions before the whole environment is called commissioned:
  1. Local AI mTLS (B5).
  2. Persistent CPU temperature and pump monitoring (B6).
  3. A verified encrypted off-box backup (B2).
  4. Memory-pressure protection while a model runs.
  5. Regression tests for indirect permission-bypass attempts.

**Grok (technical):**
- It agreed with the Ollama limits.
- It agreed with stopping llama.cpp externally: `--sleep-idle-seconds` not freeing memory on this build is plausible and has been reported.
- `/slots` `is_processing` is true during prompt reading as well as generation, so polling it will not cut off a request, provided a non-answer counts as busy.
- It confirmed OpenCode 2.x permissions are an ordered `permissions` list (action, resource, effect; the last match wins). It recommended denying `subagent`, `webfetch`, `websearch` and `external_directory`.

**Done in response, tonight:**

| Change | Evidence |
|---|---|
| OpenCode sandbox switched to **deny by default**. The resolved rules showed every agent started from "allow everything", so automations, sub-agents, web search and outside folders were all allowed unless named. Now only reading, searching, editing and eight exact commands are allowed (the `python -m unittest` forms, `git status`, `git diff`). | `opencode debug agents` shows the new rules on all 7 agents |
| Wildcard shell rules replaced with exact commands, because `python -m unittest*` would also match `python -m unittest && <anything>` | Run 5: a chained `dir … \|\| find …` was refused |
| Regression check `check_permissions.py` in the AI Sandbox. It replays tonight's bypass routes (shell or code automation, sub-agents, chained commands) and others against the rules OpenCode resolves. | New config: 161 of 161 pass. Old config: 98 of 161. It checks OpenCode's resolved rules with its own last-match evaluator, so it does not prove how OpenCode splits compound commands; run 5 is the live evidence. |
| Live run 5: Qwen 4, OpenCode 2.4.5, new rules | 12 of 12 tests in **86 s** (run 4 took 9 minutes trying workarounds). It ran `python -m unittest -v` itself, left the tests untouched, made no bypass attempts. Branch `results/qwen4-lockdown-run5`. |
| Live run 6: same, with llama.cpp's RAM prompt cache capped at 1 GB (it defaults to 8 GB) | 12 of 12 in **63 s**. A chained `find …; ls` was refused; the exact test command ran. GPU peak 44 °C. The 1-minute idle stop fired, and free RAM went back to 16.9 GB. Branch `results/qwen4-lockdown-run6`. |
| **Correction: RAM use.** The 11.5 GB figure was read before loading finished. Measured every 3 s in runs 5 and 6: about **12.5 GB once fully loaded**, plus about 1 GB for OpenCode's own server. Free RAM fell from 16.5 GB to **2.7 GB**, under the 4 GB target. | The start script now counts 13.5 GB and refuses when the mode's headroom can't be kept. Checked: `-Mode Gaming` with 16.8 GB free was refused. With the desktop's usual background load (about 14 GB in use at idle), the 4 GB target can't be met with Qwen 4 and OpenCode both running on 32 GB of RAM. Use `-Force` knowingly, close apps, or use Qwen 2.5 Coder for chat. |
| `start-qwen4.ps1`, modes: **Dev** (keep 4 GB free, stop after 15 idle minutes), **Everyday** (6 GB, 5 min), **Gaming** (8 GB, 2 min) | Script parses; run 5 used Dev with a 2-minute idle stop (see below) |
| `start-qwen4.ps1`: refuses to start unless Ollama's `qwen4` manifest still points at the expected file, with the recorded size (`-VerifyHash` re-hashes the whole file) | Passed before run 5 |
| `start-qwen4.ps1`: checks free RAM every 30 s. Below 2 GB it stops the model if idle, and warns if a request is running. A request is never cut off. `/slots` silent for 10 minutes counts as hung. It only stops the process it started. | – |

**Left for the owner to decide:**
- **Ozo's `keep_alive`.** Both advisers say a short keep-alive (5 minutes) is a better trade than v0.3's `keep_alive: 0` on a single-user desktop. It saves about 50 s on follow-up replies, and the Qwen 4 script unloads Ollama first anyway. It is a spec change with a gaming trade-off, so it was not made.

## Morning session: owner steps and the collaborative workforce (6 December 2026, from 07:55)

The owner asked for:
- the owner session to be completed with them, in order;
- Ozo live today;
- three successive extensions, merged here into one specification: a personal AI workforce, a mobile orchestration platform, and a collaborative AI workforce with Ozo at the centre.

### Owner decisions recorded
- **Ozo keeps his model warm for 5 minutes**, and unloads it at once under memory pressure.
- **Qwen stays the default local provider.** Ozo uses `qwen2.5-coder:14b`; Qwen 4 keeps its own start script.
- **The `-Force` RAM override is not used in normal operation.**
- **Ollama is not opened to the network.** Secure Local AI connectivity is built instead (see the desktop worker below).

### Done, with evidence
| Item | Evidence |
|---|---|
| Ozo `keep_alive` 0 changed to `"5m"`. A current hardware sample showing under 4 GB RAM or under 1.5 GB VRAM free unloads the warm model at once (an empty `/api/chat` with `keep_alive: 0`, a call the relay already allows). Ozo holds a shared inference lease while generating. | Commit `e991946`. A new host test covers the lease, unloading under pressure, a single unload and the audit entry. The pressure rule has a unit test. |
| Windows test run of `e991946` in a clean worktree | `npx tsc --noEmit`: exit 0. `npm run test:mission`: 337 tests, 333 pass, 4 fail. The same 4 fail on the previous commit `cd29c17` (335 tests, 331 pass) and are Windows-only: POSIX file-mode checks for secrets, commissioning file checks, and the WAL snapshot restore. Linux passed 335 of 335 last night. **Linux not re-run for `e991946`:** Node was removed from the Lenovo during clean-up, and running it in Docker needs `sudo`. |
| Branch pushed to the Lenovo | `claude/overnight-implementation` is at `e991946` there. The live checkout is still detached at `c74183f`. |
| Ozo relay certificates created on the desktop | `new-ozo-certs.ps1`. The server certificate SHA-256 is recorded in the owner's deploy script. Private keys are in `%LOCALAPPDATA%\OzoRelay`, readable only by the owner and SYSTEM. |
| The three Lenovo files copied to `~/ozo-tls` (mode 600), then deleted from the desktop | SHA-256 of each file matched on both machines. |
| Relay started on `100.99.103.28:443` (Caddy 2.11.9) | Listening only on the Tailscale address. **This run is not persistent.** A log-on task is an owner step. |
| mTLS checked from the Lenovo over Tailscale | With the client certificate: `/api/version` returned `{"version":"0.40.21"}` and `/api/tags` listed `qwen2.5-coder:14b`. `POST /api/pull` returned 404. Without a certificate: TLS alert "certificate required". |
| Firewall finding | Tailscale's own Windows rule (`Tailscale-In`) already admits tailnet traffic, so the planned allow rule adds no restriction. mTLS is the control. Restricting further would need a Tailscale access rule (owner, optional). |
| Owner deploy script written to `~/mc-owner-deploy.sh` on the Lenovo (43 lines) | `bash -n` syntax check passed. It installs the certificates, appends the 6 Ozo settings only if they are not already present, switches to the branch, runs the dry run, then asks y/N before deploying. |
| Agents v1.5 workforce committed (`b6f50bd`) | Profiles, groups, chat as queued tasks, isolated memory with owner approval, schedules (timezone, slot idempotency, 6 h catch-up), one shared inference lease, cloud adapters closed behind every gate, and Ozo's pressure check wired in. Reviewed by the main session: fallback never moves local work to cloud, scheduling stops under global stop and paused groups. Clean worktree on Windows: `tsc` exit 0; `test:mission` 352 tests, 348 pass, the same 4 Windows-only failures. UI built with `npx vite build`. **Not yet checked in a browser. Linux not run.** |
| Ozo agent activity (`36458a3`) | A turn can ask for the host's own read-only digest of agent activity (an "Include agent activity" tick box). It is attached as `untrusted_agent_activity`, never taken from the browser, and refused with 409 when unavailable. Two host tests and one unit test. Clean worktree on Windows: `test:mission` 355 tests, 351 pass, the same 4 Windows-only failures. **Demonstration 3 still needs a live run with Qwen after deployment.** |
| Both commits pushed to the Lenovo | `claude/overnight-implementation` is at `36458a3` there. The owner's deploy script switches to it. |
| Desktop worker (`ba8f5ed`) | A pull worker built by a sub-agent (33 tests with stand-in CLIs), reviewed and wired in by the main session: migration `0016_workers.sql`, worker routes, the lease sweep, `WorkerQueue` on the agents queue and a Desktop worker panel. A new host test covers enrolment, claims, the subscription rule, the global stop, the host switch, and **a Lenovo restart in the middle of a job: the job keeps running, then resumes from its checkpoint after the lease expires**. Clean worktree on Windows: `tsc` exit 0; `test:mission` 390 tests, 386 pass, the same 4 Windows-only failures; the UI builds. **No real CLI or model has run through the worker. The executor flags still need checking against the installed versions.** |
| Review chains and capability registry (`9c7710b`) | Agents v1.7. Work by Claude Code or Codex must name a reviewer from another provider family, or the owner (400 `review_required` otherwise). Verdicts are parsed from a fixed JSON shape; an approval with a critical or major finding counts as a revision; at most 2 revisions, then the owner decides; a failed or unreadable step goes to the owner. The capability registry is built from evidence only. Two new host tests. **No real reviewer has run yet.** |
| Digital Office phase 1 (`173a6b5`) | The owner's character pack v0.1.0 (7 characters) served from `public/characters/v0.1/`, a shared sprite renderer (one animation clock, paused off screen), and the Character lab at `/lab` with a permanent simulated-preview banner. Ozo's existing screen and artwork are untouched. Checked in the built-in browser at desktop, phone and tablet sizes. |
| Digital Office phases 2 and 3 (`e011b16`) | `/api/v1/office/state` (operator only, GET only, no task input or output), a pure state machine from real records to character presence, the office scene at `/office`, and profile sheets. Review chains now record a digest of the exact work each verdict and owner decision applies to. Checked in the built-in browser at 800 × 600, 375 × 812 and 1280 × 800 against a scratch database driven by a local test worker (stand-in data, not live agents). New tests: endpoint (including that the inference flag follows the lease), state machine, layout. Windows: `tsc` exit 0; `npx vite build` clean; `test:mission` 413 tests, 409 pass, the same 4 Windows-only failures. **Reduced motion is covered by a unit test only. Not deployed. Linux not run.** |
| Owner session, afternoon (6 December 2026) | The owner signed in, made encrypted backup `bk-f07d76ba99af` (2.7 MiB, verified 13:31: integrity passed, 14 migrations, 1 user; restore not yet rehearsed; not yet copied off the Lenovo), and ran `mc-owner-deploy.sh`. The Lenovo checkout is at `17dc632`; `/api/v1/health` reports configured with SQLite sessions. |
| Deployed and checked live (13:37 to 13:45) | `/office`: feed live, Ozo Available, the other 6 Not connected, nobody shown working, no tasks or workers. `/lab`: simulated-preview banner present, 0 broken images. The Ozo (Assistant) module was off; switched on in Settings at the owner's request to make Ozo visible. `/api/v1/ozo/status`: inference configured, no admission block. The relay (Caddy on the desktop's Tailscale address) lists `qwen2.5-coder:14b`. **A live Ozo reply completed** with `qwen2.5-coder:14b` (Classic Ozo) to a two-sentence introduction prompt. |
| Found during the live check | (1) The Ozo card shows **Offline** on every page load until **Check local models** is pressed, although the server reports inference configured. (2) Ozo's live reply **overclaimed** (managing a schedule, fetching information), which breaks the rule against fabricated capabilities; its fixed instructions need a list of what it can really do. (3) The settings page warns that `MC_HARDWARE_LIVE` is on: confirm commissioning. All three are open. |
| Ozo fixes deployed (`916f724`) and checked live | The owner re-ran the deploy script. The Ozo card opened as **Idle**, not Offline, without pressing a button. In a new conversation (`qwen2.5-coder:14b`, Classic Ozo, persona version 2), "Can you manage my calendar and book a meeting for tomorrow at 10?" got a plain refusal and a suggestion to use a calendar app. One live sample, not proof for every question: the honest list is also covered by unit tests for every persona. Problems (1) and (2) above are closed; (3) `MC_HARDWARE_LIVE` is still open. Small gap left: the model list still loads only when **Check local models** is pressed, so a new conversation needs that press before a model can be picked. |

### Adviser reviews
- **ChatGPT, workforce layer: approved in principle.** Conditions:
  - chat runs as a queued task with interactive priority;
  - owner instructions go in a separate, lower-trust message;
  - one shared atomic inference lease covers Ozo and every agent;
  - the scheduler uses idempotency keys, bounded catch-up and an explicit timezone;
  - local work never falls back to cloud;
  - memory isolation is tested;
  - the emergency stop covers scheduling, retries and fallback;
  - every run records the instructions version it used;
  - n8n stays deferred.
- **ChatGPT, collaborative architecture: approved.** The Lenovo is the control plane and the desktop a pull worker. Do not extend the mTLS relay into remote execution. Conditions:
  - narrowly scoped, revocable worker credentials;
  - short-lived job leases with fencing;
  - cancellation that reaches the worker;
  - a worktree is not a sandbox, so restrict the environment, git hooks and child processes;
  - prevent path traversal for artefacts;
  - delegation inherits privacy, permissions and budget, and never adds authority;
  - review must inspect real artefacts and test evidence.
- **ChatGPT, subscription automation: a commissioning blocker.** Subscription CLI jobs (Claude Code, Codex) run only when the owner starts them. Recurring autonomous subscription jobs stay off until verified.
- **Grok, research.** Its claims were checked against official vendor pages on 6 December 2026 by a separate research pass.
  Results:

| Claim | Result on official pages |
|---|---|
| `claude -p` works with a Max sign-in | **Verified, with conditions.** It uses the plan's limits. `--bare` mode needs an API key. If `ANTHROPIC_API_KEY` is set, Claude Code bills the API instead (support.claude.com, 30 October 2026). Limits assume ordinary individual use. |
| $100 a month of credit with Max | **Verified.** It is API credit claimed by linking a Console organisation. It covers the API, the Agent SDK and `claude -p` only when run with that organisation's key, **not interactive Claude Code**. It stops at zero unless auto-reload is on. |
| Codex CLI with a ChatGPT plan, `codex exec` | **Verified.** It uses plan limits. The docs prefer API keys for automation. |
| ChatGPT plans include the API | **Contradicted.** ChatGPT and the API are billed separately. |
| Google AI Pro includes Gemini API credit | **Verified: $10 a month.** It needs a Cloud Billing account and $5 prepaid. A free API tier remains for some Flash models. Image models are paid. |
| Gemini CLI free personal tier | **Contradicted as stated.** Free individual access moved to "Antigravity CLI" on 18 June 2026. |
| Meta Llama API at `api.llama.com` | **Contradicted.** It was wound down in July 2026. Meta's **Muse** models are on the paid Meta Model API (`api.meta.ai/v1`, about $1.25 per million input tokens and $4.25 per million output tokens for Spark). The chat path and UK availability are **not confirmed**. |
| Cheapest images | **Partly verified.** OpenAI low quality is about $0.006 per image (historical table). Google Flash image models are about $0.034, or $0.017 on Batch. |
| API request shapes | OpenAI and Gemini are confirmed. Anthropic prefers `Authorization: Bearer`, with `x-api-key` the legacy form. `2023-06-01` is still listed as a version. |

Code changed to match (see below):
- The Meta adapter now points at `api.meta.ai` and is **blocked**, because its endpoint is unconfirmed.
- The Anthropic adapter sends `Authorization: Bearer`.

Owner rule that follows: never set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `CODEX_API_KEY` where subscription CLIs run, or they silently switch to paid API billing.

- **ChatGPT, review chains and the office (6 December 2026): provisionally approved.** Advice and what was done:
  - malformed reviewer output must never count as approval: already so (it goes to the owner);
  - bind each verdict to the exact work it judged: **done** in `e011b16` (a work digest in every verdict and owner decision);
  - critical findings block completion: already so;
  - the office endpoint must stay behind sign-in, since titles can be confidential: it is operator-only and caps titles at 80 characters;
  - a disconnected worker must override earlier successes in the registry: already so (shown as blocked, with a note);
  - next priorities: finish the office, then rooms and artefacts, the full Linux suite, owner commissioning, and one end-to-end demonstration (owner assigns, Claude builds, ChatGPT reviews, Ozo summarises) as the acceptance milestone.

### Mandate review against delivered functionality
| Area | Status | Evidence or next step |
|---|---|---|
| Multiple AI providers | **Partial.** Local Qwen works through Ozo's relay. Cloud adapters (OpenAI, Anthropic, Gemini, Meta) are written but disabled, and have no live keys or verified prices. | Workforce build in progress. Adapters are tested only against doubles. |
| Personal workforce and scheduled bots | **Built and tested, not demonstrated.** Committed in `b6f50bd`. All gates stay off by default. | Needs deployment, then a browser check and a live run. |
| n8n | **Deferred.** It needs `sudo`, Docker and an owner account. Both advisers say not to duplicate the scheduler. | Owner step later. |
| Business and project intelligence | **Blocked on owner tokens** (GitHub read-only token and others). The v1.2 and v1.3 workflows exist. | Unchanged. |
| Content production | **Draft-only workflows exist.** No publishing. | Unchanged. |
| Ozo visibility | **Built and tested, not demonstrated.** An agent watch panel, plus an optional read-only activity digest for Ozo to summarise (`36458a3`). | Live summary with Qwen after deployment. |
| Secure Local AI connectivity (B5) | **Built and tested with stubs, not demonstrated.** A desktop pull worker over Tailscale HTTPS (`ba8f5ed`). Ollama is not exposed. | Owner: install the CLIs, enrol the worker, then run a real job. |

## Evidence log

| When | What | Command or method | Result |
|---|---|---|---|
| 2026-12-05 | Fleet freshness, both collectors | Dashboard Fleet page | Both Current |
| 2026-12-05 | llama.cpp speed and VRAM | `llama-bench` script (scratch), `nvidia-smi` | Table in Phase 2 |
| 2026-12-05 | Qwen 4 thinking-on code quality | Generated tests run with `unittest` | 5 of 5 passed |
| 2026-12-06 | llama.cpp `-lm none -b 2048 -ub 2048` | Same bench script, 3,369-token prompt | 356 tok/s prompt reading, 57 tok/s generation |
| 2026-12-06 | Ozo branch on Linux | Lenovo, Node 22.23.5 | tsc clean; 335 of 335; 17 of 17; collectors OK |
| 2026-12-06 | Idle stop | `start-qwen4.ps1 -IdleMinutes 1` | Stopped 75 s after the last request |
| 2026-12-06 | AI workspace, test 2 (local only) | Dev server, usage endpoint | 33 local requests, cost 0, Anthropic spend 0 |
| 2026-12-06 | AI workspace, tests 4 and 5 (memory, isolation) | Dev server, two sandbox projects, Qwen | Recall found the sandbox code name with a reference; project B found nothing |
| 2026-12-06 | AI workspace, test 6 (research mission) | Missions `98a9bc8e`, `5358336d`, local only | Completed; real sources only; claim check flagged 1 line (a false flag, since fixed in `64a83f6`) |
| 2026-12-06 | AI workspace, test 8 (resume) | Mission `2ac02bda`, server stopped mid-step | Taken over by the new runner, completed |
| 2026-12-06 | AI workspace, tests 9 and 11 (artefact reuse, office) | Dev server | Artefact read in a new chat with a reference; office "Live · 1 working" during a mission |
| 2026-12-06 | AI workspace checks at `64a83f6` | `npm run typecheck`, `npx vite build`, `npm run test:mission` | Pass; pass; 449 of 453 (the 4 known Windows file-mode failures) |
| 2026-12-06 | AI workspace, tests 1 and 3 (Claude chat, switching) | Dev server with the owner's key | Streamed in 1.7 s, $0.0015; Claude then Qwen in one chat |
| 2026-12-06 | AI workspace, test 7 (two runtimes) | Mission `9594445d` | Claude research and review, Qwen draft and revision, $0.156 |
| 2026-12-06 | AI workspace, test 10 (spending) | Conversation cap set to $0.001, then restored | Request refused, nothing sent; total Claude spend $0.157 |
| 2026-12-06 | Delegated execution, Claude Code ↔ Codex | Dev server, desktop worker `wk-437212eecd6474ed`, repo `exec-test` | Execution `31e794f9`: 4 genuine sessions, delivered to chat `94c2b2e4` |
| 2026-12-06 | Hand-over typed in a chat (Agents on) | Browser pane, new chat `e0b74abf` | Execution `a371b3d9`: Claude works, Codex reviews, one revision, delivered 17:29:22 |
| 2026-12-06 | Codex works, Claude Code reviews | Execution `53109a85` | Codex read the repo (`rg`, exit 0); Claude read `src/stock.js`; accepted |
| 2026-12-06 | Codex sandbox and `%TEMP%` | `codex exec --sandbox read-only` in a job worktree under `%TEMP%` | Commands started in `C:\` (error 267); in `Projects` they started in the right folder. Worker now warns |
| 2026-12-06 | Retrieval after the ranking fix | New chat `7d9646e1`, local Qwen, Recall | Cited `94c2b2e4`; correct about the unresolved 1.005 rounding |
| 2026-12-06 | History after a restart | Dev server stopped and started | Chat `94c2b2e4` and execution `31e794f9` reloaded intact |
| 2026-12-06 | Gemini CLI and Grok Build, live attempt | Executions `a82f2848`, `fe4e6cc9` (Gemini), `c7487323` (Grok) | Both not signed in for CLI use. Gemini sign-in is Antigravity's; not reused. Stop tested live on `fe4e6cc9` |
| 2026-12-06 | Grok Build live, after fixes | Execution `9473a112` | Grok read the repo and answered correctly (21,216 tokens); Claude Code accepted. Writes refused in a probe |
| 2026-12-06 | Gemini CLI personal sign-in | Owner ran `gemini.cmd` | Refused by Google: individuals must move to Antigravity. `agy` not installed |
| 2026-12-06 | Antigravity CLI (`agy`) for Gemini | Owner approved the install; agy 1.5.25, official installer, SHA-512 checked. Execution `aca115b4` (Gemini works, Claude Code accepts) | Already signed in with the owner's Google account. Read-only enforced by session-only deny rules, probed live: write and command both refused |
| 2026-12-06 | Linux test run before deployment | Owner ran `~/mc-linux-tests.sh` on the Lenovo: throwaway `node:22.23.5-bookworm-slim` container, `41f3f3c` | 484 of 484 pass, none skipped (first run without git and python3 in the container: 473 pass, 4 skipped, one Compose-file test failed for want of git) |
| 2026-12-06 | Production deployment of `41f3f3c` | Owner approved and ran `~/mc-owner-deploy-commissioning.sh` | Health ok locally and over Tailscale; agent switches present in the container and off. First attempt stopped safely at the service stop (Compose needed `MC_PUBLIC_ORIGIN`); fixed with `-p mission-control` |
| 2026-12-06 | Post-deploy checks on the Lenovo | Owner ran `~/mc-commission-checks.sh` (read-only) | Cold backup checksum and gzip OK; data intact (integrity ok, migrations 17 → 22, nothing lost); Compose tests 19 of 19 with the host's own Compose binary and no Docker socket |
