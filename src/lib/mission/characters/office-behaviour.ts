import type { CharacterManifest } from "./manifest.ts";
import type { CharacterStatus, OfficeSnapshot } from "./office-state.ts";
import type { Activity } from "./office-sim.ts";
import type { IdleKind } from "./office-idle.ts";

/**
 * What a character is visibly doing in the isometric office, derived only from real records.
 *
 * - **At its desk working**: only while its real status says a recorded task is running and it is at its station.
 *   It sits; it types only if a typing frame animation exists for it, otherwise it is drawn seated with its screens lit.
 * - **At the approvals station**: only while a real task of its waits for approval (the state machine puts it there).
 * - **Sys checks his screens**: whenever a new monitoring reading arrives (a reading's own timestamp changes), he goes
 *   to his security desk and looks at his screens for a few seconds. The first reading a page sees sets the baseline,
 *   so opening the office does not count as a new reading.
 * - **Sys inspects a security event**: when a genuine incident is on record (a monitor Kuma reports offline, or a
 *   Windows security finding that needs a look), he goes to his desk and inspects it, once per distinct incident.
 * - Idle life (strolls, visits, the sofa, a drink, a patrol round, dozing) is the simulation's own, SIMULATED, and is
 *   labelled "Idle" on every tag. Nothing here makes anyone work or move without a record.
 *
 * Pure: no browser code, so every rule is unit tested.
 */

/** How long Sys looks at his screens after a new reading, in simulation seconds. */
export const SCREEN_CHECK_SECONDS = 6;

/** The reading timestamps Sys's sources report: each source's newest report time, or null when it has none. */
export type ReadingStamps = { monitoring: number | null; windows: number | null };
export function readingStamps(s: Pick<OfficeSnapshot, "monitoring" | "windowsSecurity"> | null): ReadingStamps | null {
  if (!s) return null;
  return { monitoring: s.monitoring?.lastReportAt ?? null, windows: s.windowsSecurity?.lastReportAt ?? null };
}

export type ScreenCheck = {
  /** The stamps already seen. */
  seen: ReadingStamps | null;
  /** A new reading arrived and Sys has not yet looked at it. */
  due: boolean;
  /** Simulation time until which he is looking at his screens. */
  until: number;
  /** New readings noticed so far (for the record and the tests). */
  readings: number;
};
export const noScreenCheck: ScreenCheck = { seen: null, due: false, until: -Infinity, readings: 0 };

/**
 * Notes the latest stamps. A reading is new when a source's timestamp is present and differs from the one already
 * seen. The first stamps ever seen are only a baseline. A source going quiet (its stamp becoming null) is not a reading.
 * `eligible` is whether Sys can act on it now (see `sysCanCheck`); a reading that arrives while he cannot is counted
 * but not saved up for later, so he never looks at an old reading as if it were new.
 */
export function noteReadings(check: ScreenCheck, stamps: ReadingStamps | null, eligible = true): { check: ScreenCheck; started: boolean } {
  if (!stamps) return { check, started: false };
  if (!check.seen) return { check: { ...check, seen: stamps }, started: false };
  const fresh = (k: keyof ReadingStamps) => stamps[k] !== null && stamps[k] !== check.seen![k];
  const started = fresh("monitoring") || fresh("windows");
  const seen = { monitoring: stamps.monitoring ?? check.seen.monitoring, windows: stamps.windows ?? check.seen.windows };
  return { check: { ...check, seen, due: eligible && (check.due || started), readings: check.readings + (started ? 1 : 0) }, started: started && eligible };
}

/** Once Sys is standing at his desk, a due reading starts his look at the screens. */
export function advanceCheck(check: ScreenCheck, atDesk: boolean, now: number, seconds = SCREEN_CHECK_SECONDS): ScreenCheck {
  return check.due && atDesk ? { ...check, due: false, until: now + seconds } : check;
}
export const isChecking = (check: ScreenCheck, atDesk: boolean, now: number) => atDesk && now < check.until;

/** Sys only goes to his desk for a reading when his real status has him available there (not asleep, not elsewhere). */
export const sysCanCheck = (status: CharacterStatus | undefined) => !!status && status.id === "sys" && status.presence === "available" && status.place === "station";

