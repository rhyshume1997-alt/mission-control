import type { UniverseGraph, UniverseNode } from "./model.ts";
import type { CharacterId } from "../characters/manifest.ts";

export const rooms = [
  { label: "Workshop", title: "Tasks", empty: "No work is recorded here." },
  { label: "Control room", title: "Capabilities", empty: "No capability report is available." },
  { label: "Review desk", title: "Waiting for your approval", empty: "No approvals are recorded." },
] as const;

export function activeCrew(graph: UniverseGraph): Set<CharacterId> {
  if (graph.provenance !== "real" || graph.simulated || graph.fixture) return new Set();
  return new Set(graph.statuses
    .filter(s => s.presence === "live" && s.counts.running > 0 && !!s.taskId)
    .map(s => s.id));
}

export function crewPortrait(id: CharacterId) {
  return id === "sys" ? "/characters/v0.1/sys/sys-still.png" : `/characters/v0.1/characters/${id}.png`;
}

export function contactFor(id: CharacterId) {
  switch (id) {
    case "ozo": return { href: "/assistant", label: "Ask Ozo" };
    case "qwen": return { href: "/?home=classic&ask=qwen", label: "Ask Qwen locally" };
    case "meta": return { href: "/?home=classic&ask=meta", label: "Ask Llama locally" };
    case "claude": return { href: "/?home=classic&ask=claude", label: "Draft a question for Claude Code" };
    case "sys": return { href: "/security", label: "Open security" };
    default: return null;
  }
}

export function roomRecords(world: UniverseNode, index: number) {
  const room = rooms[index]!;
  const records = world.lists.find(l => l.title === room.title);
  if (index === 1 && !records?.items.length) {
    const channels = world.lists.find(l => l.title === "Ways it can work");
    if (channels?.items.length) return channels.items.map(i => i.text);
    if (world.character === "sys" || world.character === "ozo") return [world.summary];
  }
  return records?.items.map(i => i.text) ?? [];
}

export function crewMotion(active: boolean, walking: boolean, paused: boolean, reduced: boolean) {
  return active && walking && !paused && !reduced;
}
