import { useEffect, useReducer } from "react";
import type { OfficeSnapshot } from "@/lib/mission/characters/office-state";
import { backoffDelay } from "@/lib/mission/kiosk/backoff";
import { initialFeed, reduceFeed, type FeedState } from "@/lib/mission/kiosk/feed";

const REQUEST_TIMEOUT_MS = 8_000;
/** Signed out, or the module is not available: ask again slowly. Someone must sign in on the tablet. */
const SIGNED_OUT_RETRY_MS = 30_000;
const OFFLINE_RECHECK_MS = 5_000;

/**
 * The kiosk's one connection to Mission Control: the same authenticated office-state call the Office page uses, with
 * exponential backoff. State changes go through `reduceFeed`, so any failure, a 401 or 404, or going offline drops
 * trust in the last snapshot at once. It uses the normal signed-in session and adds no access of its own.
 * `fixture` (development builds only, see kiosk-flag.ts) replaces the network with labelled stand-in data.
 */
export function useKioskFeed(fixture: OfficeSnapshot | null): FeedState {
  return usePolledFeed<OfficeSnapshot>("/api/v1/office/state", fixture, (f) => ({ ...f, at: Date.now() }));
}

/** The same connection logic for any read-only JSON feed: the Command Centre polls its restricted tablet feed with it. */
export function usePolledFeed<S>(url: string, fixture: S | null, refreshFixture: (fixture: S) => S = (f) => f, pollMs?: number): FeedState<S> {
  const [feed, dispatch] = useReducer(reduceFeed<S>, fixture, (f) => (f ? reduceFeed<S>(initialFeed<S>(), { type: "fixture", snapshot: f, at: Date.now() }) : initialFeed<S>()));

  useEffect(() => {
    if (fixture) {
      // Keep the stand-in reading fresh so it does not age out while a screenshot is prepared.
      const id = setInterval(() => dispatch({ type: "fixture", snapshot: refreshFixture(fixture), at: Date.now() }), 5_000);
      return () => clearInterval(id);
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let abortTimer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let running = false;

    const schedule = (delay: number) => {
      if (timer) clearTimeout(timer);
      if (!alive) return;
      timer = setTimeout(() => void poll(), delay);
    };
    const finish = () => { if (abortTimer) clearTimeout(abortTimer); abortTimer = null; controller = null; running = false; };

    async function poll() {
      if (!alive || running || document.hidden) return; // hidden: resumes on visibilitychange
      running = true;
      if (!navigator.onLine) {
        dispatch({ type: "offline" });
        finish();
        return schedule(OFFLINE_RECHECK_MS); // the "online" event also triggers an immediate try
      }
      controller = new AbortController();
      const mine = controller;
      abortTimer = setTimeout(() => mine.abort(), REQUEST_TIMEOUT_MS);
      try {
        const r = await fetch(url, { credentials: "same-origin", headers: { "x-mc-request": "1" }, signal: mine.signal });
        if (!alive) return;
        if (r.status === 401 || r.status === 403 || r.status === 404) {
          dispatch({ type: "signed-out", nextTryAt: Date.now() + SIGNED_OUT_RETRY_MS });
          finish();
          return schedule(SIGNED_OUT_RETRY_MS);
        }
        if (!r.ok) throw new Error(`status ${r.status}`);
        const snapshot = (await r.json()) as S;
        if (!alive) return;
        failures = 0;
        dispatch({ type: "ok", snapshot, at: Date.now() });
        finish();
        return schedule(pollMs ?? backoffDelay(0));
      } catch {
        if (!alive) return; // unmounted: the abort is ours, not a failure
        failures += 1;
        const delay = backoffDelay(failures);
        dispatch({ type: "failed", failures, nextTryAt: Date.now() + delay, online: navigator.onLine });
        finish();
        return schedule(delay);
      }
    }

    const now = () => { if (timer) clearTimeout(timer); void poll(); };
    const onOnline = () => { failures = 0; dispatch({ type: "online" }); now(); };
    const onOffline = () => dispatch({ type: "offline" });
    const onVisible = () => { if (!document.hidden) now(); else if (timer) clearTimeout(timer); };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    void poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      controller?.abort();
      if (abortTimer) clearTimeout(abortTimer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [fixture, url, pollMs]);

  return feed;
}
