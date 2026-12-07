import { useCallback, useEffect, useState } from "react";
import { wakeLockSupport, type WakeStatus } from "@/lib/mission/kiosk/wake-lock";

type Sentinel = { release: () => Promise<void>; addEventListener: (type: "release", fn: () => void) => void };

/** Holds a screen wake lock while `enabled`, asks again when the page returns to the front, and reports why it cannot. */
export function useWakeLock(enabled: boolean): { status: WakeStatus; retry: () => void } {
  const [status, setStatus] = useState<WakeStatus>("off");
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!enabled) { setStatus("off"); return; }
    const support = wakeLockSupport({ hasApi: "wakeLock" in navigator, secureContext: window.isSecureContext });
    if (!support.usable) { setStatus(support.reason === "unsupported" ? "unsupported" : "insecure"); return; }
    let sentinel: Sentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      if (cancelled || document.hidden || sentinel) return;
      try {
        const lock = (await (navigator as Navigator & { wakeLock: { request: (t: "screen") => Promise<Sentinel> } }).wakeLock.request("screen"));
        if (cancelled) { void lock.release(); return; }
        sentinel = lock;
        lock.addEventListener("release", () => { sentinel = null; if (!cancelled && !document.hidden) setStatus("off"); });
        setStatus("held");
      } catch {
        if (!cancelled) setStatus("refused");
      }
    };
    const onVisible = () => { if (!document.hidden) void acquire(); };
    document.addEventListener("visibilitychange", onVisible);
    void acquire();
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void sentinel?.release();
    };
  }, [enabled, attempt]);

  return { status, retry };
}
