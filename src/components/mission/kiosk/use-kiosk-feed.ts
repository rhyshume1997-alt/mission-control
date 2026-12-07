import { useEffect, useRef, useState } from "react";
import type { OfficeSnapshot } from "@/lib/mission/characters/office-state";
import { STALE_AFTER_MS, backoffDelay, isFresh } from "@/lib/mission/kiosk/backoff";

export type KioskFeed = {
  snapshot: OfficeSnapshot | null;
  lastOkAt: number | null;
  failures: number;
  nextTryAt: number | null;
  signedOut: boolean;
  online: boolean;
  /** The last reading is recent enough to show as current. */
  fresh: boolean;
};

const REQUEST_TIMEOUT_MS = 8_000;
/** Signed out, or the module is not available: ask again slowly. A different person must sign in on the tablet. */
const SIGNED_OUT_RETRY_MS = 30_000;

const initialFeed = (): KioskFeed => ({ snapshot: null, lastOkAt: null, failures: 0, nextTryAt: null, signedOut: false, online: true, fresh: false });

/**
 * The kiosk's one connection to Mission Control: the same authenticated office-state call the Office page uses, with
 * exponential backoff and visible state. It uses the normal signed-in session and adds no access of its own.
 * `fixture` (development only) replaces the network with labelled stand-in data.
 */
export function useKioskFeed(fixture?: OfficeSnapshot | null): KioskFeed {
  const [feed, setFeed] = useState<KioskFeed>(() => (fixture ? { ...initialFeed(), snapshot: fixture, lastOkAt: Date.now(), fresh: true } : initialFeed()));
  const lastOk = useRef<number | null>(null);

  useEffect(() => {
    if (fixture) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let running = false;

    const schedule = (delay: number) => {
      if (timer) clearTimeout(timer);
      if (!alive) return;
      const nextTryAt = Date.now() + delay;
      if (failures > 0) setFeed((f) => ({ ...f, nextTryAt }));
      timer = setTimeout(() => void poll(), delay);
    };

    async function poll() {
      if (!alive || running) return;
      if (document.hidden) return; // resumes on visibilitychange
      running = true;
      if (!navigator.onLine) {
        setFeed((f) => ({ ...f, online: false, nextTryAt: null }));
        running = false;
        return schedule(POLL_OFFLINE_MS); // the "online" event also triggers an immediate try
      }
      const controller = new AbortController();
      const abort = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const r = await fetch("/api/v1/office/state", { credentials: "same-origin", headers: { "x-mc-request": "1" }, signal: controller.signal });
        if (r.status === 401 || r.status === 404) {
          if (alive) setFeed((f) => ({ ...f, online: true, signedOut: true, nextTryAt: Date.now() + SIGNED_OUT_RETRY_MS }));
          running = false;
          clearTimeout(abort);
          return schedule(SIGNED_OUT_RETRY_MS);
        }
        if (!r.ok) throw new Error(`status ${r.status}`);
        const snapshot = (await r.json()) as OfficeSnapshot;
        failures = 0;
        lastOk.current = Date.now();
        if (alive) setFeed({ snapshot, lastOkAt: lastOk.current, failures: 0, nextTryAt: null, signedOut: false, online: true, fresh: true });
        clearTimeout(abort);
        running = false;
        return schedule(backoffDelay(0));
      } catch {
        failures += 1;
        const delay = backoffDelay(failures);
        if (alive) setFeed((f) => ({ ...f, online: navigator.onLine, signedOut: false, failures, nextTryAt: Date.now() + delay, fresh: isFresh(lastOk.current, Date.now()) }));
        clearTimeout(abort);
        running = false;
        return schedule(delay);
      }
    }

    const now = () => { if (timer) clearTimeout(timer); void poll(); };
    const onOnline = () => { failures = 0; setFeed((f) => ({ ...f, online: true, failures: 0 })); now(); };
    const onOffline = () => setFeed((f) => ({ ...f, online: false, nextTryAt: null }));
    const onVisible = () => { if (!document.hidden) now(); else if (timer) clearTimeout(timer); };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    void poll();
    // Freshness changes with time, not only with responses.
    const fresher = setInterval(() => setFeed((f) => { const fresh = isFresh(lastOk.current, Date.now()); return fresh === f.fresh ? f : { ...f, fresh }; }), Math.min(STALE_AFTER_MS / 6, 5_000));
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      clearInterval(fresher);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [fixture]);

  return feed;
}

const POLL_OFFLINE_MS = 5_000;
