import type { OfficeSnapshot } from "../characters/office-state.ts";
import { STALE_AFTER_MS } from "./backoff.ts";

/**
 * The kiosk's view of its connection (generic over what the snapshot holds: the office state, or the Command Centre's tablet feed), as a reducer so the transition from "healthy" to "failed" can be tested.
 * `trusted` is true only after a successful poll and is dropped the moment anything goes wrong: a failed poll, a
 * 401 or 404, or the device going offline. A dropped reading is never shown as current again until a real poll succeeds.
 */
export type FeedState<S = OfficeSnapshot> = {
  snapshot: S | null;
  lastOkAt: number | null;
  failures: number;
  nextTryAt: number | null;
  signedOut: boolean;
  /** A 401 or 404 was seen. Stays true through later timeouts and 503s; only a successful poll clears it. Service addresses stay hidden while true. */
  authLost: boolean;
  online: boolean;
  trusted: boolean;
};

export type FeedEvent<S = OfficeSnapshot> =
  | { type: "ok"; snapshot: S; at: number }
  | { type: "failed"; failures: number; nextTryAt: number; online: boolean }
  | { type: "signed-out"; nextTryAt: number }
  | { type: "offline" }
  | { type: "online" }
  | { type: "fixture"; snapshot: S; at: number };

export const initialFeed = <S = OfficeSnapshot>(): FeedState<S> => ({ snapshot: null, lastOkAt: null, failures: 0, nextTryAt: null, signedOut: false, authLost: false, online: true, trusted: false });

export function reduceFeed<S = OfficeSnapshot>(state: FeedState<S>, event: FeedEvent<S>): FeedState<S> {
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
export const feedIsCurrent = <S>(state: FeedState<S>, now: number): boolean =>
  state.trusted && state.snapshot !== null && state.lastOkAt !== null && now - state.lastOkAt <= STALE_AFTER_MS;
