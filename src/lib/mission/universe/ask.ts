/**
 * Ozo Ask in the Universe. Pure, so the rules are unit tested:
 * - Only Ozo's world and the worlds of the four AIs that answer Asks offer the Ask box.
 * - A ship flies from Ozo to an AI only while the Ask record says that AI has picked its question up and is answering
 *   (item state `claimed`). It comes back when that answer is recorded (`done`). A question still waiting for the desktop
 *   sends nothing. An AI whose item failed is unavailable: it is never shown as working.
 * Nothing here reads or writes anything; the records come from the existing Ask client.
 */
import type { UniverseGraph } from "./model.ts";

/** The AI tools Ask uses, and the world each one is drawn as (the first one drawn: Codex is ChatGPT's moon when it has one). */
export const ASK_WORLDS: Record<string, readonly string[]> = { claude_code: ["agent:claude"], codex: ["moon:codex", "agent:chatgpt"], gemini: ["agent:gemini"], grok: ["agent:grok"] };
export const OZO_WORLD = "agent:ozo";

/** Ozo's world and the worlds of the AIs that answer Asks offer the Ask button; no other world does. */
export function canAsk(nodeId: string | null | undefined): boolean {
  return !!nodeId && (nodeId === OZO_WORLD || Object.values(ASK_WORLDS).some((ids) => ids[0] === nodeId));
}

type ItemLike = { tool: string; label?: string; state: string; error?: string | null };
type AskLike = { id: string; state: string; finishedAt?: number | null; items: ItemLike[] };

export type AskStatus = "answering" | "answered" | "waiting" | "unavailable";
export type AskTraffic = { world: string; status: AskStatus; why: string };

/** How long a finished Ask still brings its ships home, so the return can be seen. */
export const RETURN_MS = 20_000;
const rank: Record<AskStatus, number> = { answering: 4, waiting: 3, unavailable: 2, answered: 1 };

/**
 * One line per AI world taking part in a current Ask. Only worlds drawn in this graph, and only while Ozo's world is
 * drawn (a viewer, who sees no Ask, gets nothing).
 */
export function askTraffic(asks: readonly AskLike[], graph: Pick<UniverseGraph, "nodes">, now: number): AskTraffic[] {
  const drawn = new Set(graph.nodes.map((n) => n.id));
  if (!drawn.has(OZO_WORLD)) return [];
  const out = new Map<string, AskTraffic>();
  for (const a of asks) {
    const current = a.state === "running" || a.state === "preparing";
    const recent = !current && a.finishedAt != null && now - a.finishedAt >= 0 && now - a.finishedAt < RETURN_MS;
    if (!current && !recent) continue;
    for (const item of a.items) {
      const world = ASK_WORLDS[item.tool]?.find((id) => drawn.has(id));
      if (!world) continue;
      const name = item.label ?? item.tool;
      const line: AskTraffic | null =
        item.state === "claimed" && current ? { world, status: "answering", why: `${name} is answering` }
        : item.state === "queued" && current ? { world, status: "waiting", why: `${name}: waiting for the desktop` }
        : item.state === "failed" ? { world, status: "unavailable", why: `${name} unavailable: ${item.error ?? "no reply"}` }
        : item.state === "done" ? { world, status: "answered", why: `${name} answered` }
        : null;
      if (!line) continue;
      const old = out.get(world);
      if (!old || rank[line.status] > rank[old.status]) out.set(world, line);
    }
  }
  return [...out.values()];
}

/** The worlds a ship is drawn for: out to an AI that is answering, and home from one that has answered. */
export const shipsOf = (traffic: readonly AskTraffic[]) => traffic.filter((t) => t.status === "answering" || t.status === "answered");
