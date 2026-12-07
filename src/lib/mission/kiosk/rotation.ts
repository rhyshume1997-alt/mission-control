import type { PanelId } from "./settings.ts";

export type RotationState = {
  panel: PanelId;
  /** When the current panel was shown. */
  shownAt: number;
  /** Rotation stays paused until this time (a touch sets it). 0 means not paused. */
  pausedUntil: number;
};

export type RotationConfig = { rotate: boolean; rotateSeconds: number; panels: PanelId[]; pauseAfterTouchSeconds: number };

export const startRotation = (panels: PanelId[], now: number): RotationState => ({ panel: panels[0] ?? "office", shownAt: now, pausedUntil: 0 });

/** The panel after `current` in `panels`, wrapping round. A panel no longer enabled moves to the first enabled one. */
export function nextPanel(panels: PanelId[], current: PanelId): PanelId {
  if (!panels.length) return current;
  const at = panels.indexOf(current);
  return at < 0 ? panels[0]! : panels[(at + 1) % panels.length]!;
}

/** A touch pauses rotation for the configured time. It does not change the panel. */
export function touched(state: RotationState, now: number, config: RotationConfig): RotationState {
  return { ...state, pausedUntil: now + config.pauseAfterTouchSeconds * 1000 };
}

/** The owner picked a panel: show it and pause, so it is not taken away a moment later. */
export function choose(state: RotationState, panel: PanelId, now: number, config: RotationConfig): RotationState {
  return { panel, shownAt: now, pausedUntil: now + config.pauseAfterTouchSeconds * 1000 };
}

/** Advance when rotation is on, not paused, there is more than one panel, and the panel has been up long enough. */
export function tick(state: RotationState, now: number, config: RotationConfig): RotationState {
  if (!config.panels.includes(state.panel) && config.panels.length) return { panel: config.panels[0]!, shownAt: now, pausedUntil: state.pausedUntil };
  if (!config.rotate || config.panels.length < 2) return state;
  if (now < state.pausedUntil) return state;
  if (now - state.shownAt < config.rotateSeconds * 1000) return state;
  return { panel: nextPanel(config.panels, state.panel), shownAt: now, pausedUntil: 0 };
}
