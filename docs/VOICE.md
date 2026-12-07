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

## Speaking-animation hook

```ts
import { speakingBus } from "@/lib/mission/voice/speaking";
const off = speakingBus.subscribe("ozo", ({ speaking, level }) => { /* level is 0 to 1, follows the amplitude envelope */ });
```

The office code was not edited. Nothing subscribes yet.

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

- Any real engine. Executing the downloaded Phonon binary was refused by the tool's permission classifier, so there is no real-engine end to end run, no real RTF or RAM benchmark, no STT latency figures and no audition WAVs. Nothing here is Tested (desktop) against a real engine.
- The full `npm run typecheck`, `npm test`, a Vite build and any browser test of the dock and the settings panel.
- The Lenovo overlay (`deploy/voice/`) was never run; the `PTTS_*` variable names and whisper-server flags are unverified.
- Security alerts are not wired to speech until Sys's incident store is merged. The speaking-animation bus has no subscriber yet. One-device-plays audio ownership is not built (a hidden page does not play).
