import { nextMotion, packDirections, type Motion, type MotionInput, type PackClip } from "./pack-v02.ts";

/**
 * The clips the isometric office can ever play, found by running `nextMotion` over every combination of facts the office
 * can give it, not from a list of names kept by hand. Everything else in a pack (`run_*`, `turn_*`, `blink`, `idle_front`,
 * the front-facing `sleep`) is for the Character Lab only, so the office's own atlas leaves it out (office-atlas.mjs).
 *
 * `OFFICE_ACTIONS` is the vocabulary office-iso.tsx passes as `action`, `walkAs` and `react`; office-clips.test.ts checks
 * that the component uses nothing else, so a new action there cannot be left out of the trimmed atlas unnoticed.
 *
 * Pure: no browser code.
 */
export const OFFICE_ACTIONS = ["inspect", "drink", "talk", "listen"] as const;
export const OFFICE_WALKS = ["patrol"] as const;
export const OFFICE_REACTIONS = ["celebrate", "frustrated"] as const;

/** Names of the clips (out of `clips`) the office can play, in the order `clips` lists them. */
export function officeClipNames(clips: Record<string, PackClip>): string[] {
  const used = new Set<string>();
  const seen = new Set<string>();
  let frontier: (Motion | null)[] = [null];
  const bool = [false, true];
  while (frontier.length) {
    const next: Motion[] = [];
    for (const prev of frontier) {
      for (const now of [0, 1_000_000]) for (const heading of ["se", "sw", "ne", "nw"] as const) for (const desk of packDirections) {
        for (const reducedMotion of bool) for (const moving of bool) for (const atDesk of bool) for (const working of bool) for (const dozing of bool) {
          const actions: (string | null)[] = [null, ...OFFICE_ACTIONS];
          const walks: (string | null)[] = [null, ...OFFICE_WALKS];
          const reacts: MotionInput["react"][] = [null, ...OFFICE_REACTIONS.map((action) => ({ action, key: "k" }))];
          // Reactions, actions and patrols only matter when standing or walking; keeping the grid small keeps this fast.
          for (const react of atDesk ? [null] : reacts) for (const action of atDesk || moving ? [null] : actions) for (const walkAs of moving ? walks : [null]) {
            const m = nextMotion(prev, { now, moving, atDesk, working, heading, desk, elsewhere: false, reducedMotion, dozing, react, action, walkAs }, clips);
            if (!m) continue;
            if (clips[m.clip]) used.add(m.clip);
            // A missing clip falls back to a static frame of a stand or seated clip (chooseClip).
            else for (const d of [m.clip.slice(-2), ...packDirections]) for (const k of ["stand", "seated"]) if (clips[`${k}_${d}`]) used.add(`${k}_${d}`);
            const key = `${m.kind}|${m.clip}|${m.played ?? ""}`;
            if (!seen.has(key)) { seen.add(key); next.push(m); }
          }
        }
      }
    }
    frontier = next;
  }
  return Object.keys(clips).filter((n) => used.has(n));
}
