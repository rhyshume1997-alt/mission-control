import type { EdgeKind } from "./model.ts";

/** How each kind of link is drawn, shared by the 3D scene, the 2D map and the legend. No browser code. */
export type EdgeLook = { colour: number; dash: "solid" | "dashed" | "interrupted" | "dotted"; opacity: number; word: string; legend: string };
export const EDGE_LOOK: Record<EdgeKind, EdgeLook> = {
  operational: { colour: 0x6fe3b0, dash: "solid", opacity: 0.95, word: "Real, working", legend: "Operational: solid green" },
  connected: { colour: 0x4fa8ff, dash: "solid", opacity: 0.9, word: "Real, connected", legend: "Connected, not shown working: solid blue" },
  degraded: { colour: 0xff7a45, dash: "interrupted", opacity: 0.95, word: "Interrupted", legend: "Degraded: interrupted amber-red" },
  unverified: { colour: 0xe0a93a, dash: "dashed", opacity: 0.8, word: "Not verified", legend: "Unverified: dashed" },
  planned: { colour: 0x7d8aa0, dash: "dotted", opacity: 0.45, word: "Planned", legend: "Planned or not set up: faint dotted" },
  task: { colour: 0xffd479, dash: "solid", opacity: 0.95, word: "Real task", legend: "Recorded task: solid gold" },
  handoff: { colour: 0xff9bd6, dash: "solid", opacity: 0.95, word: "Real handoff", legend: "Recorded handoff: solid pink" },
  demo: { colour: 0xb48cff, dash: "dashed", opacity: 0.8, word: "Demonstration", legend: "Demonstration activity: dashed violet" },
};
