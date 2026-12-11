import { characterIds, type CharacterId } from "../characters/manifest.ts";
import type { CharacterStatus } from "../characters/office-state.ts";

/**
 * What each character is really doing, for the tablet. Counts and a kind only: the office state's `reason` text can
 * carry a task title, so it never leaves this function.
 *
 *   working   at least one task of theirs is running (or Ozo is answering the owner right now)
 *   waiting   nothing running, but a task is waiting for approval or for an independent review
 *   idle      reported, but nothing in progress. The tablet draws nobody for this except Ozo.
 *   offline   the channel is disconnected or not connected. Never drawn as busy.
 *
 * Queued-only work is idle: it has not started, so nobody is shown doing it.
 */
export type Activity = "working" | "waiting" | "idle" | "offline";
/** The card a character stands beside: Ozo by the briefing, a worker by the workstation, anyone waiting by the services. */
export type Anchor = "briefing" | "workstation" | "services";
export type ActivityRow = { id: CharacterId; activity: Activity; anchor: Anchor; running: number; waiting: number; queued: number };

export function characterActivity(statuses: CharacterStatus[]): ActivityRow[] {
  const byId = new Map(statuses.map((s) => [s.id, s]));
  return characterIds.map((id): ActivityRow => {
    const s = byId.get(id);
    if (!s) return { id, activity: "offline", anchor: id === "ozo" ? "briefing" : "services", running: 0, waiting: 0, queued: 0 };
    const { running, waiting, queued } = s.counts;
    let activity: Activity;
    if (s.presence === "disconnected" || s.presence === "not_connected") activity = "offline";
    else if (running > 0 || (id === "ozo" && s.state === "think")) activity = "working";
    else if (waiting > 0 || (s.state === "wait" && s.taskId !== null)) activity = "waiting";
    else activity = "idle";
    const anchor: Anchor = id === "ozo" ? "briefing" : activity === "working" && s.place === "station" ? "workstation" : "services";
    return { id, activity, anchor, running, waiting, queued };
  });
}
