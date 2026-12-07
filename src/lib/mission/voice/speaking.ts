import type { CharacterId } from "../characters/manifest.ts";

/**
 * Speaking-animation hook. The voice player emits here while a character's line is audible; the office (or any other view)
 * subscribes. `level` is 0 to 1 and follows the amplitude envelope, so a mouth can open and close with the sound.
 * Nothing in this module draws anything.
 */
export type SpeakingState = { character: CharacterId; speaking: boolean; level: number; utteranceId: string };
type Listener = (state: SpeakingState) => void;

export function createSpeakingBus() {
  const listeners = new Map<CharacterId | "*", Set<Listener>>();
  return {
    subscribe(character: CharacterId | "*", fn: Listener): () => void {
      let set = listeners.get(character);
      if (!set) listeners.set(character, (set = new Set()));
      set.add(fn);
      return () => { set!.delete(fn); };
    },
    emit(state: SpeakingState) {
      for (const key of [state.character, "*"] as const) for (const fn of listeners.get(key) ?? []) fn(state);
    },
  };
}
export const speakingBus = createSpeakingBus();

/** Envelope level (0 to 1) at a playback time in milliseconds. */
export function levelAt(envelope: Uint8Array, ms: number, hz = 50): number {
  const i = Math.floor((ms / 1000) * hz);
  if (i < 0 || i >= envelope.length) return 0;
  return envelope[i]! / 255;
}

export function decodeEnvelope(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
