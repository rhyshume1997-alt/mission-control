# Desktop voice for the Lenovo site

**Draft implementation, disabled.** See [owner instructions](VOICES.md). No live installation or physical acceptance has taken place. The worker's existing server protocol stays unchanged.

## Ownership and trust

The Lenovo remains the only authority for sessions, operator permissions, conversations, resource policy and submission. The browser uses the existing signed in site. The Windows native messaging host owns the local speech processes. It has no right to submit a chat, approve work or select a provider. The desktop worker continues to enforce its existing execution rules.

The Chromium popup uses isolated scripts only in the active top document at `https://homelab.tail2152e0.ts.net`. Chrome and the native launcher check the single extension identity. The profile, installed files and local account must be trusted. No content script listens for page commands.

The signed body contains the extension audience, site, hashed account and session, tab, document, session generation, chat, action, host mode and a random host challenge. The browser supplies the document and tab identity. The Lenovo verifies session and chat ownership. Each six second Ed25519 ticket has a fresh ID. The native host records only consumed IDs and expiries in SQLite before use. It checks the same binding throughout and discards the operation on failed renewal. Each popup handles one operation. Renewals sample the site about every 1.5 seconds, so remote changes take time to detect. A fresh signed check precedes delivery. Chrome closes the popup on lost focus.

A private Windows named pipe reserves the worker between claims. It carries single byte resource checks only. Voice waits for fresh worker telemetry and the local foreground check. The worker refuses claims until disconnect. A lost connection aborts the engine. The popup bounds audio in memory and receives playback in small native messages. No worker credential crosses this pipe.

## Interaction

1. An authenticated operator opts in for the current tab. Verify the active origin, top level frame, assistant entitlement and session generation. A short lived authorisation issued by the Lenovo binds a random request ID to that operator, tab, conversation and operation. The native host must verify the signature, expiry and audience and consume each ID once. Keep the session cookie in the browser. The desktop receives no bearer session or worker credential.
2. Require a visible local hold gesture for capture. Keep capture and playback in the trusted desktop component. The site cannot start background recording. The extension checks focus and the current session throughout. Release closes the device. A lost hold, timeout, hidden tab or connection failure discards the buffer. Enforce a 30 second ceiling independently of the page.
3. Pass PCM through memory to whisper.cpp. Return only editable text to the originating document if the request and account still match. Keep the draft in memory with persistence and telemetry disabled. The operator reviews the text and presses the existing Send control. Normal provider and conversation retention rules apply only after that action.
4. For playback, send only the selected visible text and a fixed character identifier to the desktop. Piper is the preferred synthesiser. Offer eSpeak NG as an explicit lightweight alternative. Display the same words as subtitles. Muting or changing account stops playback and clears pending work.

## Resource policy and failures

Use the stricter of the signed host mode and the local desktop checks. Allow Normal and AI development only. Require a fresh mode reading, available memory, a free inference slot and no game or render before opening the microphone. Repeat at engine launch and hold a shared desktop reservation through completion. A host process lease alone cannot arbitrate desktop GPU use. Coordinate with the existing worker before enabling this design. Pause on lost focus, stale telemetry, a mode change or a busy desktop. Release the reservation on cancellation and on every exit.

Keep audio on the desktop. Never send it to the Lenovo, write audio files or include speech payloads in logs, crash reports or analytics. Use bounded pipes and terminate child processes on cancellation. Only fixed operations and reviewed local model paths are allowed. No arbitrary commands, automatic downloads or cloud fallback. Missing assets show **Voice not installed**. Reject mismatched or replayed replies and invalidate pending work on sign out, expiry or conversation changes. Text chat remains available.

## Evidence before enablement

Review the protocol and origin restrictions first. Then prove isolation across accounts and tabs, interrupted permissions, stale replies and replay attempts. Inspect network traffic and temporary files for audio. Measure CPU and memory alongside Resolve and Qwen. Check microphone release, subtitles and mute on the physical desktop. Verify the existing chat receives exactly one reviewed message. Companion hotkey design and physical testing remain outstanding.
