/**
 * The last gate before anything reaches the screen. Whatever graph the page was handed, a session that is not the operator
 * sees Ozo alone, with no rows, lists, links, connections, statuses or project registry. The page builds its graph, search,
 * panels and close-ups from this, so no panel can fall back to private data.
 */
import type { UniverseGraph } from "./model.ts";

export type Role = "operator" | "viewer" | "none";
const NOT_SHOWN = "Not shown to this session.";

export function visibleGraph(graph: UniverseGraph, role: Role): UniverseGraph {
  if (role === "operator") return graph;
  const ozo = graph.nodes.find((n) => n.id === "agent:ozo");
  return {
    ...graph,
    projects: [], edges: [], statuses: [],
    nodes: ozo ? [{ ...ozo, rows: [], lists: [], links: [], aliases: [], serviceIds: [], projectKeys: [], badge: null, summary: NOT_SHOWN, stateReason: NOT_SHOWN }] : [],
    notices: graph.notices,
  };
}
