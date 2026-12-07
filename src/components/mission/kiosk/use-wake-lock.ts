import { useCallback, useEffect, useState } from "react";
import { wakeLockSupport, type WakeStatus } from "@/lib/mission/kiosk/wake-lock";

type Sentinel = { release: () => Promise<void>; addEventListener: (type: "release", fn: () => void) => void };

/**
 * Holds a screen wake lock while `enabled`, asks again when the page returns to the front, and reports why it cannot.
 * One request at a time; every lock obtained is released on cleanup; one lock's release never clears another's.
 */
export function useWakeLock(enabled: boolean): { status: WakeStatus; retry: () => void } {
  const [status, setStatus] = useState<WakeStatus>("off");
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!enabled) { setStatus("off"); return; }
    const support = wakeLockSupport({ hasApi: "wakeLock" in navigator, secureContext: window.isSecureContext });
    if (!support.usable) { setStatus(support.reason === "unsupported" ? "unsupported" : "insecure"); return; }
    const held = new Set<Sentinel>();
    let pending: Promise<void> | null = null;
    let cancelled = false;
    const acquire = () => {
      if (cancelled || document.hidden || held.size > 0 || pending) return;
      pending = (async () => {
        try {
          const lock = await (navigator as Navigator & { wakeLock: { request: (t: "screen") => Promise<Sentinel> } }).wakeLock.request("screen");
          if (cancelled) { void lock.release(); return; }
          held.add(lock);
          lock.addEventListener("release", () => {
            held.delete(lock);
            if (!cancelled && held.size === 0 && !document.hidden) setStatus("off");
          });
          setStatus("held");
        } catch {
          if (!cancelled) setStatus("refused");
        } finally {
          pending = null;
        }
      })();
    };
    const onVisible = () => { if (!document.hidden) acquire(); };
    document.addEventListener("visibilitychange", onVisible);
    acquire();
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      for (const lock of held) void lock.release();
      held.clear();
    };
  }, [enabled, attempt]);

  return { status, retry };
}
