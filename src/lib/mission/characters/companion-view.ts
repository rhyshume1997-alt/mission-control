import { characterIds, stateIds, type CharacterId, type CharacterState } from "./manifest.ts";
import type { CharacterStatus, Place, Presence } from "./office-state.ts";

/**
 * What a viewer device (the Windows desktop companion, later perhaps the tablet) may see of the office: who is present
 * and what kind of thing they are doing, as fixed words, plus how many approvals are waiting. It is built from
 * `officeState`, so the state logic stays in one place, but no free text from it is passed on: `officeState`'s reasons
 * can carry a task title ("Working: …"), a vendor channel or a monitoring source's own words. Every reason here is
 * chosen from the fixed phrases below, every other field is checked against a closed list, and task ids and one-shot
 * keys are dropped. No titles, briefs, prompts, repositories, memory, costs, workers or personal data.
 */
export type CompanionStatus = {
  id: CharacterId;
  presence: Presence;
  state: CharacterState;
  reason: string;
  place: Place;
  taskId: null;
  partner: CharacterId | null;
  oneShot: { state: "celebrate" | "frustrated"; reason: string } | null;
  counts: { running: number; waiting: number; queued: number };
};

export type CompanionFeed = { at: number; approvalsPending: number; statuses: CompanionStatus[] };

const presences: readonly Presence[] = ["live", "available", "disconnected", "not_connected"];
const places: readonly Place[] = ["station", "collab", "approvals", "rest"];

const count = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.min(9999, Math.floor(n)) : 0);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A fixed phrase for a status. Never copied from `officeState`'s own reason. */
export function companionReason(s: Pick<CharacterStatus, "presence" | "state" | "place"> & { counts: { queued: number } }): string {
  if (s.presence === "not_connected") return "Not connected.";
  if (s.presence === "disconnected") return "Offline or paused.";
  if (s.presence === "available") {
    if (s.state === "wait" && s.counts.queued > 0) return `${plural(s.counts.queued, "task")} queued.`;
    return "Ready.";
  }
  switch (s.state) {
    case "think": return "Answering a question.";
    case "review": return "Reviewing work.";
    case "wait": return s.place === "approvals" ? "Waiting for your approval." : s.place === "collab" ? "Waiting for an independent review." : "Waiting.";
    case "research": return "Working on a research task.";
    case "build": return "Working on a coding task.";
    default: return "Working on a task.";
  }
}

export function companionStatus(s: CharacterStatus): CompanionStatus | null {
  if (!(characterIds as readonly string[]).includes(s.id)) return null;
  const presence: Presence = presences.includes(s.presence) ? s.presence : "not_connected";
  const state: CharacterState = (stateIds as readonly string[]).includes(s.state) ? s.state : "idle";
  const place: Place = places.includes(s.place) ? s.place : "rest";
  const partner = s.partner !== null && (characterIds as readonly string[]).includes(s.partner) ? s.partner : null;
  const counts = { running: count(s.counts?.running), waiting: count(s.counts?.waiting), queued: count(s.counts?.queued) };
  const oneShot = s.oneShot?.state === "celebrate" ? { state: "celebrate" as const, reason: "Finished a task." }
    : s.oneShot?.state === "frustrated" ? { state: "frustrated" as const, reason: "A task did not finish." }
    : null;
  return { id: s.id, presence, state, reason: companionReason({ presence, state, place, counts }), place, taskId: null, partner, oneShot, counts };
}

/** The companion's whole reply. `approvals` is the snapshot's list; only those in state `pending` are counted, as the office does. */
export function companionFeed(at: number, statuses: CharacterStatus[], approvals: { state: string }[]): CompanionFeed {
  return {
    at,
    approvalsPending: approvals.filter((a) => a.state === "pending").length,
    statuses: statuses.map(companionStatus).filter((s): s is CompanionStatus => s !== null),
  };
}
