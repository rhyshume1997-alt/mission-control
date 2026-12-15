# Character voices

**Implemented in part.** Only the isolated Windows loopback prototype can use these adapters. The Lenovo site has no desktop audio connection. See the [architecture proposal](VOICES-ARCHITECTURE.md) before any integration. No installation is part of this change.

## Prototype configuration

Voice starts disabled. An existing Windows development host can read a trusted owner controlled directory outside the web root from `MC_VOICE_DIR`. Keep the browser and host on the same loopback origin. Never point this setting at an upload folder.

* The default `MC_VOICE_TTS=piper` expects [Piper CLI 1.3.0](https://github.com/OHF-Voice/piper1-gpl/tree/v1.3.0) as `piper.exe` and one reviewed model per character. Use the character ID as the basename, for example `sys.onnx` and `sys.onnx.json`. Text goes through standard input. Raw PCM returns through standard output. The adapter builds the WAV header in memory using the model sample rate.
* Explicitly selecting `MC_VOICE_TTS=espeak` uses eSpeak NG 1.52.0 with its complete data folder. No automatic fallback occurs.
* Both configurations need whisper.cpp v1.7.6 CPU with `whisper-cli.exe` and `ggml-tiny.en.bin`. Check the model against the [versioned model list](https://github.com/ggml-org/whisper.cpp/blob/v1.7.6/models/README.md). Missing assets give **Voice not installed**. Version and licence checks belong to the owner before any future installation.

### Licences

* Review the [Piper licence](https://github.com/OHF-Voice/piper1-gpl/blob/v1.3.0/LICENSE.md) and each separate voice model licence before use.
- [eSpeak NG 1.52.0](https://github.com/espeak-ng/espeak-ng/blob/1.52.0/COPYING) and its supplied English voice data use GPL-3.0-or-later. This is a separately installed command line program. No library is linked or redistributed.
- [whisper.cpp v1.7.6](https://github.com/ggml-org/whisper.cpp/blob/v1.7.6/LICENSE) and the [OpenAI Whisper tiny.en weights](https://github.com/openai/whisper#license) use the MIT licence. Keep the notices with your copies.

## Use

In Office, open a character, or open a chat. Tick **Local voice**. Sign out, account changes and reloads reset the setting and cancel outstanding speech. Each character can read their current status. Use **Read aloud** on a completed chat reply to hear up to the first 2,000 characters. Subtitles show the same words. **Mute** stops playback and leaves **Show subtitles** available without starting the synthesiser. Voice adds no motion. The eight eSpeak British English variants, speeds in words per minute and pitch settings are in `src/lib/mission/characters/voices.ts`.

Where you can type a request, hold **Hold to talk** with the pointer or focus it and hold Space or Enter. Allow microphone access if prompted. If the prompt takes focus, press again. Start speaking when you see **Listening**. Release to transcribe. The limit is 30 seconds. Losing focus or hiding the page discards the recording. Review and edit the words in the usual message box before sending. Characters without an authorised work channel cannot take requests.

There is no wake word or background listener. The browser passes mono audio to the same local host. Both engines use pipes. Mission Control saves no audio, logs no speech payloads and keeps no separate transcript history. Only sending uses the usual chat or hand-off route, including its retention and any provider you choose. Speech itself uses no cloud service.

## Resource checks

Only Normal and AI development permit voice. Before asking for microphone access and again before starting either engine the host checks the shared inference lease, the current process list, creative work, Ozo's memory pressure reading and at least 4 GiB of free system RAM. Resolve, Remotion, Whisper, ffmpeg, Blender and After Effects renders pause voice. Add other renderers by image name to `MC_OZO_HEAVY_APPS`. Chrome, Edge, Firefox or Brave must be in front. An unknown foreground app, a game in front or an unavailable process list keeps voice off. These are checks at launch. Engines exit after each request. See [Resource modes](RESOURCE-MODES.md) and [Ozo](OZO.md).

## NOT RUN

- Windows installation, real microphone permissions, recognition accuracy, playback, voice quality and mute with speakers.
- Live foreground switches, games, renders, low memory and contention with a real model. No CPU or RAM figures were measured.
- End-to-end dictation into a live chat. No desktop companion hotkey was added. The keyboard control works in the web panel only.

The unit tests use a fixture engine and an in-memory microphone stand-in. Tests and CI do not fetch models.
