import type { z } from "zod";
import {
  claimResponse, enrolResponse, heartbeatResponse, startResponse, writeResponse,
  type checkpointRequest, type claimRequest, type completeRequest, type failRequest, type heartbeatRequest, type logAppend, type startRequest,
} from "../../src/lib/mission/workers/protocol.ts";
import { askAnswerResponse, askClaimResponse, type askAnswerRequest, type askClaimRequest } from "../../src/lib/mission/workers/ask-protocol.ts";
import { checkServerUrl } from "./config.ts";

/** A refusal from Mission Control. `leaseLost` means this job may no longer publish anything. */
export class ServerError extends Error {
  status: number;
  code: string;
  /** Leases Mission Control says were cancelled or stopped, sent with a rate-limited reply. */
  cancel: string[];
  constructor(status: number, code: string, cancel: string[] = []) {
    super(`server refused (${status} ${code})`);
    this.status = status;
    this.code = code;
    this.cancel = cancel;
  }
  get leaseLost(): boolean { return this.status === 409; }
  get unauthorised(): boolean { return this.status === 401; }
}

export type Client = ReturnType<typeof createClient>;

/** Talks to Mission Control's worker routes. Every response is validated before it is used. */
export function createClient(server: string, credentials: { workerId: string; secret: string } | null, options: { timeoutMs?: number } = {}) {
  const problem = checkServerUrl(server);
  if (problem) throw new Error(problem);
  const base = `${server.replace(/\/+$/, "")}/api/v1/workers/`;
  async function call<T extends z.ZodType>(path: string, body: unknown, schema: T, signal?: AbortSignal): Promise<z.infer<T>> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (credentials) headers.authorization = `Bearer ${credentials.workerId}.${credentials.secret}`;
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 20_000);
    const response = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const text = await response.text();
    if (!response.ok) {
      let code = "error";
      let cancel: string[] = [];
      try {
        const parsed = JSON.parse(text) as { error?: unknown; cancel?: unknown };
        code = String(parsed.error ?? "error").slice(0, 40);
        if (response.status === 429 && Array.isArray(parsed.cancel)) cancel = parsed.cancel.filter((x): x is string => typeof x === "string" && /^ls-[0-9a-f]{20}$/.test(x)).slice(0, 8);
      } catch { /* not JSON */ }
      throw new ServerError(response.status, code, cancel);
    }
    return schema.parse(JSON.parse(text));
  }
  return {
    enrol: (token: string, name: string) => call("enrol", { token, name }, enrolResponse),
    heartbeat: (body: z.infer<typeof heartbeatRequest>) => call("heartbeat", body, heartbeatResponse),
    claim: (body: z.infer<typeof claimRequest>) => call("claim", body, claimResponse),
    /** Confirms, immediately before a tool is launched, that the job may still start. A refusal is a ServerError with status 409. */
    start: (body: z.infer<typeof startRequest>) => call("jobs/start", body, startResponse),
    log: (body: z.infer<typeof logAppend>) => call("jobs/log", body, writeResponse),
    checkpoint: (body: z.infer<typeof checkpointRequest>) => call("jobs/checkpoint", body, writeResponse),
    complete: (body: z.infer<typeof completeRequest>) => call("jobs/complete", body, writeResponse),
    fail: (body: z.infer<typeof failRequest>) => call("jobs/fail", body, writeResponse),
    /** Ozo Ask: the next tool-less question for one of these AIs, or null. */
    askClaim: (body: z.infer<typeof askClaimRequest>) => call("ask/claim", body, askClaimResponse),
    askAnswer: (body: z.infer<typeof askAnswerRequest>) => call("ask/answer", body, askAnswerResponse),
  };
}
