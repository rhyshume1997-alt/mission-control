# Character voices

Status key: Implemented, Tested (unit, host, fixture), Tested (desktop) = run against a real engine on the owner's desktop, Deployed = running on the Lenovo.
Right now: Implemented and Tested with a labelled fixture engine. **Not Tested (desktop) against a real engine. Not Deployed.** See "Not run" below.

## What it does

- `src/lib/mission/voice/`: the adapter interface (`engine.ts`), an HTTP adapter for loopback engines, a labelled fixture engine, a bounded priority queue,
  an in-memory phrase cache, the speakable-text filter, the service, WAV and envelope helpers, push-to-talk capture helpers and the speaking-animation bus.
- `src/lib/mission/host/voice-router.ts` and `voice-store.ts`: operator-only routes under `/api/v1/voice/` (state, settings, speak, events, audio, transcribe, queue).
  Writes need the same-origin header like every other route. Migration `0031_voice_settings.sql` holds one row of settings.
- `src/components/mission/voice/`: the dock (subtitles, global mute, hold to talk) mounted in the shell, the voices panel in Settings, the audio player.
- `deploy/voice/`: an overlay compose file, a CPU-feature check and the owner's checklist.

## Rules the code enforces

- Only real events are spoken: an approval that is pending, or a task that has succeeded or failed. The host checks the id against the agent tables, and speaks a fixed phrase for the character. There is no "progress" event. A spoken reply is the operator's own request.
- Kiosk surface (`x-mc-surface: kiosk`, sent by the tablet pages) gets fixed phrases only: replies, settings changes and the microphone are refused with 403.
- Push to talk: the microphone is requested on press and every track is stopped on release or after 30 seconds. The upload is 16 kHz mono 16-bit WAV, at most 1,000,000 bytes, 0.3 to 30 seconds. It is read with a byte cap, never written to disk, and the buffer is zeroed afterwards. Rejected clips never reach the engine.
- The engine URL must be http on 127.0.0.1, localhost or [::1]. With none configured, or with the voice muted, the line still appears as a subtitle, saying why it was not spoken.
- The phrase cache is in memory only (24 MB, 200 entries, 2 MB per entry); the host keeps the last 12 utterances (12 MB) for playback.

## Speaking-animation hook and the office adapter

The player emits one event per animation frame while a line is audible (`speakingBus`, `src/lib/mission/voice/speaking.ts`). The office agent should not use that
raw bus; it imports the adapter, which smooths it into one amplitude per character:

```ts
import { officeSpeaking } from "@/lib/mission/voice/office-adapter";
const off = officeSpeaking.subscribe((levels) => { mouth.scaleY = 0.1 + levels.ozo * 0.9; }); // levels: all eight characters, 0 to 1, on change
officeSpeaking.level("sys");                                                                  // or read one value inside your own render loop
off();                                                                                        // on unmount
```

It draws nothing, owns no timers, never touches the network, and a level not refreshed for 400 ms falls back to 0 so a mouth cannot stay open. A device that is not the
audio owner plays nothing, so it emits nothing: the office shows subtitles only there. The office code was not edited, and nothing subscribes yet. Tested: `office-adapter.test.ts`.

## Push to talk goes into the Ozo message box

The transcript is dispatched as a cancelable `mc-voice-transcript` event. `ozo-workspace.tsx` (through `useVoiceTranscript`) appends it to the message box as ordinary, editable
text, capped at the box's 4,096 limit, and takes the event so the dock does not show a second copy. Nothing is sent: the operator reads it, edits it and presses Send. If no Ozo
chat is open, or a send is in progress, the dock shows the text in its own editable box with a Copy button instead.

## One device plays (the audio-owner lease)

Held on the host (`src/lib/mission/voice/lease.ts`, in memory only). The page makes a random id for its browser (`localStorage`, nothing personal) and sends it with every poll.
- The last device to interact (a pointer press or key press on an operator page, throttled to one claim per 10 seconds) claims playback with `POST /api/v1/voice/lease`.
- Only the owner is given the audio address and envelope. Every other device receives the same lines as subtitles with the note "Playing on another device", and `GET audio/:id`
  answers 409 `not_audio_owner` for it, so this is enforced on the host and not only in the page.
- The owner keeps the lease by polling while its page is visible. If it stops (tab hidden, closed, asleep) the lease lapses after 120 seconds and the next visible device that polls
  picks it up. A hidden page never claims. The tablet kiosk never claims by touch, but it can pick up a vacant lease.
