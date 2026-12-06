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

## Phases 4 to 9

**Status: Not started**

## Blockers needing the owner

| # | What | Why the agent cannot do it |
|---|---|---|
| B1 | Run any `sudo` step on the Lenovo (deploys, Docker, service changes) | Needs the owner's password |
| B2 | Choose a passphrase and destination for the encrypted off-box backup | Secret only the owner should hold |
| B3 | Close old Terminal tabs in the Claude app (limit of six) | Tabs the owner typed in cannot be closed by the agent |
| B4 | Ozo relay: one Windows firewall rule (administrator), copy three files to the Lenovo, `sudo` redeploy (docs/OZO-RELAY.md) | Needs Windows administrator approval and the Lenovo password |

## Evidence log

| When | What | Command or method | Result |
|---|---|---|---|
| 2026-12-05 | Fleet freshness, both collectors | Dashboard Fleet page | Both Current |
| 2026-12-05 | llama.cpp speed and VRAM | `llama-bench` script (scratch), `nvidia-smi` | Table in Phase 2 |
| 2026-12-05 | Qwen 4 thinking-on code quality | Generated tests run with `unittest` | 5 of 5 passed |
