/**
 * Playback is a cursor moving over events that were already read. It has no network, no database and no actions:
 * nothing in this file can start, approve, send or change anything.
 */
export type PlaybackState = { cursor: number; playing: boolean; speed: number; from: number; to: number };
export const SPEEDS = [60, 300, 900, 3600] as const; // recorded seconds per real second

export function initialPlayback(from: number, to: number): PlaybackState {
  return { cursor: from, playing: false, speed: SPEEDS[1], from, to };
}
export function tick(s: PlaybackState, realMs: number): PlaybackState {
  if (!s.playing) return s;
  const cursor = Math.min(s.to, s.cursor + realMs * s.speed);
  return { ...s, cursor, playing: cursor < s.to };
}
export const play = (s: PlaybackState): PlaybackState => ({ ...s, cursor: s.cursor >= s.to ? s.from : s.cursor, playing: true });
export const pause = (s: PlaybackState): PlaybackState => ({ ...s, playing: false });
export const scrub = (s: PlaybackState, at: number): PlaybackState => ({ ...s, cursor: Math.max(s.from, Math.min(s.to, at)), playing: false });
export const setSpeed = (s: PlaybackState, speed: number): PlaybackState => ({ ...s, speed });