- Restarting the host forgets the lease; the next visible poll or touch sets it again.

## Security alerts (Sys)

Kept ready, not yet fed. `createVerifier(db, alerts?)` takes a lookup that Sys's incident store will supply when it merges: incident id in, severity of an open incident out.
Until it is supplied, no alert can be announced. When it is, an alert is always spoken by Sys, in one fixed phrase for the severity (`alertPhrases` in `casting.ts`: low,
medium, high, critical). Nothing from the incident (title, host, detail) reaches the speech engine or the subtitle, and an unknown severity is refused. Tested with a stub
lookup in `voice.test.ts` and `voice-host.test.ts`. Wiring it is one line in `router.ts` where `createVerifier(db)` is called.

## Casting (owner's direction, 7 December 2026)

Phonon 31M English voices, chosen from the catalogue's own descriptions. **Nobody has listened to them yet**: they are provisional until the owner auditions the samples. Personality comes from the voice, the
wording of the fixed phrases (`fixedPhrases` in `casting.ts`) and nothing else: the Phonon server cannot change pace per request, and there is no pitch control.

| Character | Direction | Voice | Catalogue description (abridged) |
|---|---|---|---|
| Ozo | energetic, enthusiastic, unintentionally funny | Micah (US) | "Buoyant and high in energy, with a playful lift" |
| Claude | older, experienced engineer who overcomplicates everything | Spencer (UK) | "Light and airy... a slow, patient delivery" (alternate: the character voice Master Aldric, a wise old wizard) |
| ChatGPT | intelligent, relaxed technology enthusiast | Trevor (US) | "Buoyant energy over a resonant mid-low core, phrases landing softly" |
| Gemini | reserved, thoughtful, highly intelligent | Bryony (UK) | "Full, rich mid-range tones, softly relaxed" |
| Qwen | calm, efficient, dependable | Hadley (US) | "Settled, even-toned and genuinely kind" |
| Meta | friendly, imaginative, playful | Lottie (UK) | "Sparky... the range to drop low for one line then climb back" |
| Grok | direct, confident, sarcastic | Preston (US) | "Trim, focused delivery with clean edges... steady, low-set core" (the sarcasm is in the words) |
| Sys | grumpy Scottish security officer | Edwin (UK) | "Efficient and firm" |

**Scottish voices:** none. The catalogue (102 voices, read from `voices.jsonl` at commit `0ee17205`) has 13 en-GB voices, 12 en-US and 12 fictional character voices, and none is described as Scottish. Sys therefore has the closest
British voice, Edwin, and **no accent is faked**; its grumpiness is in the written phrases. If the owner prefers another British voice for Sys it is one line in `casting.ts`.
All voices are original synthetic voices from the catalogue; none is chosen to imitate an identifiable person (the model card forbids impersonation, quoted below).

## Speaking conversation replies (opt-in)

Settings, Voices has "Speak replies from the character I am talking to", off by default, with a length cap (40 to 600 characters, default 280). When on, a finished reply is offered to the host with its message id. The host
refuses it unless the setting is on (`replies_off`), cuts it at a sentence end within the cap (the full reply stays on screen), speaks it once even if two pages are open (de-duplicated by message id), strips code, links and
secret-shaped text as before, and keeps nothing after playback beyond the 12-line playback ring. The Ozo box and the workspace conversation view (`chat-view.tsx`, per-message character) call it. **Kiosk mode:** the kiosk is refused
replies (403) and the events endpoint withholds every reply line from it, so no private conversation text reaches a shared tablet; it gets only the fixed announcements. Tested: `voice.test.ts` and `voice-host.test.ts`.

## Windows isolated test: what was checked before asking the owner (7 December 2026)

Nothing below executed the engine. The engine has not been run.

**Provenance.** Publisher: the `gradium-ai` GitHub organisation (Gradium, gradium.ai), repository `xn-ptts`, release `v0.8.1`, published 4 December 2026 08:59 UTC by `github-actions[bot]` from the "Native packages" CI run. The tag
`v0.8.1` (annotated, tagger `davencyw`, tag object unsigned) points at commit `c59d579471b6fb5d90bff307ed109b55b6e2c294`, "Merge pull request #423", committed by GitHub with a valid signature. The asset `ptts-0.8.1-x86_64-pc-windows-msvc.zip`
(7,905,881 bytes) has SHA-256 `a579f68532ddc6f563d04e51d4e4051848bd80ecd87c51928a69cdf1e6bef35b` in the release's `SHA256SUMS` and in the GitHub asset digest, and the downloaded zip hashes to the same value. The executable inside,
`ptts.exe` (21,715,456 bytes), has SHA-256 `b7cb40953fa0d5833e8263d2aa15a8d5915bba1249b8f2a6e679dbf38d561fc9`. The release publishes a hash for the zip only, so the exe is matched through the zip. It is not Authenticode-signed, and GitHub holds
no build attestation for the asset (the attestations API answered 404). The zip holds no DLLs. The exe imports only Windows system DLLs, and contains a Hugging Face client and `ws2_32`, so it can use the network: the isolation below denies it.

