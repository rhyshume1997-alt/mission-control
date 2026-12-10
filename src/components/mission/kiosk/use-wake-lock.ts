import { useCallback, useEffect, useRef, useState } from "react";
import { wakeLockSupport, type WakeStatus } from "@/lib/mission/kiosk/wake-lock";

type Sentinel = { release: () => Promise<void>; addEventListener: (type: "release", fn: () => void) => void };

/**
 * Holds a screen wake lock while `enabled`, asks again when the page returns to the front, and reports why it cannot.
 * One request at a time; every lock obtained is released on cleanup; one lock's release never clears another's.
 */
export function useWakeLock(enabled: boolean): { status: WakeStatus; retry: () => void } {
  const [status, setStatus] = useState<WakeStatus>("off");
  const [attempt, setAttempt] = useState(0);
  // Shared across effect runs: Retry twice, or toggling off and on, never leaves two requests in flight.
  const pendingRef = useRef<Promise<void> | null>(null);
  const latestAcquire = useRef<(() => void) | null>(null);
  const heldRef = useRef<Set<Sentinel>>(new Set());
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!enabled) { setStatus("off"); return; }
    const support = wakeLockSupport({ hasApi: "wakeLock" in navigator, secureContext: window.isSecureContext });
    if (!support.usable) { setStatus(support.reason === "unsupported" ? "unsupported" : "insecure"); return; }
    const held = heldRef.current;
    let cancelled = false;
    const acquire = () => {
      if (cancelled || document.hidden || held.size > 0 || pendingRef.current) return;
      pendingRef.current = (async () => {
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
          pendingRef.current = null;
          // This request belonged to an effect that has since been replaced: let the current effect ask now.
          if (cancelled) latestAcquire.current?.();
        }
      })();
    };
    const onVisible = () => { if (!document.hidden) acquire(); };
    document.addEventListener("visibilitychange", onVisible);
    latestAcquire.current = acquire;
    acquire();
    return () => {
      cancelled = true;
      if (latestAcquire.current === acquire) latestAcquire.current = null;
      document.removeEventListener("visibilitychange", onVisible);
      for (const lock of held) void lock.release();
      held.clear();
    };
  }, [enabled, attempt]);

  return { status, retry };
}
