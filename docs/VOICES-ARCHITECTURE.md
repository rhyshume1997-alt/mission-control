# Desktop voice for the Lenovo site

**Proposal for review.** No bridge is implemented or authorised. The current web prototype only works on a Windows loopback host. Installing a second Mission Control instance would split the conversation history. Leave the Lenovo and the current worker protocol unchanged.

## Ownership and trust

The Lenovo remains the only authority for sessions, operator permissions, conversations, resource policy and submission. The browser uses the existing signed in site. The Windows companion owns the local speech processes. It has no right to submit a chat, approve work or select a provider. The desktop worker continues to enforce its existing execution rules.

For review, prefer an extension limited to the exact approved HTTPS origin and a Windows native messaging host registered to that extension only. This would avoid an additional listening port. It would still introduce a communication channel and requires explicit design approval before a build. No new endpoint, extension or registration is included here.

## Proposed interaction

1. An authenticated operator opts in for the current tab. Verify the active origin, top level frame, assistant entitlement and session generation. A future short lived authorisation issued by the Lenovo should bind a random request ID to that operator, tab, conversation and operation. The native host must verify the signature, expiry and audience and consume each ID once. Keep the session cookie in the browser. The desktop receives no bearer session or worker credential.
2. Require a visible local hold gesture for capture. Keep capture and playback in the trusted desktop component. The site cannot start background recording. The extension checks focus and the current session throughout. Release closes the device. A lost hold, timeout, hidden tab or connection failure discards the buffer. Enforce a 30 second ceiling independently of the page.
3. Pass PCM through memory to whisper.cpp. Return only editable text to the originating document if the request and account still match. Keep the draft in memory with persistence and telemetry disabled. The operator reviews the text and presses the existing Send control. Normal provider and conversation retention rules apply only after that action.
4. For playback, send only the selected visible text and a fixed character identifier to the desktop. Piper is the preferred synthesiser. Offer eSpeak NG as an explicit lightweight alternative. Display the same words as subtitles. Muting or changing account stops playback and clears pending work.

## Resource policy and failures

Use the stricter of the signed host mode and the local desktop checks. Allow Normal and AI development only. Require a fresh mode reading, available memory, a free inference slot and no game or render before opening the microphone. Repeat at engine launch and hold a shared desktop reservation through completion. A host process lease alone cannot arbitrate desktop GPU use. Coordinate with the existing worker before enabling this design. Pause on lost focus, stale telemetry, a mode change or a busy desktop. Release the reservation on cancellation and on every exit.

Keep audio on the desktop. Never send it to the Lenovo, write audio files or include speech payloads in logs, crash reports or analytics. Use bounded pipes and terminate child processes on cancellation. Only fixed operations and reviewed local model paths are allowed. No arbitrary commands, automatic downloads or cloud fallback. Missing assets show **Voice not installed**. Reject mismatched or replayed replies and invalidate pending work on sign out, expiry or conversation changes. Text chat remains available.

## Evidence before enablement

Review the protocol and origin restrictions first. Then prove isolation across accounts and tabs, interrupted permissions, stale replies and replay attempts. Inspect network traffic and temporary files for audio. Measure CPU and memory alongside Resolve and Qwen. Check microphone release, subtitles and mute on the physical desktop. Verify the existing chat receives exactly one reviewed message. Companion hotkey design and physical testing remain outstanding.