/** What a character's own desk screens show: its real presence, never invented work. */
export type DeskScreen = { mode: "working" | "checking" | "away" | "available" | "disconnected" | "off"; text: string };
export function deskScreen(status: CharacterStatus | undefined, checking = false): DeskScreen {
  if (!status) return { mode: "off", text: "Not connected" };
  if (status.presence === "live" && status.place === "station" && status.taskId) return { mode: "working", text: "Working on a recorded task" };
  if (status.presence === "live" && status.place === "approvals") return { mode: "away", text: "Waiting for your approval" };
  if (status.presence === "live" && status.place === "collab") return { mode: "away", text: status.state === "review" ? "Reviewing at the table" : "Waiting for a review" };
  if (status.presence === "live") return { mode: "working", text: status.reason };
  if (status.presence === "available") return checking ? { mode: "checking", text: "New reading" } : { mode: "available", text: "Available" };
  if (status.presence === "disconnected") return { mode: "disconnected", text: "Disconnected" };
  return { mode: "off", text: "Not connected" };
}

export type IsoPose =
  | "walking" | "seated-typing" | "seated" | "approvals" | "checking-screens" | "inspecting" | "talking" | "resting" | "sleeping" | "absent"
  | "idle" | "strolling" | "patrolling" | "idle-visit" | "idle-sofa" | "idle-drink" | "idle-doze" | "celebrating" | "frustrated";
/** The short label shown on a character's name tag for each pose. Every simulated idle pose says "Idle". */
export const poseLabel: Record<IsoPose, string> = {
  "walking": "Walking", "seated-typing": "Working", "seated": "Working", "approvals": "Awaiting approval", "checking-screens": "Checking a reading",
  "inspecting": "Inspecting a security event", "talking": "At the table", "resting": "Resting", "sleeping": "Asleep", "absent": "Not connected",
  "idle": "Idle", "strolling": "Idle", "patrolling": "Idle (walking a round)", "idle-visit": "Idle (visiting)", "idle-sofa": "Idle (on the sofa)",
  "idle-drink": "Idle (getting a drink)", "idle-doze": "Idle (dozing)", "celebrating": "Finished a task", "frustrated": "A task failed",
};
/** Poses that are simulated idle life, never work. */
export const idlePoses: ReadonlySet<IsoPose> = new Set<IsoPose>(["idle", "strolling", "patrolling", "idle-visit", "idle-sofa", "idle-drink", "idle-doze"]);

/** Whether a dedicated typing frame animation exists for a character. Today none does. */
export const hasTypingFrames = (m: CharacterManifest, id: CharacterStatus["id"]) => !!m.characters[id]?.states?.type;

/**
 * The pose for one character, from the simulation's activity (which only follows real statuses) and its real status.
 * Walking on a stroll (or back from one) is labelled idle; walking because a record moved it is plain walking.
 */
export function isoPose(
  agent: { activity: Activity; wandering: boolean; idle?: { kind: IdleKind | "doze" } | null; react?: { state: "celebrate" | "frustrated" } | null },
  status: CharacterStatus | undefined,
  o: { typingFrames: boolean; checking: boolean; inspecting?: boolean },
): IsoPose {
  const idle = agent.idle?.kind ?? null;
  switch (agent.activity) {
    // An available character at its station walks only on an idle trip or on the way back from one.
    case "walking":
      if (idle === "patrol") return "patrolling";
      return agent.wandering || (status?.presence === "available" && status.place === "station") ? "strolling" : "walking";
    case "lingering":
      return idle === "visit" ? "idle-visit" : idle === "sofa" ? "idle-sofa" : idle === "drink" ? "idle-drink" : idle === "doze" ? "idle-doze" : idle === "patrol" ? "patrolling" : "strolling";
    case "working": return status && status.presence === "live" && status.place === "station" && status.taskId ? (o.typingFrames ? "seated-typing" : "seated") : "idle";
    case "waiting": return status?.place === "approvals" ? "approvals" : "idle";
    case "talking": return "talking";
    case "sitting": return "resting";
    case "sleeping": return "sleeping";
    case "absent": return "absent";
    case "idle":
      if (status?.id === "sys" && o.inspecting) return "inspecting";
      if (o.checking && status?.id === "sys") return "checking-screens";
      if (agent.react) return agent.react.state === "celebrate" ? "celebrating" : "frustrated";
      return agent.wandering ? "strolling" : "idle";
  }
}

