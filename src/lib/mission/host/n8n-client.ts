import { existsSync, readFileSync, statSync } from "node:fs";
import type { RequestSpec, Result } from "../business/live/types.ts";
import { buildAutomationView, checkN8nRequest, executionsUrl, KEY_SCOPE_UNCHECKED, parseExecutions, parseWorkflows, workflowsUrl, type AutomationView, type KeyScope } from "../integrations/n8n.ts";
import type { CapabilityCheck, Evidence } from "../integrations/status.ts";
import { createFetcher, type Fetcher } from "./integration-http.ts";

/**
 * The server-side n8n client. Read only by construction, not by trust in the key's label:
 *  - every request passes `checkN8nRequest` (GET only, two list paths, listed query parameters) before any connection;
 *  - the API key is read on the server from a file or the environment, sent only in the `x-n8n-api-key` header to the
 *    configured address, and never logged, stored, returned or put in an error message;
 *  - answers are validated strictly; anything else is Degraded with a fixed, key-free reason.
 */
export type N8nConfig = { baseUrl: string; apiKeyFile?: string; apiKey?: string };
export type N8nKey = { ok: true; key: string } | { ok: false; reason: string };

export const N8N_TIMEOUT_MS = 5_000;
export const N8N_CACHE_MS = 30_000;
export const N8N_STALE_MS = 5 * 60_000;
const KEY_SHAPE = /^[\x21-\x7e]{8,512}$/;

/** Reads the key, preferring the file. File mode is checked on POSIX; the key never appears in a reason. */
export function readN8nKey(config: N8nConfig): N8nKey {
  if (config.apiKeyFile) {
    const file = config.apiKeyFile;
    if (!existsSync(file)) return { ok: false, reason: "the API key file is missing" };
    const st = statSync(file);
    if (!st.isFile()) return { ok: false, reason: "the API key path is not a file" };
    if (process.platform !== "win32" && (st.mode & 0o077) !== 0) return { ok: false, reason: "the API key file can be read by other accounts" };
    if (st.size > 4096) return { ok: false, reason: "the API key file is too large" };
    const text = readFileSync(file, "utf8").trim();
    return KEY_SHAPE.test(text) ? { ok: true, key: text } : { ok: false, reason: "the API key file does not hold a key" };
  }
  if (config.apiKey !== undefined) return KEY_SHAPE.test(config.apiKey.trim()) ? { ok: true, key: config.apiKey.trim() } : { ok: false, reason: "the API key in the environment is not a usable key" };
  return { ok: false, reason: "no API key is set" };
}

const failureText = (r: Extract<Result, { ok: false }>): string => {
  if (r.status === 401 || r.status === 403) return "n8n refused the API key";
  switch (r.code) {
    case "timeout": return "n8n did not answer in time";
    case "unreachable": return "n8n could not be reached";
    case "target_refused": return "the n8n address is not allowed";
    case "refused_redirect": return "n8n redirected the request, which is refused";
    case "too_large": return "n8n's answer was too large";
    case "bad_content_type": return "n8n did not answer with JSON";
    case "cancelled": return "the check was cancelled";
    default: return "n8n sent an answer that could not be used";
  }
};

export type N8nReading = {
  configured: boolean;
  /** Evidence for the status model. Real provenance: only requests to the configured n8n feed it. */
  evidence: Evidence;
  /** Present only when the latest read fully succeeded. */
  view: AutomationView | null;
  keyScope: { scope: KeyScope; reason: string } | null;
  /** When the data in `view` was read. */
  readAt: number | null;
  /** The last time a full read worked, kept for history even when the credential has since gone. Never used for the status. */
  lastSuccessAt: number | null;
  /** Why it is not working, without any secret. */
  failure: string | null;
  address: string | null;
};

