# Voice engines on the Lenovo: owner checklist

Status: prepared, not deployed, not run. Nothing here has been run on the Lenovo. Mission Control works without any of it: with no engine it
shows subtitles and says so.

1. **Check the CPU.** The Lenovo is an i5-1235U (told to us by the owner's side, not measured by this work) with AVX2, FMA and F16C all present, so Phonon's
   Linux build is expected to run there. Still run `sh deploy/voice/check-cpu.sh` once: it must report AVX2, FMA and F16C and at least 1.5 GB available.
   If it does not, stop: the prebuilt Phonon engine will not run, and the plan's Kokoro or Piper fallback is needed.
2. **Stage the files on a machine you trust, then copy them over.** Do not let the engines download at run time. The exact files, sizes and
   SHA-256 values are in `docs/VOICE.md` (and were verified on the desktop). Verify each hash again on the Lenovo with `sha256sum -c`.
3. **Check the pinned images.** `compose.voice.yml` already pins both images by digest (read from ghcr.io on 2026-12-07). Before starting, run
   `docker buildx imagetools inspect <image>:<tag>` for each and confirm the digest matches the file. Never run with a floating tag.
4. **Set the three folder variables** in the environment file you pass to `install-host.sh`: `MC_VOICE_MODEL_DIR`, `MC_VOICE_VOICES_DIR`,
   `MC_VOICE_STT_MODEL_DIR`.
5. **Start the overlay:** `docker compose -f deploy/docker-compose.yml -f deploy/voice/compose.voice.yml up -d`. The limits are 768 MB and 3 CPUs for
   speech, 600 MB and 4 CPUs for transcription. They are caps, not measurements.
6. **Confirm nothing is reachable from outside:** `ss -ltnp | grep -E '8880|8178'` must show nothing on the host (the engines live inside the
   Mission Control container's loopback), and `docker compose ps` must show no published ports for them.
7. **Open Settings, then Voices.** It should name the engine and not say "FIXTURE". Press "Hear Ozo", then use "Hold to talk" and read what comes back.
8. **Listen to the samples** (`voice-samples/` from the desktop run) before keeping the casting.
9. **Watch memory for a day** (`docker stats --no-stream`). If the Lenovo falls under about 1.5 GB available, stop `phonon-tts` and `whisper-stt`; subtitles carry on.
10. **Rollback:** `docker compose -f deploy/docker-compose.yml up -d` without the overlay, then remove the two containers. No data is kept by the engines.
