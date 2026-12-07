import type { OfficeSnapshot } from "../characters/office-state.ts";
import { STALE_AFTER_MS } from "./backoff.ts";

/**
 * The kiosk's view of its connection, as a reducer so the transition from "healthy" to "failed" can be tested.
 * `trusted` is true only after a successful poll and is dropped the moment anything goes wrong: a failed poll, a
 * 401 or 404, or the device going offline. A dropped reading is never shown as current again until a real poll succeeds.
 */
export type FeedState = {
  snapshot: OfficeSnapshot | null;
  lastOkAt: number | null;
  failures: number;
  nextTryAt: number | null;
  signedOut: boolean;
  /** A 401 or 404 was seen. Stays true through later timeouts and 503s; only a successful poll clears it. Service addresses stay hidden while true. */
  authLost: boolean;
  online: boolean;
  trusted: boolean;
};

export type FeedEvent =
  | { type: "ok"; snapshot: OfficeSnapshot; at: number }
  | { type: "failed"; failures: number; nextTryAt: number; online: boolean }
  | { type: "signed-out"; nextTryAt: number }
  | { type: "offline" }
  | { type: "online" }
  | { type: "fixture"; snapshot: OfficeSnapshot; at: number };

export const initialFeed = (): FeedState => ({ snapshot: null, lastOkAt: null, failures: 0, nextTryAt: null, signedOut: false, authLost: false, online: true, trusted: false });

export function reduceFeed(state: FeedState, event: FeedEvent): FeedState {
  switch (event.type) {
    case "ok":
    case "fixture":
      return { snapshot: event.snapshot, lastOkAt: event.at, failures: 0, nextTryAt: null, signedOut: false, authLost: false, online: true, trusted: true };
    case "failed":
      return { ...state, failures: event.failures, nextTryAt: event.nextTryAt, online: event.online, signedOut: false, trusted: false };
    case "signed-out":
      return { ...state, signedOut: true, authLost: true, online: true, nextTryAt: event.nextTryAt, trusted: false };
    case "offline":
      return { ...state, online: false, nextTryAt: null, trusted: false };
    case "online":
      // The network is back, which says nothing about Mission Control: stay untrusted until a poll succeeds.
      return { ...state, online: true, failures: 0, trusted: false };
  }
}

/** Whether the snapshot may be shown as current: trusted and recent. A resumed suspended tab fails the age test. */
export const feedIsCurrent = (state: FeedState, now: number): boolean =>
  state.trusted && state.snapshot !== null && state.lastOkAt !== null && now - state.lastOkAt <= STALE_AFTER_MS;
