import { STATE_LABELS } from "../integrations/status.ts";
import type { UniverseGraph, UniverseNode } from "./model.ts";

export type SearchHit = { id: string; label: string; kind: UniverseNode["kind"]; score: number; why: string };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Finds worlds by name, alias, kind, state or the services and tasks inside them. Only nodes in the graph can be found,
 * so anything the viewer may not see cannot be searched for either.
 */
export function searchUniverse(g: UniverseGraph, query: string, limit = 12): SearchHit[] {
  const q = norm(query);
  if (!q) return [];
  const hits: SearchHit[] = [];
  for (const n of g.nodes) {
    const name = norm(n.label);
    let score = 0, why = "";
    if (name === q) { score = 100; why = "name"; }
    else if (name.startsWith(q)) { score = 80; why = "name"; }
    else if (name.split(" ").some((w) => w.startsWith(q))) { score = 65; why = "name"; }
    else if (name.includes(q)) { score = 50; why = "name"; }
    else if (n.aliases.some((a) => norm(a).includes(q))) { score = 40; why = "also known as"; }
    else if (n.kind.includes(q) || norm(STATE_LABELS[n.state]).includes(q)) { score = 25; why = n.kind.includes(q) ? "kind" : "state"; }
    else if (n.lists.some((l) => l.items.some((i) => norm(i.text).includes(q)))) { score = 15; why = "inside it"; }
    if (n.backing === "planned" && score) score -= 1;
    if (score) hits.push({ id: n.id, label: n.label, kind: n.kind, score, why });
  }
  return hits.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label)).slice(0, limit);
}

/** The kinds the search box covers, in the words people use. */
export const SEARCH_KIND_LABEL: Record<UniverseNode["kind"], string> = { station: "agent", agent: "agent", moon: "service", system: "system", service: "service", business: "business", project: "project" };
