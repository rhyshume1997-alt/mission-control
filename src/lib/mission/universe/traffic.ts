/**
 * Space Traffic Control: a plain list of what the host has recorded, usable without WebGL. Everything here comes from the
 * journey model (`planShips`/`planTravel`) and the office's own records. Nothing is estimated: no percentage, no arrival time.
 * A non-operator session gets an empty board, whatever facts it was handed.
 */
import { routeCharacter, type UniverseFacts, type UniverseGraph } from "./model.ts";
import { planBeacons, planShips, SHIP_IDS, type Beacon, type JourneyKind, type ShipView } from "./ships.ts";
import type { TravelPlan } from "./travel.ts";

export type Journey = {
  id: string; ship: string; agent: string; from: string; fromLabel: string; to: string; toLabel: string;
  kind: JourneyKind; recordId: string; /** The reason record, worded for people. */ record: string;
  /** Epoch ms the record says it began or was last updated, or null when it records neither. */
  since: number | null; sinceKind: "started" | "updated" | null; demo: boolean; label: "in transit";
};
export type AgentAvailability = { ship: string; agent: string; presence: string; state: string; docked: boolean; where: string; reason: string; pendingApprovals: number };
export type RecordedReview = { id: string; author: string; reviewer: string; state: string; revisions: number; updatedAt: number; demo: boolean };
export type TrafficBoard = {
  visible: boolean;
  provenance: UniverseGraph["provenance"];
  journeys: Journey[];
  availability: AgentAvailability[];
  reviews: RecordedReview[];
  beacons: Beacon[];
  emptyText: string;
};
export const NO_JOURNEYS = "No recorded journeys";

export function buildTraffic(graph: UniverseGraph, facts: Pick<UniverseFacts, "office" | "viewer">, plans: TravelPlan[]): TrafficBoard {
  const empty: TrafficBoard = { visible: false, provenance: graph.provenance, journeys: [], availability: [], reviews: [], beacons: [], emptyText: NO_JOURNEYS };
  if (facts.viewer.role !== "operator") return empty;
  const label = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  const office = facts.office;
  const ships: ShipView[] = planShips(graph, facts, plans);
  const journeys: Journey[] = [];
  for (const s of ships) {
    if (s.status !== "in_transit" || !s.recordId || !s.kind) continue;
    const task = office?.tasks.find((t) => t.id === s.recordId);
    const review = office?.reviews.find((r) => r.currentTaskId === s.recordId && r.state === "in_progress");
    const since = s.kind === "review" ? (review?.updatedAt ?? null) : (task?.startedAt ?? null);
    journeys.push({
      id: `${s.ship}:${s.recordId}`, ship: s.ship, agent: s.label, from: s.home, fromLabel: label(s.home), to: s.at, toLabel: label(s.at), kind: s.kind, recordId: s.recordId,
      record: s.kind === "review" ? `Review ${review?.id ?? "record"} (task ${s.recordId})` : s.kind === "worker lease" ? `Worker lease on task ${s.recordId}` : `Task ${s.recordId}${task ? `: ${task.title}` : ""}`,
      since, sinceKind: since === null ? null : s.kind === "review" ? "updated" : "started", demo: s.demo, label: "in transit",
    });
  }
  const beacons = planBeacons(graph, facts);
  const availability: AgentAvailability[] = ships.map((s) => {
    const st = graph.statuses.find((x) => x.id === (s.ship === "codex" ? "chatgpt" : s.ship));
    const node = graph.nodes.find((n) => n.id === s.home);
    return {
      ship: s.ship, agent: s.label, presence: s.ship === "codex" ? (node?.stateLabel ?? "Not configured") : (st?.presence.replaceAll("_", " ") ?? "unknown"), state: node?.stateLabel ?? "Not configured",
      docked: s.status === "docked", where: s.status === "docked" ? `Docked at ${label(s.home)}` : `In transit to ${label(s.at)}`,
      reason: s.available ? s.reason : `Unavailable. ${node?.stateReason ?? ""}`.trim(), pendingApprovals: beacons.find((b) => b.node === s.home)?.count ?? 0,
    };
  });
  const reviews: RecordedReview[] = (office?.reviews ?? []).map((r) => {
    const a = r.authorRoute ? routeCharacter({ providerId: r.authorRoute.providerId, modelId: r.authorRoute.modelId } as never) : null;
    const b = r.reviewerRoute ? routeCharacter({ providerId: r.reviewerRoute.providerId, modelId: r.reviewerRoute.modelId } as never) : null;
    return { id: r.id, author: a ? label(`agent:${a}`) : "Unknown", reviewer: b ? label(`agent:${b}`) : "Not assigned", state: r.state.replaceAll("_", " "), revisions: r.revisions, updatedAt: r.updatedAt, demo: graph.provenance !== "real" };
  }).sort((x, y) => y.updatedAt - x.updatedAt).slice(0, 20);
  return { visible: true, provenance: graph.provenance, journeys, availability: availability.sort((x, y) => SHIP_IDS.indexOf(x.ship as never) - SHIP_IDS.indexOf(y.ship as never)), reviews, beacons, emptyText: NO_JOURNEYS };
}

/** "5 minutes ago": relative wording only, so nothing reads as a precise arrival time. */
export function sinceText(since: number | null, now: number): string {
  if (since === null) return "no time recorded";
  const s = Math.max(0, Math.round((now - since) / 1000));
  if (s < 60) return `${s} seconds ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} ${m === 1 ? "minute" : "minutes"} ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} ${h === 1 ? "hour" : "hours"} ago` : `${Math.round(h / 24)} days ago`;
}
