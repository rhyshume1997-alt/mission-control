# Character voices

## Chromium on the Windows desktop

**Owner instructions, NOT RUN.** The bridge starts off. These steps need separate approval from Rhys before any live change. The Lenovo keeps the existing session and conversation. The extension uses its own popup for speech. The older Local voice checkbox below belongs to the separate loopback prototype.

### Prepare a reviewed build

1. Use the same reviewed revision on both machines. On Windows put the repository at `C:\MissionVoice\app` with its locked dependencies installed using `npm ci`. Use an approved Node 22 release with built in TypeScript support (22.18 or later in that line). Restrict write access to the owner and administrators. Keep the trusted Chrome profile free of other unpacked extensions. An extension ID identifies a registration, it doesn't authenticate files modified by someone with local access.
2. On the Lenovo create a dedicated Ed25519 key outside the checkout and web root. For example, in a private directory run `umask 077`, `openssl genpkey -algorithm ED25519 -out voice-private.pem` and `openssl pkey -in voice-private.pem -pubout -out voice-public.pem`. Give only the service account read access to the private key. Mount it read only in the app container. Set `MC_VOICE_SIGNING_KEY_FILE` to its path inside that container. Check `MC_PUBLIC_ORIGIN=https://homelab.tail2152e0.ts.net`. Leave the switch off.
3. Copy only `voice-public.pem` to the desktop. Compare its SHA256 on both machines. Put it in a private, local, writable folder `C:\MissionVoice\assets`. The replay database lives there. Never put the Lenovo private key or a worker credential in the popup or launcher.
4. Review the versions and licences below. Provide the listed whisper.cpp executable and English model in that folder. For Piper include the executable with its runtime files and two compatible voices named `ozo.onnx` and `sys.onnx`, each with its matching `.onnx.json`. For the explicit lightweight alternative use `MC_VOICE_TTS=espeak` and the complete eSpeak NG distribution instead. No automatic download or remote speech service exists.
5. Generate a random local pipe name with `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. Use the same 64 characters for `MC_VOICE_PIPE` in the existing worker service environment and the launcher below. Keep this value private. Use one worker on the machine. Check the worker runs the reviewed build. Keep job execution gates closed.

### Register only after approval

Create `C:\MissionVoice\voice.cmd` with the following contents, substituting the local pipe name and verifying the absolute Node path. Keep the switches off until the comparison is authorised. Standard output belongs exclusively to Chrome.

```bat
@echo off
setlocal
set "MC_DESKTOP_VOICE=0"
set "MC_VOICE_PIPE=REPLACE_WITH_LOCAL_VALUE"
set "MC_VOICE_DIR=C:\MissionVoice\assets"
set "MC_VOICE_TTS=piper"
"C:\Program Files\nodejs\node.exe" "C:\MissionVoice\app\workers\desktop\voice-native.ts" "%~1"
```

In the owner's Chrome profile open `chrome://extensions`, turn on Developer mode and load only `desktop-companion\voice-extension` unpacked. Check the ID is `almalkglliokdfmplheieedeklgnndkl` and site access is limited to the approved site. Stop on any mismatch. The manifest contains a public identity key. Keep the reviewed files protected and remove developer access after the pilot.

For Google Chrome, check the following per user registry key is unused. Stop if it already exists. Register the supplied manifest from Command Prompt only after checking its path and single allowed origin.

```bat
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\net.missioncontrol.voice" /ve /t REG_SZ /d "C:\MissionVoice\app\workers\desktop\voice-host.json"
```

To start an approved comparison set `MC_DESKTOP_VOICE=1` in the launcher and the existing worker environment. Restart that worker. Set the same switch on the Lenovo service last and restart it in an approved window. This needs no second site or TCP listener. Confirm the clocks agree. A paused mode, global stop, stale readings, competing worker job or unavailable worker prevents use. Leave executor gates alone.

### Ozo and Sys comparison, NOT RUN

Sign in as the operator in Chrome on Windows. Open an existing chat in Normal mode. Select a short visible passage, open the extension and choose **Read as Ozo**. Check the subtitles and **Mute and cancel**. Reopen and repeat the same words with **Read as Sys** at the same volume. Record intelligibility, whether the voices are distinct, start delay, CPU and memory. Repeat with the explicit eSpeak setting only if desired.

In an empty message open the extension and choose **Prepare microphone**. Hold **Hold to talk**. Grant microphone permission only to the reviewed extension. If the prompt closes the popup, reopen and press again. Speak after **Listening** appears. Release within 30 seconds. Edit the draft and check history stays unchanged until you press **Send** once. Use harmless text. Never use voice as an approval.

Repeat while switching tabs, signing out, changing chat and opening Resolve. Check the device closes, playback stops and no late draft appears. Check contention alongside Qwen. Inspect network traffic and temporary folders for audio. Verify the worker resumes after cancellation. Treat unexpected behaviour as a reason to stop the trial.

### Stop and remove

Mute and close the popup. Remove the Lenovo switch and restart the service under the same change controls. Disable the launcher and worker switches and restart the worker. Remove the extension and only the registry key created above. Remove the dedicated key mount and retire the key pair. Keep the replay database while its key is trusted. Check plain text chat still works. No live step in this section has been run.

## Separate loopback prototype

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
