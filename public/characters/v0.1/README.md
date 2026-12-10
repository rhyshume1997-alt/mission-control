# Mission Control Character Pack | v0.1.0

## Ready to integrate, not a finished animation library

This pack contains all seven characters: Ozo, Claude, ChatGPT, Gemini, Qwen, Meta and Grok. The supplied approved character artwork is preserved in `references/`. The runtime defaults are intentionally conservative so the five human characters keep their approved outfits and proportions. Grok uses the proposed compact astronaut pilot.

Open `Character Lab.html` directly after extracting the ZIP. It runs locally with no server, build step or network access. All 22 requested states can be selected. The demo is a visual simulation only and does not call AI services.

### Asset inventory

* `characters/`: seven 256 x 256 RGBA PNG standees. Ground anchor is (128, 244); all are centered and have transparency. Human artwork was cropped and background extracted from approved turnaround sheets, so minor edge halos or floor remnants may remain. Ozo and Grok are generated sprite cutouts. Original high resolution source art is untouched.
* `references/`: approved individual concept sheets and lineups, including earlier proposed Grok team art. Grok does not yet have a standalone approved turnaround. Direct provider marks in original and extracted artwork have been retained; custom original symbols would require a separate art pass.
* `previews/`: five procedural 12-frame breathing cycles (150 ms per frame, looping) in PNG strips, animated WebP and GIF. These keep the approved designs but do not contain independently animated eyes.
* `motion-tests/`: five real generated 9-frame idle tests with original source GIFs, normalised PNG strips, animated WebP and GIF. Ozo and Grok default to their generated idle. Claude, ChatGPT and Gemini alternates can be enabled for comparison; they contain differences from the approved reference artwork. Frame timings are in `manifest.json`. The Ozo and Claude pose directories contain single generated state illustrations, not separate completed animations. The source GIFs of the pose collections are slideshows, not intended for runtime playback.
* `runtime/`: no-dependency JS and CSS component, with a browser manifest. CSS supplies motion fallbacks for the other states. The runtime does not perform actual walking limb articulation, typing fingers, waving hands or independent eyelid motion. The optional Ozo key poses change the illustration for selected states.
* `manifest.json`: authoritative timing, paths, anchors, quality and state mapping.

### Integration for Claude Code

1. Inspect the current Mission Control repository and existing Ozo implementation. Preserve all existing artwork and animation sources. Do not replace existing Ozo behavior until the new component is reviewed. Copy the pack contents (or required folders) into a versioned static asset directory served by the application, e.g. `/characters/v0.1/`. Never use a Windows absolute path in browser code. Use the actual repository asset convention.
2. Load `runtime/characters.css`, `runtime/manifest.js` then `runtime/characters.js` in that order. In React/Next.js use a client component; mount in a useEffect after the scripts load, and call destroy on cleanup. This is a browser implementation, not SSR markup. Example:

```js
const mascot = window.MissionCharacters.mount(element, {
  id: 'claude', size: 112, baseUrl: '/characters/v0.1/'
});
mascot.setState('build');
mascot.setState('celebrate', { settleTo: 'idle', restart: true });
mascot.setFacing('left');
// On unmount:
mascot.destroy();
```

3. Drive state from authoritative server task records. Idle only when no task is active. `queued` or `awaiting_approval` -> wait; `planning` -> think; `running` -> type unless the task has an explicitly mapped activity; `reviewing` -> review; `failed` -> frustrated; `completed` -> celebrate, then derive next state from the latest server record; `offline` -> sleep. Cancel old one-shot timers on new state updates. Do not mark work complete based on animation duration. Unknown states fall back to idle. Use stable task IDs to avoid replaying completion on polling. Do not conflate model confidence or visual personality with factual reliability or authority.
4. Use real position changes for walking: a separate parent controls X/Y, duration and collision; the sprite only supplies the visual motion. Do not move characters while idle merely to suggest work. Use a single artefact object with an ID for real handoffs. Animate pass and receive only on recorded transfer events. Keep the status signal external and accessible; avoid rendering sensitive data in the character UI.
5. Implement per-character frame animation later by adding dedicated sheets and metadata to the manifest. Each PNG strip is left-to-right, 256 px per cell; all frames share the same coordinate system. Use an elapsed-time clock and the provided frame durations rather than assuming a uniform FPS. Do not interpolate between states with unrelated key poses. Prefer WebP for ready previews; CSS background positioning or canvas can be used for final strip playback. Keep a static fallback.
6. Support prefers-reduced-motion (already handled by this runtime), visibility-based animation suspension in the host application, and sensible 64 to 128 px sizes. Test desktop, iPhone and Samsung tablet. This pack is not performance benchmarked on your devices. Test dark/light backgrounds, offline assets, missing files, approval and task transitions, concurrent tasks, disconnection and reconnection, and rapid state changes. Confirm existing Mission Control routes and behavior still pass tests.

### Next artwork pass

All 22 states are available as runtime visual fallbacks, but bespoke rendered animation is incomplete. Prioritise a true walk cycle and a true working cycle for each character, then expressions, handoffs and sleep. Keep the approved full resolution concept sheet as reference. Qwen and Meta need genuinely articulated idle frames; the other human idle tests need consistency review. Grok needs a final reference sheet. Do not claim the fallback animations are production final.
