/**
 * What Mission Control understands of n8n's public API (GET /api/v1/workflows, GET /api/v1/executions).
 *
 * Pure: no HTTP, database or browser code. Every field is validated; a response that does not fit is refused whole
 * (the integration is then Degraded), never partly shown. Workflow names are untrusted text and are displayed as
 * plain text only. Execution data (inputs and outputs) is never requested and never kept.
 */
import { z } from "zod";

export const EXECUTION_STATUSES = ["success", "error", "crashed", "canceled", "running", "waiting", "new", "unknown"] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

const MAX_ROWS = 1000;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const id = z.union([z.string().min(1).max(64), z.number().int().nonnegative()]).transform(String);
const name = z.string().min(1).max(200).refine((s) => !CONTROL.test(s), "control characters");
const time = z.string().max(40).refine((s) => Number.isFinite(Date.parse(s)), "not a time").transform((s) => Date.parse(s));

/** n8n adds fields between versions, so unknown keys are ignored; the fields used here must be exactly right. */
const workflowItem = z.object({ id, name, active: z.boolean(), updatedAt: time.nullish() });
const executionItem = z.object({
  id,
  workflowId: id,
  status: z.string().min(1).max(20).optional(),
  finished: z.boolean().optional(),
  startedAt: time,
  stoppedAt: time.nullish(),
});
const page = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item).max(MAX_ROWS), nextCursor: z.string().max(500).nullish() });

export type Workflow = { id: string; name: string; active: boolean; updatedAt: number | null };
export type Execution = { id: string; workflowId: string; status: ExecutionStatus; startedAt: number; stoppedAt: number | null };
export type Parsed<T> = { ok: true; rows: T[]; more: boolean } | { ok: false; error: string };

export function parseWorkflows(body: unknown): Parsed<Workflow> {
  const r = page(workflowItem).safeParse(body);
  if (!r.success) return { ok: false, error: "the workflow list is not in the shape n8n documents" };
  return { ok: true, more: Boolean(r.data.nextCursor), rows: r.data.data.map((w) => ({ id: w.id, name: w.name, active: w.active, updatedAt: w.updatedAt ?? null })) };
}

export function parseExecutions(body: unknown): Parsed<Execution> {
  const r = page(executionItem).safeParse(body);
  if (!r.success) return { ok: false, error: "the execution list is not in the shape n8n documents" };
  const rows = r.data.data.map((e): Execution => {
    const known = (EXECUTION_STATUSES as readonly string[]).includes(e.status ?? "") ? (e.status as ExecutionStatus) : null;
    // Older n8n versions report only `finished`; a finished run without a status is not assumed to have succeeded.
    const status: ExecutionStatus = known ?? "unknown";
    return { id: e.id, workflowId: e.workflowId, status, startedAt: e.startedAt, stoppedAt: e.stoppedAt ?? null };
  });
  return { ok: true, more: Boolean(r.data.nextCursor), rows };
}

export const DAY_MS = 86_400_000;
/** A run still "running" after this long is treated as stuck. */
export const STUCK_RUNNING_MS = 6 * 3_600_000;
/** A run "waiting" after this long needs someone to look at it. */
export const STUCK_WAITING_MS = DAY_MS;
const FAILED: readonly ExecutionStatus[] = ["error", "crashed"];

export type WorkflowView = {
  id: string;
  name: string;
  active: boolean;
  lastRunAt: number | null;
  lastStatus: ExecutionStatus | null;
  /** Runs in the window read, and how many of them failed. */
  runs: number;
  failures: number;
  needsIntervention: boolean;
  /** Plain English, or null when nothing needs doing. */
  intervention: string | null;
};
export type FailureView = { executionId: string; workflowId: string; workflowName: string; status: ExecutionStatus; at: number };
export type AutomationSummary = {
  workflows: number;
  active: number;
  executionsRead: number;
  succeeded: number;
  failed: number;
  running: number;
  waiting: number;
  /** True when n8n said there were more rows than this read took. */
  truncated: boolean;
  lastExecutionAt: number | null;
  lastSuccessAt: number | null;
  needsIntervention: number;
};
export type AutomationView = { summary: AutomationSummary; workflows: WorkflowView[]; failures: FailureView[]; recent: (FailureView & { workflowActive: boolean })[] };