**Defender.** `MpCmdRun.exe -Scan -ScanType 3 -File <folder> -DisableRemediation`, as a standard user (not an administrator), on the extracted release folder, the whole quarantine folder and the final isolated folder: "found no threats" each time.
Signature version 1.463.646.0, updated 7 December 2026 00:04. **Caveat:** Microsoft Defender is in Passive Mode on this machine, because Norton 360 for Gamers is the registered primary antivirus (Windows Security Center shows it enabled and up to date; this was reported by the lead, who read it from SecurityCenter2). `Get-MpComputerStatus` therefore reports Defender's own on-access protection and behaviour monitoring as False, and tamper protection is on. I changed nothing. On-access protection was active through Norton, not Defender, during this work, and the on-demand Defender scans above still ran.

**Licences, each checked separately (quotes from the sources):**
- Engine (runtime), `ptts.exe`: "The code is **MIT OR Apache-2.0**, at your option" (`xn-ptts` README, License section); `LICENSE-MIT` and `LICENSE-APACHE` are in the release zip. "Model weights and voices are distributed separately and have their own terms."
- Model, the exact file `model.q8.gguf` from `gradium/phonon-31m-en` at commit `8f7a37c94a4c58b04c8287300c53f11d2e208eae` (SHA-256 `a7d9aad2...bae`): the repository's `LICENSE` file at that commit is the Apache License 2.0 and the card says
  "The weights, tokenizer and voices in this repository are released under Apache 2.0, which allows commercial use." Its front matter reads `license: apache-2.0`. **The 40M models are the non-commercial ones** ("phonon-40m-en ... CC BY-NC 4.0", and the API
  confirms `cc-by-nc-4.0`); none of them is used, downloaded or referenced by the launcher. This is the 31M model.
- Decoder: the Mimi decoder weights the CLI uses are inside the 31M checkpoint (the loader reads `mimi.*` tensors from it, `ptts/src/loader.rs`), so they fall under the same Apache-2.0 grant above. The separate `gradium/phonon-mimi` repository
  (card: only `license: apache-2.0`, no text) is not used by the CLI and is not in the isolated folder. Note for the record: Kyutai's original `kyutai/mimi` is CC-BY-4.0 (attribution), which also allows commercial use; the model card credits
  "the Mimi codec, developed by Kyutai". Keep that credit with any redistribution.
- Voices: `gradium/phonon-voices` at commit `0ee17205f254b5abc43b266c8a0f215565c352f7` declares `license: apache-2.0` for the whole repository and has no per-voice licence file. The eight chosen voice files (Micah, Spencer, Trevor, Bryony, Hadley,
  Lottie, Preston, Edwin) each hashed equal to the repository's published LFS SHA-256. **Plain statement:** there is no per-voice text to quote beyond that repository-level Apache-2.0 declaration; the model card adds: "Do not use Phonon to impersonate a real person,
  to deceive listeners about who is speaking, or to clone a voice without the speaker's consent. Tell listeners when speech is synthetic where that matters to them." We use catalogue voices as published, clone nothing, and the UI says
  the voices are synthetic. Not legal advice. If the owner wants a voice dropped for lack of per-voice text, say which and it is one line.

