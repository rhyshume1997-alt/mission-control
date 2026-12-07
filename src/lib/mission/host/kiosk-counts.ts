import type { DatabaseSync } from "node:sqlite";

/**
 * Counts for the tablet kiosk, computed here so the tablet never has to fetch conversation or mission titles.
 * Numbers only: no titles, objectives, messages or plans leave this function.
 */
export type KioskCounts = {
  conversations: { total: number; activeLast24h: number };
  missions: { queued: number; executing: number; blocked: number; failedLast24h: number; completedLast24h: number };
};

const DAY_MS = 86_400_000;

export function kioskCounts(db: DatabaseSync, now: number): KioskCounts | null {
  try {
    const chats = db.prepare("select count(*) total, coalesce(sum(case when updated_at > ? then 1 else 0 end), 0) recent from ws_chats where archived = 0").get(now - DAY_MS) as { total: number; recent: number };
    const rows = db.prepare("select state, count(*) n, coalesce(sum(case when coalesce(finished_at, updated_at) > ? then 1 else 0 end), 0) recent from ws_missions group by state").all(now - DAY_MS) as { state: string; n: number; recent: number }[];
    const by = (state: string) => rows.find((r) => r.state === state);
    return {
      conversations: { total: Number(chats.total), activeLast24h: Number(chats.recent) },
      missions: {
        queued: Number(by("queued")?.n ?? 0),
        executing: Number(by("executing")?.n ?? 0),
        blocked: Number(by("blocked")?.n ?? 0),
        failedLast24h: Number(by("failed")?.recent ?? 0),
        completedLast24h: Number(by("completed")?.recent ?? 0),
      },
    };
  } catch {
    // The workspace tables may not exist on an older database: say nothing rather than guess.
    return null;
  }
}
