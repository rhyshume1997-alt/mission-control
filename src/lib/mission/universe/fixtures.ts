/**
 * Demonstration facts for the Universe's tests and for `/universe?fixture=1`. They are shaped exactly like the host's
 * answers (the overview is built by the real `buildOverview`), and the screen labels them as fixture data whenever they
 * are shown. They are never the default and never mixed with real facts.
 */
import type { CapabilityEntry } from "../agents/capabilities.ts";
import type { OfficeSnapshot } from "../characters/office-state.ts";
import { buildOverview, noHome, type OverviewFacts } from "../integrations/overview.ts";
import { noEvidence } from "../integrations/status.ts";
import type { SysMonitoringView } from "../sys/monitoring.ts";
import type { UniverseFacts } from "./model.ts";

export const SAMPLE_NOW = 1_800_000_000_000;
const MIN = 60_000;

const monitoring = (connected: boolean): SysMonitoringView => connected
  ? { source: "uptime-kuma", status: "current", presence: "available", reason: "Watching 2 services.", statusPage: "main", lastReportAt: SAMPLE_NOW - MIN, lastSuccessfulAt: SAMPLE_NOW - MIN,
      counts: { online: 2, offline: 0, pending: 0, maintenance: 0, stale: 0, unknown: 0, unmonitored: 0 },
      monitors: [{ id: 1, name: "Site", state: "online", lastBeatAt: SAMPLE_NOW, lastOnlineAt: SAMPLE_NOW, uptime24: 1 }, { id: 2, name: "Database", state: "online", lastBeatAt: SAMPLE_NOW, lastOnlineAt: SAMPLE_NOW, uptime24: 1 }], truncated: false }
  : { source: "uptime-kuma", status: "not_connected", presence: "not_connected", reason: "No verified monitoring source is connected yet, so Sys reports nothing.", statusPage: null, lastReportAt: null, lastSuccessfulAt: null, counts: null, monitors: [], truncated: false };

const caps = (vendor: CapabilityEntry["vendor"], channel: string, status: CapabilityEntry["status"] = "ready"): CapabilityEntry => ({ vendor, capability: "chat", status, channel, billing: "the owner's plan", detail: [] });
const task = (id: string, agentId: string, title: string, state: string, providerId: string, modelId: string, kind = "coding", startedAgo = 2 * MIN) => ({ id, agentId, title, kind, state, providerId, modelId, createdAt: SAMPLE_NOW - 5 * MIN, startedAt: state === "running" ? SAMPLE_NOW - startedAgo : null, finishedAt: null });

export type SampleOptions = {
  /** True when the facts are the bundled demonstration set (labelled on screen). */
  fixture?: boolean;
  /** True when the host is a simulation, so nothing can read better than unverified. */
  simulated?: boolean;
  /** Which tasks exist. "none" leaves every character idle. */
  activity?: "none" | "busy";
  viewer?: UniverseFacts["viewer"]["role"];
};

export function sampleFacts(opts: SampleOptions = {}): UniverseFacts {
  const simulated = opts.simulated ?? false;
  const busy = (opts.activity ?? "busy") === "busy";
  const of: OverviewFacts = {
    now: SAMPLE_NOW, simulated, monitoring: monitoring(true),
    collectors: [{ id: "c1", name: "Lenovo", platform: "linux", lastHeartbeatAt: SAMPLE_NOW - 10_000, intervalSec: 30 }],
    workers: [
      { id: "w1", name: "Lenovo desktop", online: true, lastSeen: SAMPLE_NOW - 5_000, upgradeNeeded: false, leases: busy ? [{ taskId: "t-claude", title: "Rebuild the booking form", executor: "claude_code", expiresAt: SAMPLE_NOW + MIN }] : [] },
      { id: "w2", name: "Workstation", online: false, lastSeen: SAMPLE_NOW - 30 * MIN, upgradeNeeded: false, leases: [] },
    ],
    recentLeases: [], approvals: { pending: [], demonstrationPending: 0 },
    business: { liveFlag: false, live: [], demonstration: [{ adapter: "stripe", label: "Stripe (demonstration)" }] },
    n8n: { configured: false, evidence: noEvidence(5 * MIN), view: null, keyScope: null, readAt: null, failure: null, address: null },
    home: noHome(),
  };
  const overview = buildOverview(of);
  const tasks = busy
    ? [
        task("t-claude", "a1", "Rebuild the booking form", "running", "worker-claude_code", "claude-code"),
        task("t-chatgpt", "a2", "Draft the weekly summary", "awaiting_approval", "cloud-openai", "gpt", "writing"),
        task("t-codex", "a3", "Fix the failing checkout test", "running", "worker-codex", "codex"),
        task("t-qwen", "a4", "Sort the inbox labels", "queued", "local-ollama", "qwen3:14b", "writing"),
      ]
    : [];
  const office: UniverseFacts["office"] = {
    at: SAMPLE_NOW, ozo: { configured: true, admission: null, generation: "idle", warmModel: null },
    tasks, runs: [], approvals: busy ? [{ id: "ap1", taskId: "t-chatgpt", state: "pending" }] : [],
    reviews: busy ? [{ id: "r1", state: "in_progress", phase: "review", currentTaskId: "t-chatgpt-review", rootTaskId: "t-claude", revisions: 1, authorRoute: { providerId: "worker-claude_code", modelId: "claude-code" }, reviewerRoute: { providerId: "cloud-openai", modelId: "gpt" }, updatedAt: SAMPLE_NOW }] : [],
    workers: [
      { id: "w1", name: "Lenovo desktop", online: true, lastSeen: SAMPLE_NOW - 5_000, resources: null, executors: [{ id: "claude_code", verified: true, models: [] }, { id: "codex", verified: true, models: [] }] },
    ],
    capabilities: [caps("claude", "desktop worker: claude_code"), caps("chatgpt", "API: cloud-openai"), caps("chatgpt", "desktop worker: codex"), caps("gemini", "API: cloud-gemini", "blocked"), caps("qwen", "Lenovo local runtime"), caps("meta", "none", "not_offered")],
    localModels: ["qwen3:14b"], inferenceBusy: false, monitoring: monitoring(true), sys: null,
    taskProjects: busy ? { "t-claude": "Tolra site" } : {},
  };
  if (busy) {
    // A running review makes the reviewer's own task run; the author's task finishes its turn.
    office.tasks.push(task("t-chatgpt-review", "a2", "Review the booking form", "running", "cloud-openai", "gpt", "review", MIN / 2));
    office.reviews[0]!.currentTaskId = "t-chatgpt-review";
  }
  return {
    now: SAMPLE_NOW, viewer: { role: opts.viewer ?? "operator" }, fixture: opts.fixture ?? false,
    overview, office,
    projects: [{ id: "p1", name: "Tolra site" }, { id: "p2", name: "RDH Coaching" }, { id: "p3", name: "Build AI Here" }, { id: "p4", name: "Home lab" }],
    businesses: [{ id: "rdh", name: "RDH Coaching", integrations: 2 }, { id: "tolra", name: "Tolra and engineering", integrations: 1 }, { id: "bah", name: "Build AI Here", integrations: 0 }],
  };
}