**Launcher hardening after the lead's argument review (three fixes, plus cleanup).** The folder is fixed in `run-ptts.ps1` (there is no `-Root` parameter, so `icacls` can only ever touch that folder). `-Text` must start with a letter or digit
(`^[\p{L}\p{N}][\p{L}\p{N} .,!?'-]{0,299}$`) and is passed after `--` (the CLI is `clap`-based, `ptts/src/bin/ptts/main.rs`), so it can never be read as a flag. `run-ptts.ps1` reads `IsolatedRun.ps1` and `manifest.psd1` once as bytes, checks them against SHA-256
values embedded in it, and runs them from those same bytes (tested: an appended comment in either file is refused). New `-Mode cleanup` removes the AppContainer profile's grants on the folder (`icacls /remove /T`) and deletes the profile (`DeleteAppContainerProfile`);
tested only against a scratch folder and a separate test profile (6 of 6 isolation tests pass, including cleanup), not run against the real folder. Script hashes after the fix: `run-ptts.ps1` 6cfef6a1f2d39cd7e843847b4d7426f39035d9b30e617a075c27440635208dfd,
`IsolatedRun.ps1` d74aa93d1ea72b5b63d310dbda26963919e962d86320d4ffe3f8cabf679a23fe, `manifest.psd1` 65cbe57d3926decaf2464079872419540525f3d4ce807f7b722a7bcc6af2db06 (`.gitattributes` pins LF so a checkout hashes the same).

**Source build: not practical now.** No Rust toolchain is installed here (`cargo` and `rustc` absent), and a Windows build needs rustup plus the MSVC build tools (several GB) and a fresh dependency download. The release binary is built by the project's own
CI from a signed commit, so the isolated run uses it. A source build from tag `v0.8.1` remains a later option for the Lenovo.

**Isolation (no administrator, no weakened protections).** Windows Sandbox is not present on this machine (no `WindowsSandbox.exe`), so the choice is an **AppContainer launcher plus a Job Object**, in `deploy/voice/windows-isolated/`:
a per-user AppContainer profile with no capabilities (so the operating system itself refuses all network, including loopback); access granted by `icacls` to one dedicated folder only, `C:\Users\rhysh\Projects\mc-voice-iso` (the program, model and eight voices,
nothing else; write access only to its `out` and `tmp`); a clean environment block of eight variables, no inherited ones; working directory inside the folder; a Job Object with a 1 GB memory cap, a hard CPU cap of 25 percent of the machine (about four of
sixteen threads), one process, kill on close; a 120 second limit; and a sampler every 200 ms that reads `Get-NetTCPConnection` and `Get-NetUDPEndpoint` for the process id and kills and fails the run on any non-loopback connection. The launcher
re-checks the SHA-256 of the exe and of all 13 data files before every run and refuses on any difference. It never touches Defender, SmartScreen or any Windows setting.
**Proven with harmless Windows programs only** (`Test-Isolation.ps1`: `cmd.exe` and `curl.exe` copied into a scratch folder, 5 of 5 pass): clean environment (no user variables), no internet (curl: could not resolve host), no loopback (connection refused),
writes only inside `out` and `tmp`, and the time limit kills a busy loop. **Not proven:** the memory cap's kill (no test program allocated memory), and the sampler's kill path (the AppContainer prevents any connection, so there was nothing to sample).

The engine's first real run may fail cleanly for a reason nobody can see in advance (a missing file or an unsupported option); because it has no network, that would be an error message, not a download.

## The Lenovo

Told to us as a fact about the owner's own machine, not measured by this work: the Lenovo is an i5-1235U with AVX2, FMA and F16C all present, so Phonon's Linux build is expected
to run there (it needs AVX2, FMA and F16C for its q8 kernels). `deploy/voice/check-cpu.sh` still confirms it on the machine itself as step 1 of the owner checklist. The Phonon
image carries an x86-64-v3 and a v2 build and picks one at start (`ptts-openai-server/Dockerfile:12-20`, `select-cpu.sh`). The whisper.cpp `main` image is built generically
(`-DGGML_NATIVE=OFF`, `.devops/main.Dockerfile`), so its speed on that CPU is unknown until measured.

## Deployment overlay: what was verified (7 December 2026)

