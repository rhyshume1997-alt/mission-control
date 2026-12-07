/** Night dimming: a schedule in local time, plus a short touch-to-wake. Pure. */

export type DimConfig = { dimEnabled: boolean; dimStart: string; dimEnd: string };

const minutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
};

/**
 * Whether `now` (local time) is inside the dim hours. The window may cross midnight (22:00 to 07:00). Start equal to
 * end means no window, not "always": a mistake in the settings should not leave the screen dark all day.
 */
export function inDimHours(now: Date, config: DimConfig): boolean {
  if (!config.dimEnabled) return false;
  const start = minutes(config.dimStart);
  const end = minutes(config.dimEnd);
  if (start === end) return false;
  const at = now.getHours() * 60 + now.getMinutes();
  return start < end ? at >= start && at < end : at >= start || at < end;
}

export type DimState = { dimmed: boolean; scheduled: boolean; wakingUntil: number };

/** A touch while dimmed shows the screen for `wakeSeconds`; the schedule is untouched and takes over again afterwards. */
export function dimState(now: Date, config: DimConfig, wakingUntil: number): DimState {
  const scheduled = inDimHours(now, config);
  const waking = scheduled && now.getTime() < wakingUntil;
  return { scheduled, dimmed: scheduled && !waking, wakingUntil };
}

export const wakeUntil = (nowMs: number, wakeSeconds: number): number => nowMs + wakeSeconds * 1000;
