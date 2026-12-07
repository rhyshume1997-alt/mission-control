import { providerFamily } from "../agents/review.ts";
import type { CapabilityEntry, VendorId } from "../agents/capabilities.ts";
import { characterIds, type CharacterId, type CharacterState } from "./manifest.ts";
import type { SysMonitoringView } from "../sys/monitoring.ts";
import type { SysWindowsSecurityView } from "../sys/windows-security.ts";

/**
 * The office's state machine. A pure function from the host's own records to what each character is doing. Nothing here
 * invents activity: a character works only while a real task bound to it is running, waits only while a real task waits,
 * and celebrates or grumbles once per real finished run, keyed by that run so polling never replays it.
 */
export const ONE_SHOT_WINDOW_MS = 20_000;

export type OfficeTask = { id: string; agentId: string; title: string; kind: string; state: string; providerId: string; modelId: string; createdAt: number; startedAt: number | null; finishedAt: number | null };
export type OfficeRun = { id: string; taskId: string; providerId: string; modelId: string; locality: string; finishedAt: number; outcome: string; tokens: number | null; apiUsdMicro: number | null };
export type OfficeReview = { id: string; state: string; phase: "author" | "review"; currentTaskId: string; rootTaskId: string; revisions: number; authorRoute: { providerId: string; modelId: string }; reviewerRoute: { providerId: string; modelId: string } | null; updatedAt: number };
export type OfficeWorker = { id: string; name: string; online: boolean; lastSeen: number | null; resources: { ramFreeBytes: number; ramTotalBytes: number; vramFreeBytes: number | null; vramTotalBytes: number | null; gpuUtil: number | null; mode: string } | null; executors: { id: string; verified: boolean; models: string[] }[] };
export type OfficeSnapshot = {
  at: number;
  ozo: { configured: boolean; admission: string | null; generation: "busy" | "quarantined" | "idle"; warmModel: string | null } | null;
  tasks: OfficeTask[];
  runs: OfficeRun[];
  approvals: { id: string; taskId: string; state: string }[];
  reviews: OfficeReview[];
  workers: OfficeWorker[];
  capabilities: CapabilityEntry[];
  localModels: string[];
  inferenceBusy: boolean;
  /** Sys's Uptime Kuma view, computed by the host from collector reports. Absent on older hosts. */
  monitoring?: SysMonitoringView | null;
  /** Sys's desktop security reading (Defender, firewall, event counts). Absent on older hosts. */
  windowsSecurity?: SysWindowsSecurityView | null;
  /**
   * Sys's incident signal (`SysOfficeSignal`, from the host's Sys rules): counts of incidents in the open state only, no
   * free text. Absent on hosts without it, which means no signal.
   */
  sys?: SysOfficeSignal | null;
};
/** The shape of `SysOfficeSignal` in src/lib/mission/sys/rules.ts (claude/sys-security), mirrored here until that merges. */
export type SysOfficeSignal = {
  openIncidents: number;
  highestSeverity: "info" | "low" | "medium" | "high" | "critical" | null;
  confirmedThreat: boolean;
  monitoringUnavailable: boolean;
};

/** live: working now. available: can work, nothing running. disconnected: has a channel that is down. not_connected: no authorised channel. */
export type Presence = "live" | "available" | "disconnected" | "not_connected";
export type Place = "station" | "collab" | "approvals" | "rest";
export type CharacterStatus = {
  id: CharacterId;
  presence: Presence;
  state: CharacterState;
  reason: string;
  place: Place;
  taskId: string | null;
  /** Another character this one is working with (review chains). */
  partner: CharacterId | null;
  /** A one-shot reaction to a real event, played once per key. */
  oneShot: { state: CharacterState; key: string; reason: string } | null;
  counts: { running: number; waiting: number; queued: number };
};

