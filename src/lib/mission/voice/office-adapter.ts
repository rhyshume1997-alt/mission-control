import { speakingBus, type SpeakingState } from "./speaking.ts";
import { characterIds, type CharacterId } from "../characters/manifest.ts";

/**
 * Office speaking adapter. This is the one file the office agent imports to make a character's mouth, glow or bounce follow its voice.
 * It turns the speaking bus (one event per animation frame while a line is audible) into a steady amplitude per character, 0 to 1.
 *
 *   import { officeSpeaking } from "@/lib/mission/voice/office-adapter";
 *   const off = officeSpeaking.subscribe((levels) => { mouth.scaleY = 0.1 + levels.ozo * 0.9; });   // on change, at most once per frame
 *   officeSpeaking.level("ozo");                                                                 // or read it inside your own render loop
 *   off();                                                                                       // on unmount
 *
 * Rules: it draws nothing, owns no timers or animation frames, and never reaches the network. A level that has not been refreshed for
 * `staleMs` (the page went to the background, or the player was torn down) falls back to 0, so a mouth never stays open. When the page
 * is not the audio owner nothing plays and so nothing is emitted: the office should show subtitles only in that case.
 */
export type OfficeLevels = Readonly<Record<CharacterId, number>>;
type Bus = Pick<typeof speakingBus, "subscribe">;
type Options = { bus?: Bus; now?: () => number; staleMs?: number; attack?: number; release?: number };

const CHARACTER_IDS: readonly CharacterId[] = characterIds;

export function createOfficeSpeaking(options: Options = {}) {
  const bus = options.bus ?? speakingBus;
  const now = options.now ?? (() => Date.now());
  const staleMs = options.staleMs ?? 400;
  const attack = options.attack ?? 0.6; // how fast the level rises towards a louder frame (0 to 1 per update)
  const release = options.release ?? 0.25; // and how fast it falls, so a mouth closes smoothly instead of flickering
  const target = new Map<CharacterId, { level: number; at: number; speaking: boolean }>();
  const smooth = new Map<CharacterId, number>();
  const listeners = new Set<(levels: OfficeLevels) => void>();

  const read = (c: CharacterId): number => {
    const t = target.get(c);
    if (!t || !t.speaking || now() - t.at > staleMs) return 0;
    return t.level;
  };
  const snapshot = (): OfficeLevels => Object.fromEntries(CHARACTER_IDS.map((c) => [c, smooth.get(c) ?? 0])) as OfficeLevels;

  const off = bus.subscribe("*", (s: SpeakingState) => {
    target.set(s.character, { level: Math.max(0, Math.min(1, s.level)), at: now(), speaking: s.speaking });
    const prev = smooth.get(s.character) ?? 0;
    const goal = read(s.character);
    const next = s.speaking ? prev + (goal - prev) * (goal > prev ? attack : release) : 0; // a finished line closes the mouth at once
    const rounded = Math.round(next * 1000) / 1000;
    if (rounded === prev) return;
    smooth.set(s.character, rounded);
    const levels = snapshot();
    for (const fn of listeners) fn(levels);
  });

  return {
    /** Current amplitude of one character, 0 to 1. Safe to call every frame. */
    level(character: CharacterId): number {
      const t = target.get(character);
      if (t && t.speaking && now() - t.at > staleMs) { smooth.set(character, 0); return 0; }
      return smooth.get(character) ?? 0;
    },
    /** Every character at once. */
    levels: snapshot,
    /** Called when any level changes. Returns the unsubscribe function. */
    subscribe(fn: (levels: OfficeLevels) => void): () => void {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    /** Detach from the bus (tests, or when the office view is destroyed for good). */
    dispose() { off(); listeners.clear(); },
  };
}

export const officeSpeaking = createOfficeSpeaking();