const when = (e: Execution) => e.stoppedAt ?? e.startedAt;

/**
 * Builds the centre's view. A workflow needs intervention when it is active and its latest run failed (a later success
 * clears it), or a run has waited over a day, or a run has been "running" over six hours. An inactive workflow's old
 * failure is shown in the history but does not ask for anything.
 */
export function buildAutomationView(workflows: Workflow[], executions: Execution[], now: number, flags: { truncated?: boolean } = {}): AutomationView {
  const names = new Map(workflows.map((w) => [w.id, w]));
  const byWorkflow = new Map<string, Execution[]>();
  for (const e of executions) byWorkflow.set(e.workflowId, [...(byWorkflow.get(e.workflowId) ?? []), e]);

  const views = workflows.map((w): WorkflowView => {
    const runs = (byWorkflow.get(w.id) ?? []).slice().sort((a, b) => b.startedAt - a.startedAt);
    const last = runs[0] ?? null;
    const failures = runs.filter((r) => FAILED.includes(r.status)).length;
    let intervention: string | null = null;
    if (w.active && last && FAILED.includes(last.status)) intervention = "Its latest run failed.";
    else if (runs.some((r) => r.status === "waiting" && now - r.startedAt > STUCK_WAITING_MS)) intervention = "A run has been waiting for over a day.";
    else if (runs.some((r) => r.status === "running" && now - r.startedAt > STUCK_RUNNING_MS)) intervention = "A run has been going for over six hours.";
    return { id: w.id, name: w.name, active: w.active, lastRunAt: last ? last.startedAt : null, lastStatus: last ? last.status : null, runs: runs.length, failures, needsIntervention: intervention !== null, intervention };
  });
  // Needs-attention first, then the most recently run.
  views.sort((a, b) => Number(b.needsIntervention) - Number(a.needsIntervention) || (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0) || a.name.localeCompare(b.name));

  const nameOf = (e: Execution) => names.get(e.workflowId)?.name ?? `workflow ${e.workflowId}`;
  const row = (e: Execution): FailureView & { workflowActive: boolean } => ({ executionId: e.id, workflowId: e.workflowId, workflowName: nameOf(e), status: e.status, at: when(e), workflowActive: names.get(e.workflowId)?.active ?? false });
  const sorted = executions.slice().sort((a, b) => when(b) - when(a));
  const count = (s: ExecutionStatus[]) => executions.filter((e) => s.includes(e.status)).length;
  const successes = executions.filter((e) => e.status === "success");
  return {
    summary: {
      workflows: workflows.length, active: workflows.filter((w) => w.active).length, executionsRead: executions.length,
      succeeded: count(["success"]), failed: count([...FAILED]), running: count(["running", "new"]), waiting: count(["waiting"]),
      truncated: Boolean(flags.truncated),
      lastExecutionAt: executions.length ? Math.max(...executions.map((e) => e.startedAt)) : null,
      lastSuccessAt: successes.length ? Math.max(...successes.map(when)) : null,
      needsIntervention: views.filter((v) => v.needsIntervention).length,
    },
    workflows: views,
    failures: sorted.filter((e) => FAILED.includes(e.status)).slice(0, 25).map(row),
    recent: sorted.slice(0, 25).map(row),
  };
}

/**
 * The request allowlist. The "read-only" label on an n8n API key is not trusted: whatever the key could do, this client
 * only ever sends GET to the two list paths below. It sends no scope probes: every other n8n list endpoint (users, variables,
 * tags, projects) returns data this app does not need, so none is requested. Anything else is refused in code before a connection is made: other methods, other
 * paths (so no `/executions/{id}/retry`, `/workflows/{id}/activate` or any `POST`), other hosts, execution data, and any
 * query parameter not listed.
 */