const familyToCharacter: Record<string, CharacterId> = { anthropic: "claude", openai: "chatgpt", google: "gemini", qwen: "qwen", meta: "meta", xai: "grok" };
/** Which character a route belongs to. Fixtures and workflows belong to no character, so they never animate anyone. */
export function characterForRoute(providerId: string, modelId: string): CharacterId | null {
  return familyToCharacter[providerFamily(providerId, modelId)] ?? null;
}
const vendorOf: Partial<Record<CharacterId, VendorId>> = { claude: "claude", chatgpt: "chatgpt", gemini: "gemini", qwen: "qwen", meta: "meta" };

const workState = (kind: string): CharacterState => (kind === "research" ? "research" : kind === "coding" ? "build" : "type");

function channelPresence(id: CharacterId, s: OfficeSnapshot): { presence: Exclude<Presence, "live">; reason: string } {
  if (id === "ozo") {
    if (!s.ozo || !s.ozo.configured) return { presence: "not_connected", reason: "Ozo's local model is not configured on this host." };
    if (s.ozo.admission) return { presence: "disconnected", reason: `Ozo is paused: ${s.ozo.admission.replaceAll("_", " ")}.` };
    return { presence: "available", reason: "Ready. Read-only." };
  }
  // Sys reports only from verified sources; until one is connected he has nothing true to say. He is available while
  // any connected source is current, and each connected source speaks for itself, so an unavailable one is never hidden.
  if (id === "sys") {
    const sources = [s.monitoring, s.windowsSecurity].filter((v) => !!v && v.status !== "not_connected") as (SysMonitoringView | SysWindowsSecurityView)[];
    if (!sources.length) return { presence: "not_connected", reason: "No verified monitoring source is connected yet, so Sys reports nothing." };
    return { presence: sources.some((v) => v.presence === "available") ? "available" : "disconnected", reason: sources.map((v) => v.reason).join(" ") };
  }
  const vendor = vendorOf[id];
  if (!vendor) return { presence: "not_connected", reason: "No authorised integration." };
  const entries = s.capabilities.filter((c) => c.vendor === vendor);
  const ready = entries.filter((c) => c.status === "ready" || c.status === "demonstrated");
  if (ready.length) return { presence: "available", reason: `Ready: ${[...new Set(ready.map((c) => c.channel))].join("; ")}.` };
  const workerDown = entries.find((c) => c.status === "blocked" && c.channel.startsWith("desktop worker") && c.detail.some((d) => d.includes("not online")) && !c.detail.some((d) => d.includes("has not reported")));
  if (workerDown) return { presence: "disconnected", reason: "Its desktop worker is offline." };
  return { presence: "not_connected", reason: entries.some((c) => c.status === "manual") ? "Only by hand in the vendor's own app; nothing is automated." : "No authorised channel is set up." };
}

