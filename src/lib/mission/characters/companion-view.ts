import { characterIds, stateIds, type CharacterId, type CharacterState } from "./manifest.ts";
import { characterForRoute, type CharacterStatus, type OfficeSnapshot, type Place, type Presence } from "./office-state.ts";

/**
 * What a viewer device (the Windows desktop companion, later perhaps the tablet) may see of the office: who is present
 * and what kind of thing they are doing, as fixed words, plus how many approvals are waiting. It is built from
 * `officeState`, so the state logic stays in one place, but no free text from it is passed on: `officeState`'s reasons
 * can carry a task title ("Working: …"), a vendor channel or a monitoring source's own words. Every `reason` here is
 * chosen from the fixed phrases below, every other status field is checked against a closed list, and task ids and
 * one-shot keys are dropped. The one place free text is allowed is `work`, the click panel's real task: a title, a
 * project and the worker's own last log lines, cleaned and capped (see CompanionWork). No briefs, prompts,
 * repositories, memory, costs, workers or personal data.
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

/**
 * One real task a character is on: what the click panel shows. The words come from the host's own records (the task's
 * title and project, and the desktop worker's own log lines), so they are untrusted text: they are cleaned and capped
 * here, and the companion cleans and caps them again. Nothing is made up: no log line means `update` and `output` are null.
 */
export type CompanionWork = {
  character: CharacterId;
  state: "running" | "waiting_for_owner" | "queued";
  title: string;
  project: string | null;
  startedAt: number | null;
  /** The newest line the worker reported, with the time the host stored it. */
  update: { at: number; text: string } | null;
  /** The last few lines the worker reported, as plain text. */
  output: string | null;
  waitingForOwner: boolean;
};

/** Sys's genuine alert signal: counts and a closed severity word, never an incident's text. Null when the host has none. */
export type CompanionSys = { openIncidents: number; highestSeverity: string | null; confirmedThreat: boolean };

export type CompanionFeed = { at: number; approvalsPending: number; statuses: CompanionStatus[]; work: CompanionWork[]; sys: CompanionSys | null };

const severities = ["info", "low", "medium", "high", "critical"];
export function companionSys(signal: { openIncidents?: unknown; highestSeverity?: unknown; confirmedThreat?: unknown } | null | undefined): CompanionSys | null {
  if (!signal) return null;
  const highest = typeof signal.highestSeverity === "string" && severities.includes(signal.highestSeverity) ? signal.highestSeverity : null;
  return { openIncidents: count(signal.openIncidents), highestSeverity: highest, confirmedThreat: signal.confirmedThreat === true };
}

export const workLimits = { title: 100, project: 40, update: 200, output: 600, outputLines: 6, perCharacter: 2, total: 16 } as const;

/** Plain text only: control, direction-override and zero-width characters removed, spaces collapsed, then capped. */
export function plainText(value: unknown, max: number, keepLines = false): string {
  if (typeof value !== "string") return "";
  let text = value.replace(/\r\n?/g, "\n").replace(/[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, "");
  text = keepLines ? text.replace(/(?!\n)\p{Cc}/gu, "").replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n") : text.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ");
  text = text.trim();
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
}

export type WorkLookups = {
  /** The project a task was given, if it has one. */
  project: (taskId: string) => string | null;
  /** The worker's newest log lines for a task, oldest first, each with the time it was stored. */
  lines: (taskId: string) => { at: number; line: string }[];
};

const workStates: Record<string, CompanionWork["state"]> = { running: "running", awaiting_approval: "waiting_for_owner", queued: "queued", blocked: "queued" };

/** The real, unfinished tasks of each character, newest running first. Only tasks the office itself binds to a character. */
export function companionWork(snapshot: Pick<OfficeSnapshot, "tasks">, lookups: WorkLookups): CompanionWork[] {
  const rank = { running: 0, waiting_for_owner: 1, queued: 2 } as const;
  const per = new Map<string, number>();
  const out: CompanionWork[] = [];
  const open = snapshot.tasks.filter((t) => t.state in workStates).sort((a, b) => rank[workStates[a.state]!] - rank[workStates[b.state]!] || (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt));
  for (const t of open) {
    const who = characterForRoute(t.providerId, t.modelId);
    if (!who || !(characterIds as readonly string[]).includes(who)) continue;
    if ((per.get(who) ?? 0) >= workLimits.perCharacter || out.length >= workLimits.total) continue;
    per.set(who, (per.get(who) ?? 0) + 1);
    const state = workStates[t.state]!;
    // A task waiting for the owner may already have worked, so its latest output is shown too. Queued work has none.
    const lines = state === "running" || state === "waiting_for_owner" ? lookups.lines(t.id).map((l) => ({ at: l.at, line: plainText(l.line, workLimits.update) })).filter((l) => l.line) : [];
    const last = lines[lines.length - 1];
    const output = lines.slice(-workLimits.outputLines).map((l) => l.line).join("\n");
    out.push({
      character: who, state, title: plainText(t.title, workLimits.title) || "Untitled task", project: plainText(lookups.project(t.id) ?? "", workLimits.project) || null,
      startedAt: typeof t.startedAt === "number" ? t.startedAt : null,
      update: last ? { at: last.at, text: last.line } : null,
      output: output ? plainText(output, workLimits.output, true) : null,
      waitingForOwner: state === "waiting_for_owner",
    });
  }
  return out;
}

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
export function companionFeed(at: number, statuses: CharacterStatus[], approvals: { state: string }[], work: CompanionWork[] = [], sys: CompanionSys | null = null): CompanionFeed {
  return {
    at,
    approvalsPending: approvals.filter((a) => a.state === "pending").length,
    statuses: statuses.map(companionStatus).filter((s): s is CompanionStatus => s !== null),
    work,
    sys,
  };
}
