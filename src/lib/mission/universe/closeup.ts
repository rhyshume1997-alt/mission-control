/**
 * Planet close-up: the landmark facilities, the resident character and a panel of the world's real records. The landmarks
 * are scenery (the same concepts as art/universe/blender/landmarks.py); the panel is the only place facts appear, and every
 * row in it comes from the graph or the office state. A non-operator session gets no records.
 */
import { WORLD_STYLES, type LandmarkShape } from "./art.ts";
import type { CharacterId } from "../characters/manifest.ts";
import type { DetailList, UniverseFacts, UniverseGraph } from "./model.ts";
import { routeCharacter } from "./model.ts";

/** Named facilities per world style, mirroring the Blender landmark recipes. Decorative: they never stand for a record. */
export const FACILITIES: Record<string, { name: string; shape: LandmarkShape }[]> = {
  claude: [{ name: "Workshop dome", shape: "workshop" }, { name: "Crane", shape: "tower" }, { name: "Arched hall", shape: "dome" }],
  chatgpt: [{ name: "Library tower", shape: "prism" }, { name: "Hex lattice", shape: "block" }],
  codex: [{ name: "Forge", shape: "block" }, { name: "Gantry", shape: "pylon" }],
  gemini: [{ name: "Twin spires", shape: "spire" }, { name: "Prism garden", shape: "crystal" }],
  grok: [{ name: "Mast", shape: "tower" }, { name: "Dish array", shape: "dish" }],
  qwen: [{ name: "Compute grid", shape: "block" }, { name: "Pylon", shape: "pylon" }],
  meta: [{ name: "Lens ring", shape: "dome" }, { name: "Spire", shape: "spire" }],
  sys: [{ name: "Radar dishes", shape: "dish" }, { name: "Watch tower", shape: "block" }],
  ozo: [{ name: "Beacon", shape: "pylon" }, { name: "Habitat ring", shape: "dome" }],
};
export type Facility = { name: string; shape: LandmarkShape };
export function facilitiesFor(style: string): Facility[] {
  const named = FACILITIES[style];
  if (named) return named;
  const s = WORLD_STYLES[style];
  return (s?.landmarks ?? []).map((shape) => ({ name: `${shape[0]!.toUpperCase()}${shape.slice(1)}`, shape }));
}

export type Closeup = { node: string; label: string; facilities: Facility[]; resident: CharacterId | null; sections: DetailList[]; available: boolean; note: string };

export function buildCloseup(graph: UniverseGraph, facts: Pick<UniverseFacts, "office" | "viewer">, nodeId: string): Closeup | null {
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  const operator = facts.viewer.role === "operator";
  const sections: DetailList[] = [];
  // Defence in depth: whatever graph is handed over, only the operator gets records. Anyone else gets Ozo's own empty close-up.
  if (!operator) {
    if (node.id !== "agent:ozo") return null;
    return { node: node.id, label: node.label, facilities: facilitiesFor(node.style), resident: node.character, available: true, note: "Records are not shown to this session.", sections: [{ title: "Records", items: [], empty: "Not shown to this session." }] };
  }
  const note = graph.provenance === "real"
    ? "The buildings are scenery. Records shown below come from the selected data source."
    : "The buildings are scenery. Records shown below come from the selected data source. Demonstration and unverified records aren't real work.";
  const base = { node: node.id, label: node.label, facilities: facilitiesFor(node.style), resident: node.character, available: true };
  if (node.backing === "planned") return { ...base, sections: [{ title: "Records", items: [], empty: "Planned, not set up. Nothing is recorded." }], note: "A planned world has no records, so there is nothing to enter." };
  if (node.kind === "agent" || node.kind === "station") {
    const office = operator ? facts.office : null;
    const mine = office ? office.tasks.filter((t) => routeCharacter(t) === node.character) : [];
    const ids = new Set(mine.map((t) => t.id));
    sections.push({ title: "Tasks", items: mine.slice(0, 12).map((t) => ({ text: `${t.title} (${t.state.replaceAll("_", " ")})` })), empty: operator ? "No tasks recorded for it." : "Not shown to this session." });
    const outputs = (office?.runs ?? []).filter((r) => ids.has(r.taskId));
    sections.push({
      title: "Outputs", empty: operator ? "No finished runs recorded." : "Not shown to this session.",
      items: outputs.slice(0, 12).map((r) => ({ text: `${mine.find((t) => t.id === r.taskId)?.title ?? r.taskId}: ${r.outcome}${r.tokens !== null ? `, ${r.tokens} tokens` : ""}` })),
    });
    for (const l of node.lists) if (l.title !== "Tasks") sections.push(l);
  } else {
    // A system, machine, service or business: the services and states the graph already holds, then any readings.
    sections.push(...node.lists);
    if (!node.lists.length) sections.push({ title: "Records", items: node.rows.map((r) => ({ text: `${r.label}: ${r.value}` })), empty: "Nothing recorded." });
  }
  return { ...base, sections, note };
}