export function createN8nClient(config: N8nConfig | null, options: { fetcher?: Fetcher; clock?: () => number; cacheMs?: number } = {}) {
  const clock = options.clock ?? Date.now;
  const cacheMs = options.cacheMs ?? N8N_CACHE_MS;
  const fetcher: Fetcher = options.fetcher ?? createFetcher({ vendorHosts: [], timeoutMs: N8N_TIMEOUT_MS, maxBytes: 1024 * 1024 });
  const state = {
    attemptAt: null as number | null, attemptOk: null as boolean | null, contactAt: null as number | null,
    workflows: { ok: null, at: null } as { ok: boolean | null; at: number | null }, executions: { ok: null, at: null } as { ok: boolean | null; at: number | null },
    view: null as AutomationView | null, readAt: null as number | null, failure: null as string | null,
    /** Why no request was sent (an unusable credential). A request that was never sent is not a failed check. */
    blocked: null as string | null,
    /** The last time a full read worked. History only: it never feeds the status. */
    lastSuccessAt: null as number | null,
  };
  let inFlight: Promise<void> | null = null;

  /** Every outbound request goes through here. Refused requests never reach the network. */
  async function guarded(base: string, key: string, spec: RequestSpec): Promise<Result> {
    const check = checkN8nRequest(base, spec.method, spec.url);
    if (!check.ok) return { ok: false, status: null, code: "target_refused", ms: 0 };
    return fetcher({ id: spec.id, method: "GET", url: check.url.toString(), rule: "owner_service" }, { "x-n8n-api-key": key });
  }

  async function refresh(): Promise<void> {
    const base = config!.baseUrl;
    const now = clock();
    const key = readN8nKey(config!);
    // No request reaches n8n without a usable key, so nothing is recorded as an attempt: the service stays "configured but unverified", not degraded.
    if (!key.ok) {
      // Losing the credential invalidates every piece of health evidence: nothing about the service is known now. The last success time is kept apart, for history only.
      state.blocked = key.reason; state.view = null; state.attemptAt = null; state.attemptOk = null; state.contactAt = null; state.readAt = null; state.failure = null;
      state.workflows = { ok: null, at: null }; state.executions = { ok: null, at: null };
      return;
    }
    state.blocked = null;
    state.attemptAt = now;
    const w = await guarded(base, key.key, { id: "workflows", method: "GET", url: workflowsUrl(base), rule: "owner_service" });
    const e = await guarded(base, key.key, { id: "executions", method: "GET", url: executionsUrl(base), rule: "owner_service" });
    const at = clock();
    const wp = w.ok ? parseWorkflows(w.json) : null;
    const ep = e.ok ? parseExecutions(e.json) : null;
    state.workflows = { ok: Boolean(wp?.ok), at: wp?.ok ? at : state.workflows.at };
    state.executions = { ok: Boolean(ep?.ok), at: ep?.ok ? at : state.executions.at };
    if (wp?.ok || ep?.ok) state.contactAt = at;
    const reasons: string[] = [];
    if (!w.ok) reasons.push(failureText(w)); else if (wp && !wp.ok) reasons.push(wp.error);
    if (!e.ok) { const t = failureText(e); if (!reasons.includes(t)) reasons.push(t); } else if (ep && !ep.ok) reasons.push(ep.error);
    if (wp?.ok && ep?.ok) {
      state.attemptOk = true; state.failure = null; state.readAt = at; state.lastSuccessAt = at;
      state.view = buildAutomationView(wp.rows, ep.rows, at, { truncated: wp.more || ep.more });
    } else {
      state.attemptOk = false; state.failure = reasons.join("; "); state.view = null;
    }
      }

  const reading = (now: number): N8nReading => {
    const checks: CapabilityCheck[] = [
      { id: "workflows", label: "read workflows", ok: state.workflows.ok, at: state.workflows.at },
      { id: "executions", label: "read executions", ok: state.executions.ok, at: state.executions.at },
    ];
    void now;
    return {
      configured: config !== null,
      evidence: {
        configured: config !== null, provenance: config ? "real" : "none", lastAttemptAt: state.attemptAt, lastAttemptOk: state.attemptOk,
        lastContactAt: state.contactAt, lastWorkingAt: null, checks, failureReason: state.failure, notCheckedBecause: state.blocked, problem: null, staleAfterMs: N8N_STALE_MS,
      },
      view: state.attemptOk ? state.view : null, keyScope: config ? KEY_SCOPE_UNCHECKED : null, readAt: state.readAt, lastSuccessAt: state.lastSuccessAt, failure: state.failure, address: config ? new URL(config.baseUrl).origin : null,
    };
  };

  return {
    configured: () => config !== null,
    /** Reads n8n when the last read is older than the cache window; one read at a time. Never throws. */
    async read(): Promise<N8nReading> {
      if (!config) return reading(clock());
      const now = clock();
      if (state.attemptAt === null || now - state.attemptAt >= cacheMs) {
        inFlight ??= refresh().catch(() => { state.attemptOk = false; state.failure = "n8n could not be read"; state.view = null; }).finally(() => { inFlight = null; });
        await inFlight;
      } else if (inFlight) await inFlight;
      return reading(clock());
    },
  };
}
export type N8nClient = ReturnType<typeof createN8nClient>;
