import { z } from "zod";
import type { SessionUser } from "./auth.ts";
import { WorkerError, type WorkerStore } from "./worker-store.ts";
import {
  checkpointRequest, claimRequest, completeRequest, enrolRequest, failRequest, heartbeatRequest, logAppend, startRequest, workerIdSchema, workerLimits,
} from "../workers/protocol.ts";
import { askAnswerRequest, askClaimRequest } from "../workers/ask-protocol.ts";
import type { OzoAskStore } from "./ozo-ask-store.ts";

/**
 * HTTP routes under /api/v1/workers/. Two audiences:
 * - the desktop worker, authenticated with `authorization: Bearer <workerId>.<secret>` (no session cookie, no CSRF token,
 *   so the main router must let these paths through its session and CSRF checks, as it does for collector telemetry);
 * - the owner, through the normal operator session.
 */
export type WorkerRouteContext = {
  request: Request;
  path: string;
  json: (body: unknown, status?: number) => Response;
  operator: () => SessionUser | null;
};

export const workerPathPrefix = "/api/v1/workers/";
/** Paths that authenticate with a worker credential instead of a session. The main router exempts exactly these from CSRF. */
export const workerAuthPaths = ["enrol", "heartbeat", "claim", "jobs/start", "jobs/log", "jobs/checkpoint", "jobs/complete", "jobs/fail", "ask/claim", "ask/answer"].map((p) => `${workerPathPrefix}${p}`);

/** Reads at most `limit` bytes; anything larger is refused without buffering the rest. */
export async function readBounded(request: Request, limit: number): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > limit) throw new WorkerError(413, "too_large");
  if (!request.body) throw new WorkerError(400, "invalid_body");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new WorkerError(413, "too_large");
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new WorkerError(400, "invalid_body");
  }
}

/** `ask`: Ozo Ask's queue (tool-less questions). A host without it answers the Ask routes with nothing to do. */
export function createWorkerRouter(store: WorkerStore, hooks: { refused?: () => void; ask?: () => OzoAskStore | null } = {}) {
  async function body<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
    const parsed = schema.safeParse(await readBounded(request, workerLimits.bodyBytes));
    if (!parsed.success) throw new WorkerError(400, "invalid_body");
    return parsed.data;
  }

  async function workerRoute(ctx: WorkerRouteContext, route: string): Promise<Response> {
    const { request, json } = ctx;
    if (route === "enrol") {
      const input = await body(request, enrolRequest);
      return json(store.enrol(input.token, input.name), 201);
    }
    const worker = store.authenticate(request.headers.get("authorization"));
    if (!worker) {
      // Counted for Sys (a revoked or wrong worker credential still in use). The credential itself is never kept.
      if (request.headers.get("authorization")) hooks.refused?.();
      return json({ error: "unauthorised" }, 401);
    }
    // Heartbeats, start checks and everything else each have their own allowance. Whatever is refused, the refusal names
    // any of this worker's jobs that were cancelled or stopped, under a fourth allowance that no other traffic uses, so
    // no amount of logging, heartbeats or start checks can delay a cancel.
    const kind = route === "heartbeat" ? "heartbeat" : route === "jobs/start" ? "start" : "general";
    if (!store.allow(worker.id, kind)) {
      const cancel = store.allow(worker.id, "cancel") ? store.pendingCancels(worker.id) : [];
      return new Response(JSON.stringify({ error: "rate_limited", cancel }), { status: 429, headers: { "content-type": "application/json", "retry-after": "30" } });
    }
    if (route === "heartbeat") return json(store.heartbeat(worker, await body(request, heartbeatRequest)));
    if (route === "claim") return json(store.claim(worker, await body(request, claimRequest)));
    if (route === "jobs/start") return json(store.start(worker, await body(request, startRequest)));
    if (route === "jobs/log") return json(store.appendLog(worker, await body(request, logAppend)));
    if (route === "jobs/checkpoint") return json(store.checkpoint(worker, await body(request, checkpointRequest)));
    if (route === "jobs/complete") return json(store.complete(worker, await body(request, completeRequest)));
    if (route === "jobs/fail") return json(store.fail(worker, await body(request, failRequest)));
    // Ozo Ask: a revoked worker never gets here (authenticate above), and a stopped host hands out nothing (the store checks the global stop).
    if (route === "ask/claim") { const input = await body(request, askClaimRequest); return json({ item: hooks.ask?.()?.claim(worker.id, input.tools) ?? null }); }
    if (route === "ask/answer") { const input = await body(request, askAnswerRequest); return json({ ok: hooks.ask?.()?.answer(worker.id, input) ?? false }); }
    return json({ error: "not_found" }, 404);
  }

  async function ownerRoute(ctx: WorkerRouteContext, route: string): Promise<Response> {
    const { request, json } = ctx;
    const user = ctx.operator();
    if (!user) return json({ error: "not_found" }, 404);
    const method = request.method;
    if (route === "" && method === "GET") return json({ workers: store.list() });
    const logs = /^jobs\/(t-[a-z0-9-]{1,40})\/logs$/.exec(route);
    if (logs && method === "GET") {
      const raw = new URL(request.url).searchParams.get("attempt");
      const attempt = raw === null ? null : z.coerce.number().int().min(1).max(10).safeParse(raw);
      if (attempt !== null && !attempt.success) return json({ error: "invalid_attempt" }, 400);
      return json({ taskId: logs[1], lines: store.logs(logs[1]!, attempt === null ? null : attempt.data) });
    }
    if (user.preview) return json({ error: "preview" }, 403);
    if (route === "enrolment" && method === "POST") return json(store.createEnrolment(user.email), 201);
    const revoke = /^([^/]+)\/revoke$/.exec(route);
    if (revoke && method === "POST") {
      if (!workerIdSchema.safeParse(revoke[1]).success) return json({ error: "not_found" }, 404);
      return store.revoke(revoke[1]!, user.email) ? json({ ok: true }) : json({ error: "not_found" }, 404);
    }
    return json({ error: "not_found" }, 404);
  }

  return {
    async handle(ctx: WorkerRouteContext): Promise<Response> {
      const route = ctx.path.startsWith(workerPathPrefix) ? ctx.path.slice(workerPathPrefix.length) : ctx.path === "/api/v1/workers" ? "" : null;
      if (route === null) return ctx.json({ error: "not_found" }, 404);
      try {
        if (ctx.request.method === "POST" && workerAuthPaths.includes(ctx.path)) return await workerRoute(ctx, route);
        return await ownerRoute(ctx, route);
      } catch (error) {
        if (error instanceof WorkerError) {
          if (error.status === 429) return new Response(JSON.stringify({ error: error.code }), { status: 429, headers: { "content-type": "application/json", "retry-after": "30" } });
          return ctx.json({ error: error.code }, error.status);
        }
        throw error;
      }
    },
    /** For a host timer: expire leases even when no worker is calling in. */
    sweep: () => store.sweep(),
  };
}
