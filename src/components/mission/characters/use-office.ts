import { useEffect, useRef, useState } from "react";
import type { OfficeSnapshot } from "@/lib/mission/characters/office-state";

export type OfficeFeed =
  | { kind: "loading" }
  | { kind: "live"; snapshot: OfficeSnapshot; receivedAt: number }
  /** The last good snapshot is kept for reference but no longer drives anyone. */
  | { kind: "stale"; snapshot: OfficeSnapshot | null; receivedAt: number | null; why: string }
  | { kind: "unavailable"; why: string };

const STALE_MS = 30_000;

/** Polls the office state every 5 s while the page is visible, backing off to 30 s after failures. */
export function useOfficeFeed(): OfficeFeed {
  const [feed, setFeed] = useState<OfficeFeed>({ kind: "loading" });
  const last = useRef<{ snapshot: OfficeSnapshot; receivedAt: number } | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      if (!alive || document.hidden) return;
      timer = setTimeout(poll, failures ? Math.min(30_000, 5_000 * 2 ** failures) : 5_000);
    };
    async function poll() {
      try {
        const r = await fetch("/api/v1/office/state", { credentials: "same-origin", headers: { "x-mc-request": "1" } });
        if (r.status === 404 || r.status === 401) { failures = 0; if (alive) setFeed({ kind: "unavailable", why: "Sign in as the operator, with the AI Agents module on, to see the office." }); return schedule(); }
        if (!r.ok) throw new Error(`status ${r.status}`);
        const snapshot = (await r.json()) as OfficeSnapshot;
        failures = 0;
        last.current = { snapshot, receivedAt: Date.now() };
        if (alive) setFeed({ kind: "live", snapshot, receivedAt: last.current.receivedAt });
      } catch (error) {
        failures++;
        const prev = last.current;
        if (alive) setFeed({ kind: "stale", snapshot: prev && Date.now() - prev.receivedAt < STALE_MS ? prev.snapshot : null, receivedAt: prev?.receivedAt ?? null, why: `Lost contact with Mission Control (${(error as Error).message}).` });
      }
      schedule();
    }
    const onVisible = () => { if (!document.hidden) void poll(); else if (timer) clearTimeout(timer); };
    document.addEventListener("visibilitychange", onVisible);
    void poll();
    return () => { alive = false; if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  return feed;
}