export const N8N_READ_PATHS = ["/api/v1/workflows", "/api/v1/executions"] as const;
/** No probe paths: there is no n8n endpoint that checks a key's scope without also returning unrelated data. */
export const N8N_PROBE_PATHS = [] as const;
export type N8nRequestCheck = { ok: true; url: URL; purpose: "read" | "probe" } | { ok: false; reason: string };

export function checkN8nRequest(baseUrl: string, method: string, target: string): N8nRequestCheck {
  if (method !== "GET") return { ok: false, reason: "only GET is allowed" };
  let base: URL;
  let url: URL;
  try { base = new URL(baseUrl); url = new URL(target); } catch { return { ok: false, reason: "invalid url" }; }
  if (url.origin !== base.origin) return { ok: false, reason: "not the configured n8n address" };
  if (url.username || url.password || url.hash) return { ok: false, reason: "credentials or fragment in url" };
  const prefix = base.pathname.replace(/\/+$/, "");
  if (!url.pathname.startsWith(`${prefix}/`)) return { ok: false, reason: "path is outside the configured n8n address" };
  const path = url.pathname.slice(prefix.length);
  const purpose = (N8N_READ_PATHS as readonly string[]).includes(path) ? "read" : (N8N_PROBE_PATHS as readonly string[]).includes(path) ? "probe" : null;
  if (!purpose) return { ok: false, reason: "path is not on the allowlist" };
  const seen = new Set<string>();
  for (const [key, value] of url.searchParams) {
    if (seen.has(key)) return { ok: false, reason: "repeated query parameter" };
    seen.add(key);
    if (key === "limit" && /^[1-9]\d{0,2}$/.test(value) && Number(value) <= 250) continue;
    if (purpose === "read" && key === "status" && (EXECUTION_STATUSES as readonly string[]).includes(value)) continue;
    if (purpose === "read" && key === "includeData" && value === "false") continue;
    return { ok: false, reason: `query parameter ${key} is not allowed` };
  }
  return { ok: true, url, purpose };
}

const join = (baseUrl: string, path: string, query: string) => `${baseUrl.replace(/\/+$/, "")}${path}?${query}`;
export const workflowsUrl = (baseUrl: string) => join(baseUrl, "/api/v1/workflows", "limit=250");
export const executionsUrl = (baseUrl: string) => join(baseUrl, "/api/v1/executions", "limit=100&includeData=false");
export const probeUrls = (baseUrl: string) => N8N_PROBE_PATHS.map((p) => ({ path: p, url: join(baseUrl, p, "limit=1") }));

/** The key's reach cannot be proved from outside. If a caller does hold answers from other endpoints: 200 means broader than needed; 401 or 403 is only "refused there"; 404 proves nothing (the endpoint may not exist). */
export type KeyScope = "narrow" | "broad" | "unknown";
/** What Mission Control reports when it cannot check: Unknown, with a manual step. */
export const KEY_SCOPE_UNCHECKED: { scope: KeyScope; reason: string } = { scope: "unknown", reason: "Mission Control does not check this key's scope, because no n8n endpoint can do that without returning unrelated data. Confirm in n8n that the key has only the workflow and execution read scopes (see docs/N8N.md)." };
export function keyScopeFrom(statuses: (number | null)[]): { scope: KeyScope; reason: string } {
  if (statuses.length === 0 || statuses.every((s) => s === null)) return { scope: "unknown", reason: "The key's reach could not be checked." };
  if (statuses.some((s) => s !== null && s >= 200 && s < 300)) return { scope: "broad", reason: "The key can also read other parts of n8n (tags, users, projects or variables). Make a key with only workflow and execution read scopes." };
  if (statuses.every((s) => s === 401 || s === 403)) return { scope: "narrow", reason: "The key is refused on other list endpoints. That does not prove it cannot write: confirm its scopes in n8n (see docs/N8N.md)." };
  return { scope: "unknown", reason: "The key's reach could not be fully checked." };
}