/**
 * A genuine Sys incident on record, as a key that changes when the incident does: monitors Kuma reports offline in a
 * current reading, or Windows security findings that need a look in a current reading. Null when there is none (or no
 * current reading, so nothing is known). Stale or unavailable sources never count as an incident.
 */
export function sysIncident(s: Pick<OfficeSnapshot, "monitoring" | "windowsSecurity"> | null): { key: string; text: string } | null {
  if (!s) return null;
  const parts: string[] = [], keys: string[] = [];
  const m = s.monitoring;
  if (m && m.status === "current") {
    const down = m.monitors.filter((x) => x.state === "offline").map((x) => x.name).sort();
    if (down.length) { keys.push(`kuma:${down.join(",")}`); parts.push(`${down.length} monitor${down.length === 1 ? "" : "s"} offline`); }
  }
  const w = s.windowsSecurity;
  if (w && w.status === "current" && w.attention.length) { keys.push(`windows:${[...w.attention].sort().join("|")}`); parts.push(w.attention[0]!); }
  return keys.length ? { key: keys.join(";"), text: parts.join("; ") } : null;
}
/** How long Sys inspects a new incident at his desk, in simulation seconds. */
export const INSPECT_SECONDS = 10;
export type IncidentCheck = { seen: string | null; due: boolean; until: number };
export const noIncidentCheck: IncidentCheck = { seen: null, due: false, until: -Infinity };
/** Notes the current incident key; a new one (not seen before) is due for inspection if Sys can act on it now. */
export function noteIncident(c: IncidentCheck, key: string | null, eligible: boolean): { check: IncidentCheck; started: boolean } {
  if (!key) return { check: { ...c, seen: null, due: false }, started: false };
  if (key === c.seen) return { check: c, started: false };
  return { check: { ...c, seen: key, due: eligible }, started: eligible };
}
export function advanceIncident(c: IncidentCheck, atDesk: boolean, now: number): IncidentCheck {
  return c.due && atDesk ? { ...c, due: false, until: now + INSPECT_SECONDS } : c;
}
export const isInspecting = (c: IncidentCheck, atDesk: boolean, now: number) => atDesk && now < c.until;

/** Poses drawn seated on the sofa when a character has settled on one of its seats (resting, asleep, not connected). */
export const sofaPoses: ReadonlySet<IsoPose> = new Set<IsoPose>(["resting", "sleeping", "absent", "idle-sofa"]);

/**
 * What a settled character faces: its own desk while seated or looking at its screens, the approvals station while
 * waiting there, the table while at it. Null leaves the facing as it was (for example the way it last walked).
 */
export function facingPiece(pose: IsoPose, id: CharacterStatus["id"]): CharacterStatus["id"] | "approvals" | "collab" | null {
  if (pose === "seated" || pose === "seated-typing" || pose === "checking-screens" || pose === "inspecting" || pose === "idle-doze") return id;
  if (pose === "approvals") return "approvals";
  if (pose === "talking") return "collab";
  return null;
}

/**
 * Sitting down and standing up, for a character with sit-down frames. `changedAt` is when the character last became
 * seated or stopped being seated (in clock milliseconds; -Infinity for "as the page opened", so nobody is shown sitting
 * down just because the office was opened). Sitting down plays the frames forwards once; standing up plays them in
 * reverse, but only while the character stays put: if it sets off walking, the walk shows at once. `sitMs` is the
 * sit-down strip's total length, or null when there are no such frames (then there is no transition at all).
 */
export type SeatPhase = { phase: "sitting-down" | "standing-up"; elapsed: number } | { phase: "seated" | "standing" };
export function seatPhase(seated: boolean, changedAt: number, now: number, sitMs: number | null, moving: boolean): SeatPhase {
  const elapsed = now - changedAt;
  const inTransition = sitMs !== null && elapsed >= 0 && elapsed < sitMs;
  if (seated) return inTransition ? { phase: "sitting-down", elapsed } : { phase: "seated" };
  return inTransition && !moving ? { phase: "standing-up", elapsed } : { phase: "standing" };
}
