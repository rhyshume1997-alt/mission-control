/**
 * The tablet's display modes, and the slow pixel shift that keeps a screen on all day from burning in. Pure.
 *
 *   glance    the walk-in screen: electricity, renewals, approvals, problems, computers and AIs, big enough for the doorway
 *   command   live telemetry with sprite characters
 *   universe  a slot only: the Universe is built on another branch. It becomes a link once `UNIVERSE_SLOT.ready` is true
 *             and `path` is the route that branch provides.
 *   ambient   essentials only, minimal animation, shifted a few pixels every minute, dimmed at night
 */
export const DISPLAY_MODES = ["glance", "command", "universe", "ambient"] as const;
export type DisplayMode = (typeof DISPLAY_MODES)[number];
export const MODE_LABELS: Record<DisplayMode, string> = { glance: "Glance", command: "Command Centre", universe: "Universe", ambient: "Ambient" };
export const MODE_STORAGE_KEY = "mc-command-mode-v1";

/** The hook for the Universe branch: set `ready` and point `path` at its route. Until then the mode shows a placeholder. */
export const UNIVERSE_SLOT: { path: string; ready: boolean } = { path: "/universe", ready: false };

export const parseMode = (value: unknown): DisplayMode | null => (DISPLAY_MODES as readonly unknown[]).includes(value) ? (value as DisplayMode) : null;

/** One step every `periodMs`, around a ring of nine offsets within +/- `range` px: never a jump bigger than `range`. */
export function pixelShift(nowMs: number, periodMs = 60_000, range = 6): { x: number; y: number } {
  const ring = [[0, 0], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const;
  const [x, y] = ring[Math.floor(nowMs / periodMs) % ring.length]!;
  return { x: x * range, y: y * range };
}
