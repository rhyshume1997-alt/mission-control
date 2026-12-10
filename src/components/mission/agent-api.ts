import type { Provider } from "@/lib/mission/agents/providers";
import type { Policy } from "@/lib/mission/agents/policy";
import type { RouteResult } from "@/lib/mission/agents/model-routing";
import type { TaskState } from "@/lib/mission/agents/task-state";
import type { Group, Profile } from "@/lib/mission/agents/workforce";

export type AgentTask = { params?: Record<string, unknown>; id: string; agentId: string; title: string; input: string; kind: string; priority: number; state: TaskState; note: string; attempt: number; maxAttempts: number; timeoutMs: number; budgetId: string; budgetRequest: Record<string, number>; route: { providerId: string; modelId: string }; dependsOn: string[]; createdAt: number };
export type AgentRun = { id: string; taskId: string; attempt: number; providerId: string; modelId: string; locality: string; startedAt: number; finishedAt: number; tokens: number | null; apiUsdMicro: number | null; electricityUsdMicro: number | null; hardwareUsdMicro: number | null; energyWhMilli: number | null; localSeconds: number | null; costBasis: string; output: string; review: "pending" | "accepted" | "rejected"; reviewNote: string; humanCorrections: number; profileVersion?: number | null };
export type AgentTemplateView = { id: string; name: string; category: string; objective: string; tools: string[]; approvals: string[]; dataClass: string; providerScope: string; schedule: { kind: string; at?: string; weekday?: number }; budget: { maxWallSeconds: number; maxTokens: number; maxToolCalls: number }; output: { format: string; fields: string[] }; inputs: { name: string; description: string; required: boolean }[]; model: { capability: string; minLevel: number } };
export type AgentsState = {
  now: number;
  moduleEnabled: boolean;
  flags: { live: boolean };
  gates: { register: boolean; schedule: boolean; execute: boolean };
  control: { globalStop: { engaged: boolean; at: number; by: string; reason: string }; mode: string };
  modes: Record<string, { label: string; note: string; window: { from: number; to: number } | null; permitted: string[] }>;
  adapters: { kind: string; label: string; executable: boolean }[];
  agents: { id: string; templateId: string; name: string; status: "active" | "paused" | "retired"; policy: Policy }[];
  tasks: AgentTask[];
  budgets: { id: string; dimension: string; limit: number; reserved: number; spent: number; remaining: number }[];
  /** `taskState`: a pending approval can be decided only while its task is "awaiting_approval". */
  approvals: { id: string; taskId: string; action: string; state: string; expiresAt: number; taskState?: string }[];
  runs: AgentRun[];
  actions: { id: string; runId: string; priority: 1 | 2 | 3; title: string; detail: string; evidence: string; effort: string; state: "proposed" | "accepted" | "dismissed" | "done"; note: string }[];
  workflows: Record<string, { id: string; help: string }>;
  events: { at: number; taskId: string; kind: string; detail: string }[];
  providers: Provider[];
  roles: Record<string, { primary: { providerId: string; modelId: string } | null; alternatives: { providerId: string; modelId: string }[] }>;
  handovers: { id: string; taskId: string; target: string; digest: string; at: number; reportAttached: boolean }[];
  templates: AgentTemplateView[];
  workforce?: WorkforceState;
};
export type WorkforceUsage = { runs: number; tokens: number; apiUsdMicro: number; runsWithUnknownCost: number; lastRunAt: number | null };
export type WorkforceState = {
  groups: (Group & { id: string; paused: boolean })[];
  profiles: Record<string, { profile: Profile; version: number; scheduleText: string }>;
  usage: Record<string, WorkforceUsage>;
  proposedMemories: Record<string, number>;
  /** Per agent: how many delegated desktop-worker steps may run at once (1 or 2). Absent on older servers. */
  parallel?: Record<string, number>;
  cloud: { live: boolean; capBudget: string; presets: Provider[]; keys: Record<string, boolean> };
  lease: { id: string; kind: "ozo" | "agent"; since: number }[];
  ticker: { running: boolean; last: { at: number; created: number; ran: number; note: string } | null };
};
export type WorkforceMessage = { seq: number; role: "owner" | "agent" | "notice"; content: string; taskId: string | null; runId: string | null; at: number };
export type WorkforceMemory = { id: string; text: string; state: "active" | "proposed" | "rejected"; source: "owner" | "agent"; runId: string | null; createdAt: number; updatedAt: number };
export type AgentWorkforce = { profile: Profile; version: number; messages: WorkforceMessage[]; memories: WorkforceMemory[] };
export type Recommendation = { recommendation: RouteResult; authorisation: "none" };

export async function agentsApi<T = Record<string, unknown>>(path: string, method = "GET", body?: object): Promise<T> {
  const response = await fetch(`/api/v1/agents/${path}`, {
    method, credentials: "same-origin",
    headers: { "x-mc-request": "1", "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const parsed = (await response.json().catch(() => ({}))) as T & { error?: string; problems?: string[] };
  if (!response.ok) throw Object.assign(new Error(parsed.problems?.join("; ") ?? parsed.error ?? "failed"), { status: response.status });
  return parsed;
}
export const errorText: Record<string, string> = {
  task_not_active: "That task is no longer waiting for approval, so a decision would change nothing.",
  gate_closed: "That control is switched off. Open its gate first.",
  not_found: "Not found.",
  exists: "That name is already in use.",
  queue_full: "The queue is full.",
  agent_not_active: "That agent is paused or retired.",
  agent_disabled: "That agent is switched off in its profile.",
  unknown_agent: "That agent no longer exists.",
  unknown_group: "Choose a group that exists, or none.",
  group_not_empty: "Move the agents out of that group before deleting it.",
  too_many_groups: "There are already 24 groups.",
  memory_full: "That agent already holds 50 memories. Delete one first.",
  not_proposed: "That memory has already been decided.",
  retired: "A retired agent's profile cannot be changed.",
  module_disabled: "The agents module is switched off.",
  below_committed: "A limit cannot be set below what is reserved or spent.",
  not_cancellable: "That task has already finished.",
  invalid: "Check the values and try again.",
};
export const usd = (micro: number | null) => (micro === null ? "unknown" : `$${(micro / 1_000_000).toFixed(micro % 10_000 === 0 ? 2 : 4)}`);
export const when = (at: number) => new Date(at).toLocaleString();

/**
 * Why a pending approval cannot be decided now, or null when it can. Only a task waiting for approval can be decided: for a
 * queued or running one the decision would change nothing, so the host refuses it (task_not_active).
 */
export function undecidable(a: { taskState?: string }): string | null {
  if (a.taskState === undefined || a.taskState === "awaiting_approval") return null;
  const state = a.taskState ? a.taskState.replaceAll("_", " ") : "gone";
  return `Can't be decided now: the task is ${state}, not waiting for approval.`;
}