export function officeState(s: OfficeSnapshot): CharacterStatus[] {
  const bound = new Map<CharacterId, OfficeTask[]>();
  for (const t of s.tasks) {
    const who = characterForRoute(t.providerId, t.modelId);
    if (who) bound.set(who, [...(bound.get(who) ?? []), t]);
  }
  const taskById = new Map(s.tasks.map((t) => [t.id, t]));
  const activeReviews = s.reviews.filter((r) => r.state === "in_progress");

  return characterIds.map((id): CharacterStatus => {
    const mine = bound.get(id) ?? [];
    const running = mine.filter((t) => t.state === "running").sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
    const waiting = mine.filter((t) => t.state === "awaiting_approval");
    const queued = mine.filter((t) => t.state === "queued" || t.state === "blocked");
    const counts = { running: running.length, waiting: waiting.length, queued: queued.length };

    // One-shot reactions to real finished work, newest first, inside the window.
    let oneShot: CharacterStatus["oneShot"] = null;
    const recentRun = s.runs.filter((r) => characterForRoute(r.providerId, r.modelId) === id && r.outcome === "succeeded" && s.at - r.finishedAt <= ONE_SHOT_WINDOW_MS && r.finishedAt <= s.at).sort((a, b) => b.finishedAt - a.finishedAt)[0];
    const recentFail = mine.filter((t) => (t.state === "failed" || t.state === "timed_out") && t.finishedAt !== null && s.at - t.finishedAt <= ONE_SHOT_WINDOW_MS && t.finishedAt <= s.at).sort((a, b) => b.finishedAt! - a.finishedAt!)[0];
    if (recentRun && (!recentFail || recentRun.finishedAt >= recentFail.finishedAt!)) oneShot = { state: "celebrate", key: `run:${recentRun.id}`, reason: "Finished a task." };
    else if (recentFail) oneShot = { state: "frustrated", key: `fail:${recentFail.id}:${recentFail.finishedAt}`, reason: `A task ${recentFail.state === "timed_out" ? "timed out" : "failed"}.` };

    if (id === "ozo" && s.ozo?.configured && s.ozo.generation === "busy") {
      return { id, presence: "live", state: "think", reason: "Answering you.", place: "station", taskId: null, partner: null, oneShot: null, counts };
    }

    const current = running[0];
    if (current) {
      const chain = activeReviews.find((r) => r.currentTaskId === current.id);
      if (chain && chain.phase === "review") {
        const author = characterForRoute(chain.authorRoute.providerId, chain.authorRoute.modelId);
        return { id, presence: "live", state: "review", reason: `Reviewing ${author ? "a colleague's" : "the"} work.`, place: "collab", taskId: current.id, partner: author, oneShot, counts };
      }
      return { id, presence: "live", state: workState(current.kind), reason: `Working: ${current.title}`, place: "station", taskId: current.id, partner: null, oneShot, counts };
    }
    // Waiting for its reviewer: the author waits at the collaboration table while a real review runs.
    const awaitingReview = activeReviews.find((r) => r.phase === "review" && characterForRoute(r.authorRoute.providerId, r.authorRoute.modelId) === id && taskById.get(r.currentTaskId)?.state === "running");
    if (awaitingReview && awaitingReview.reviewerRoute) {
      return { id, presence: "live", state: "wait", reason: "Waiting for an independent review.", place: "collab", taskId: awaitingReview.rootTaskId, partner: characterForRoute(awaitingReview.reviewerRoute.providerId, awaitingReview.reviewerRoute.modelId), oneShot, counts };
    }
    if (waiting[0]) return { id, presence: "live", state: "wait", reason: "Waiting for your approval.", place: "approvals", taskId: waiting[0].id, partner: null, oneShot, counts };

    const channel = channelPresence(id, s);
    if (channel.presence === "disconnected") return { id, ...channel, state: "sleep", place: "rest", taskId: null, partner: null, oneShot, counts };
    if (channel.presence === "not_connected") return { id, ...channel, state: "idle", place: "rest", taskId: null, partner: null, oneShot, counts };
    if (queued[0]) return { id, presence: "available", state: "wait", reason: `${queued.length} task${queued.length === 1 ? "" : "s"} queued.`, place: "station", taskId: queued[0].id, partner: null, oneShot, counts };
    return { id, presence: "available", state: "idle", reason: channel.reason, place: "station", taskId: null, partner: null, oneShot, counts };
  });
}

/** Usage figures for a character's profile, from recorded runs only. Unknown stays unknown. */
export function usageFor(id: CharacterId, s: OfficeSnapshot, sinceMs = 24 * 3_600_000) {
  const runs = s.runs.filter((r) => characterForRoute(r.providerId, r.modelId) === id && s.at - r.finishedAt <= sinceMs);
  const tokens = runs.every((r) => r.tokens === null) ? null : runs.reduce((n, r) => n + (r.tokens ?? 0), 0);
  const apiUsdMicro = runs.reduce((n, r) => n + (r.apiUsdMicro ?? 0), 0);
  return { runs: runs.length, tokens, apiUsd: apiUsdMicro / 1_000_000, tokensPartial: runs.some((r) => r.tokens === null) && tokens !== null };
}
