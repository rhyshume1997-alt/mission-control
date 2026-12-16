import { onSessionChange } from "../workspace/session-generation.ts";

type Settings = { enabled: boolean; muted: boolean };
export function createVoiceSession() {
  let settings: Settings = { enabled: false, muted: false };
  let pending = new AbortController();
  let playback: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const holds = new Set<() => void>();
  function subscribe(group: Set<() => void>, callback: () => void) {
    group.add(callback);
    return () => { group.delete(callback); };
  }
  function stop() {
    const previous = playback;
    playback = undefined;
    previous?.();
  }
  function change(next: Settings) {
    settings = next;
    stop();
    if (!next.enabled) {
      pending.abort();
      pending = new AbortController();
      holds.forEach(cancel => cancel());
    }
    listeners.forEach(listener => listener());
  }
  const dispose = onSessionChange(() => change({ enabled: false, muted: false }));
  return {
    dispose, change, stop,
    ownPlayback(cancel: () => void) { stop(); playback = cancel; },
    forget(cancel: () => void) { if (playback === cancel) playback = undefined; },
    signal: () => pending.signal,
    snapshot: () => settings,
    subscribe: (fn: () => void) => subscribe(listeners, fn),
    registerHold: (cancel: () => void) => subscribe(holds, cancel),
  };
}
