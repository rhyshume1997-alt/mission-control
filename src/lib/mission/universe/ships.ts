/**
 * Spacecraft. One ship per agent, docked at its home world. A ship is "in transit" only while the existing journey rules
 * (`planTravel`) say the agent's character is travelling, and only when a record backs it (a running task naming a project, a
 * worker lease, a recorded review). Being connected, available or idle never moves a ship. There is no progress figure:
 * where a ship is drawn between two worlds says nothing about how far the work has got.
 *
 * Amber beacons mark a real pending approval on an agent or a project. On a simulation or fixture host the same records are
 * demonstrations, so the beacon is marked `demo` and the scene draws it dim, never as a real alert.
 */
import type { CharacterId } from "../characters/manifest.ts";
import { type UniverseFacts, type UniverseGraph, resolveProject, routeCharacter } from "./model.ts";
import type { TravelPlan } from "./travel.ts";

export const SHIP_IDS = ["ozo", "claude", "chatgpt", "codex", "gemini", "grok", "qwen", "meta", "sys"] as const;
export type ShipId = (typeof SHIP_IDS)[number];
export type ShipStatus = "docked" | "in_transit";
export type JourneyKind = "task" | "review" | "worker lease";
export type ShipView = {
  ship: ShipId;
  label: string;
  /** The node it docks at. */
  home: string;
  /** The node it is docked at, or its destination while in transit. */
  at: string;
  status: ShipStatus;
  /** False when the agent is not connected or has no record: the ship is docked and drawn dimmed. */
  available: boolean;
  /** The task or review that justifies the journey. Null whenever docked. */
  recordId: string | null;
  kind: JourneyKind | null;
  reason: string;
  demo: boolean;
};
export type Beacon = { node: string; count: number; approvalIds: string[]; demo: boolean };

const LABEL: Record<ShipId, string> = { ozo: "Ozo", claude: "Claude", chatgpt: "ChatGPT", codex: "Codex", gemini: "Gemini", grok: "Grok", qwen: "Qwen", meta: "Meta", sys: "Sys" };
const isCodexTask = (t: { providerId: string; modelId: string } | undefined) => !!t && /codex/i.test(`${t.providerId} ${t.modelId}`);

/** What kind of record sends the agent away. Derived from the plan itself, never guessed from position. */
export function journeyKind(graph: UniverseGraph, plan: TravelPlan): JourneyKind | null {
  if (!plan.destination || !plan.recordId) return null;
  const status = graph.statuses.find((s) => s.id === plan.character);
  if (status?.state === "review" && status.partner && plan.destination === `agent:${status.partner}`) return "review";
  return plan.destination.startsWith("project:") || plan.destination.startsWith("business:") ? "task" : "worker lease";
}

export function planShips(graph: UniverseGraph, facts: Pick<UniverseFacts, "office" | "viewer">, plans: TravelPlan[]): ShipView[] {
  const operator = facts.viewer.role === "operator";
  const ids = new Set(graph.nodes.map((n) => n.id));
  const out: ShipView[] = [];
  const codexHome = ids.has("moon:codex");
  for (const id of SHIP_IDS) {
    const home = id === "codex" ? "moon:codex" : `agent:${id}`;
    if (!ids.has(home)) continue;
    const character: CharacterId = id === "codex" ? "chatgpt" : id;
    const plan = plans.find((p) => p.character === character);
    const status = graph.statuses.find((s) => s.id === character);
    // A Codex task is carried by the Codex tender, not by ChatGPT's own ship.
    const task = plan?.recordId ? facts.office?.tasks.find((t) => t.id === plan.recordId) : undefined;
    const codexJourney = codexHome && isCodexTask(task) && routeCharacter(task!) === "chatgpt";
    const carries = id === "codex" ? codexJourney : id === "chatgpt" ? !codexJourney : true;
    const kind = operator && plan && carries ? journeyKind(graph, plan) : null;
    const travelling = !!(kind && plan?.destination && plan.recordId);
    const available = id === "codex" ? ids.has("moon:codex") && graph.nodes.find((n) => n.id === "moon:codex")!.state !== "not_configured" : !!status && status.presence !== "not_connected" && status.presence !== "disconnected";
    out.push({
      ship: id, label: LABEL[id], home,
      at: travelling ? plan!.destination! : home,
      status: travelling ? "in_transit" : "docked",
      available: id === "ozo" ? true : available,
      recordId: travelling ? plan!.recordId : null,
      kind: travelling ? kind : null,
      reason: travelling ? plan!.reason : plan && carries && plan.activity === "waiting" ? "Docked: waiting for you. A waiting task does not send a ship anywhere." : "Docked at home.",
      demo: travelling ? plan!.demo : false,
    });
  }
  return out;
}

/** Amber beacons: one per world that has a real pending approval (the agent's own world, and the project its task names). */
export function planBeacons(graph: UniverseGraph, facts: Pick<UniverseFacts, "office" | "viewer">): Beacon[] {
  if (facts.viewer.role !== "operator" || !facts.office) return [];
  const demo = graph.provenance !== "real";
  const byNode = new Map<string, string[]>();
  const push = (node: string, id: string) => byNode.set(node, [...(byNode.get(node) ?? []), id]);
  const ids = new Set(graph.nodes.map((n) => n.id));
  for (const a of facts.office.approvals.filter((x) => x.state === "pending")) {
    const task = facts.office.tasks.find((t) => t.id === a.taskId);
    if (!task) continue;
    const who = routeCharacter(task);
    if (who && ids.has(`agent:${who}`)) push(`agent:${who}`, a.id);
    const hit = resolveProject(graph.projects, facts.office.taskProjects?.[task.id]);
    if (hit && "node" in hit && ids.has(hit.node)) push(hit.node, a.id);
  }
  return [...byNode].map(([node, approvalIds]) => ({ node, count: approvalIds.length, approvalIds, demo }));
}

/** Ship level of detail from camera distance: 0 detailed model, 1 light model, 2 a flat icon. Pure so it can be tested. */
export function shipLevel(distance: number, size: number, opts: { lowResource?: boolean } = {}): 0 | 1 | 2 {
  if (opts.lowResource) return 2;
  if (distance < size * 14) return 0;
  if (distance < size * 40) return 1;
  return 2;
}

/**
 * Where a ship is drawn. Docked ships sit on a pad beside the home world. A travelling ship sits just off the destination
 * (the same arrival point the characters use), and flies there only when motion is allowed. Reduced motion jumps straight to
 * the resting place, with no tween.
 */
export function shipTarget(view: ShipView): "home" | "destination" { return view.status === "in_transit" ? "destination" : "home"; }