Read from the projects' own source, not from memory. NOT RUN: no container was started.
- Phonon server (`gradium-ai/xn-ptts`, `ptts-openai-server`): `PTTS_ADDR` `src/main.rs:26`, `PTTS_MAX_CONCURRENT_REQUESTS` `:36` (README.md:64), `PTTS_MODEL` `:50` (README.md:60),
  `PTTS_VOICE_DIR` `:64` (each `*.safetensors` is a voice named by its file stem), `PTTS_VOICE_CATALOG` `:72` (README.md:39: empty serves only the checkpoint's voices), `PTTS_QUANT` `:96`,
  `PTTS_LANG` `:103` (required), `PTTS_IGNORE_SPEED` `:145`. All names in the compose file were right. **One correction:** a `speed` other than 1.0 is a 400 unless `PTTS_IGNORE_SPEED=true`
  (README.md:90), so the overlay now sets it; Phonon then speaks every character at its normal pace, and the per-character speed setting has no effect with this engine.
  Also added a small writable tmpfs for `HF_HOME` (`Dockerfile:47`), since the root file system is read-only. The image runs as uid 1000 with entrypoint `ptts-openai-server`.
- whisper.cpp server (`ggml-org/whisper.cpp` tag v1.9.6, `examples/server/server.cpp`): `-t/--threads` `:210`, `-nt/--no-timestamps` `:234`, `-m/--model` `:239`, `--port` `:251`,
  `--host` `:252` (default 127.0.0.1, `:59`), `POST /inference` with multipart field `file` `:831-844`, `GET /health` `:1229`. All flags in the compose file were right. The image
  entrypoint is `bash -c` with `/app/build/bin` on PATH, so the overlay's `entrypoint: whisper-server` is correct. The `main` image is amd64 only.
- Image digests (index digests, read from ghcr.io with an anonymous read-only token on 7 December 2026): `ghcr.io/gradium-ai/ptts-openai-server:0.8.1` is
  `sha256:30cd25e41d2277c0f24dd698bcba0bc75151ed1bbf9e6ce47d5cd184a6f6fee9`; `ghcr.io/ggml-org/whisper.cpp:main` is
  `sha256:3035ceb84e41a5b80466faeb92fc154d3ed2325ccb6b17d1369bf5afbbe68597`. The whisper tag is a floating build of the main branch (the project's latest release is v1.9.6, published
  23 November 2026), so the digest is what makes it fixed. The owner can re-check both with `docker buildx imagetools inspect` before starting.

## Engine and files (verified on the desktop)

Phonon 31M English: GitHub organisation `gradium-ai` (site gradium.ai, repo `xn-ptts`, release v0.8.1 published 4 December 2026 by CI, commits GPG-verified), Hugging Face `gradium/phonon-31m-en` (420,510 downloads, created 19 October 2026). Licence files read: Apache-2.0 on the model repo, MIT and Apache-2.0 on the runtime. Neither organisation has the platform's verified badge. The Windows binary is not code-signed.

| File | Bytes | SHA-256 (matches the published value) |
|---|---|---|
| `model.q8.gguf` | 64,512,352 | `a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae` |
| `phonon-mimi/model.safetensors` | 41,227,148 | `1a31d01ce2b87704baf3333a22432e449f9be61e497f8b5e107a5d9407994bdb` |
| `ptts-0.8.1-x86_64-pc-windows-msvc.zip` | 7,905,881 | `a579f68532ddc6f563d04e51d4e4051848bd80ecd87c51928a69cdf1e6bef35b` |
| `ggml-base.en-q5_1.bin` | 59,721,011 | `4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f` |

The eight cast voice files, the full list and the casting table are in the voice plan. Moonshine small streaming English (`quantized_26_11_07`, nine files, 224,388,014 bytes) matched the published MD5 for every file; SHA-256 values were recorded locally.

## Tests run (desktop, 7 December 2026, commit 984cd9f)

- `node --test src/lib/mission/voice/*.test.ts src/lib/mission/host/voice-host.test.ts`: 19 tests, 19 pass (adapter contract against the fixture engine and a loopback fixture HTTP server, queue and cache limits, transcription size, format and duration caps, zeroed buffers, no file written, route permissions and same-origin writes, kiosk refusals, genuine-event verifier on reduced tables with the real column names).
- `node --test` on `host.test.ts`, `release-host.test.ts`, `resilience-host.test.ts`: 25 tests, 24 pass; the one failure is the known Windows-only "deployment safeguards" test.
- ESLint on the voice files: clean.
- TypeScript: a narrowed `tsc --noEmit` over the voice files, the router, the settings page and the shell was clean. The full `npm run typecheck` was queued behind other heavy jobs and not run.

## Not run

- Any real engine. Executing the downloaded Phonon binary was refused by the tool's permission classifier and is now an owner decision, so there is no real-engine end to end run, no real RTF or RAM benchmark, no STT latency figures and no audition WAVs. Nothing here is Tested (desktop) against a real engine.
- The Lenovo overlay was never started, and its images were not pulled. Only the registry digests and the projects' source were read.
- A Vite build and any browser test of the dock, the settings panel and the Ozo message box wiring (the transcript hook and the lease claim are covered by host and unit tests, not by a browser).
- Security alerts are not fed to speech until Sys's incident store is merged (the hook and the fixed phrases are tested against a stub).
