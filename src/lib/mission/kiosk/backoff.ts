/** Reconnection: exponential backoff and the status the screen shows. Pure. */

export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_MAX_MS = 60_000;
/** While connected, how often the server is asked. */
export const POLL_MS = 5_000;
/** Data older than this no longer drives the office or the figures. */
export const STALE_AFTER_MS = 30_000;

/** Delay before the next try after `failures` failures in a row: 2 s, 4 s, 8 s, 16 s, 32 s, then 60 s. */
export function backoffDelay(failures: number): number {
  if (failures <= 0) return POLL_MS;
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (failures - 1));
}

export type ConnectionPhase = "connecting" | "live" | "retrying" | "offline" | "signed-out";

export type ConnectionInput = {
  /** navigator.onLine; false means this device has no network at all. */
  online: boolean;
  /** The server answered 401 or 404: not signed in, or the module is not available to this session. */
  signedOut: boolean;
  failures: number;
  /** The last reading is trusted and recent (feedIsCurrent). Without it the status is never "live". */
  current: boolean;
  lastOkAt: number | null;
  nextTryAt: number | null;
  now: number;
};

export type ConnectionStatus = { phase: ConnectionPhase; text: string; tone: "ok" | "warn" | "bad"; retryInSeconds: number | null };

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function connectionStatus(input: ConnectionInput): ConnectionStatus {
  const retryInSeconds = input.nextTryAt === null ? null : Math.max(0, Math.ceil((input.nextTryAt - input.now) / 1000));
  const since = input.lastOkAt === null ? "No contact yet." : `Last contact ${clock(input.lastOkAt)}.`;
  if (input.signedOut) return { phase: "signed-out", tone: "bad", retryInSeconds, text: "Signed out, or this session cannot see the office. Sign in on this tablet as normal; the screen then recovers by itself." };
  if (!input.online) return { phase: "offline", tone: "bad", retryInSeconds: null, text: `This tablet has no network. ${since} Trying again as soon as it returns.` };
  if (input.failures > 0) {
    const attempt = `attempt ${input.failures + 1}`;
    const wait = retryInSeconds === null ? "" : retryInSeconds === 0 ? " Trying now." : ` Next try in ${retryInSeconds} s (${attempt}).`;
    return { phase: "retrying", tone: "warn", retryInSeconds, text: `Mission Control is not answering. ${since}${wait}` };
  }
  if (input.lastOkAt === null) return { phase: "connecting", tone: "warn", retryInSeconds, text: "Connecting to Mission Control." };
  if (!input.current) return { phase: "retrying", tone: "warn", retryInSeconds, text: `Reconnecting to Mission Control. ${since}` };
  return { phase: "live", tone: "ok", retryInSeconds: null, text: `Connected. Updated ${clock(input.lastOkAt)}.` };
}

/** Is the last good reading still recent enough to show as current? */
export const isFresh = (lastOkAt: number | null, now: number): boolean => lastOkAt !== null && now - lastOkAt <= STALE_AFTER_MS;
