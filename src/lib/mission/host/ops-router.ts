import { z } from "zod";
import type { SessionUser } from "./auth.ts";
import { OpsError, type OpsStore } from "./ops-store.ts";
import { readBounded } from "./worker-router.ts";
import { WorkerError } from "./worker-store.ts";
import { opIds, opsClaimRequest, opsCompleteRequest, opsEnrolRequest, opsFailRequest, opsLimits, opsStartRequest, opsWorkerIdSchema, readOnlyOps } from "../ops/protocol.ts";

/**
 * HTTP routes for Qwen Ops tasks, under /api/v1/ops/. Two audiences:
 * - the ops worker, under /api/v1/ops/worker/, authenticated with its own `Bearer ow-<id>.<secret>` credential (no session
 *   cookie and no CSRF token, so the main router exempts exactly `opsWorkerAuthPaths`);
 * - the owner, through the normal operator session: tasks, approvals, cancels, enrolment and revocation.
 */
export type OpsRouteContext = {
  request: Request;
  path: string;
  json: (body: unknown, status?: number) => Response;
  operator: () => SessionUser | null;
};

export const opsPathPrefix = "/api/v1/ops/";
export const opsWorkerAuthPaths = ["enrol", "claim", "tasks/start", "tasks/complete", "tasks/fail"].map((p) => `${opsPathPrefix}worker/${p}`);
const TASK_ID = /^ot-[a-f0-9]{12}$/;

export function createOpsRouter(store: OpsStore) {
  async function body<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
    let raw: unknown;
    try { raw = await readBounded(request, opsLimits.bodyBytes); } catch (e) { throw e instanceof WorkerError ? new OpsError(e.status, e.code) : e; }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new OpsError(400, "invalid_body");
    return parsed.data;
  }

  async function workerRoute(ctx: OpsRouteContext, route: string): Promise<Response> {
    const { request, json } = ctx;
    if (route === "enrol") {
      const input = await body(request, opsEnrolRequest);
      return json(store.enrol(input.token, input.name), 201);
    }
    const worker = store.authenticate(request.headers.get("authorization"));
    if (!worker) return json({ error: "unauthorised" }, 401);
    if (!store.allow(worker.id)) return new Response(JSON.stringify({ error: "rate_limited" }), { status: 429, headers: { "content-type": "application/json", "retry-after": "30" } });
    if (route === "claim") return json(store.claim(worker, await body(request, opsClaimRequest)));
    if (route === "tasks/start") return json(store.start(worker, await body(request, opsStartRequest)));
    if (route === "tasks/complete") return json(store.complete(worker, await body(request, opsCompleteRequest)));
    if (route === "tasks/fail") return json(store.fail(worker, await body(request, opsFailRequest)));
    return json({ error: "not_found" }, 404);
  }

  async function ownerRoute(ctx: OpsRouteContext, route: string): Promise<Response> {
    const { request, json } = ctx;
    const user = ctx.operator();
    if (!user) return json({ error: "not_found" }, 404);
    const m = request.method;
    if (route === "" && m === "GET") return json({ tasks: store.tasks(), workers: store.workers(), operations: opIds, readOnly: readOnlyOps });
    if (user.preview) return json({ error: "preview" }, 403);
    if (route === "tasks" && m === "POST") return json(store.createTask("owner", user.email, await body(request, z.unknown())), 201);
    const action = /^tasks\/([^/]+)\/(approve|cancel)$/.exec(route);
    if (action && m === "POST") {
      if (!TASK_ID.test(action[1]!)) return json({ error: "not_found" }, 404);
      return json(action[2] === "approve" ? store.approve(user.email, action[1]!) : store.cancel(user.email, action[1]!));
    }
    if (route === "enrolment" && m === "POST") return json(store.createEnrolment(user.email), 201);
    const revoke = /^workers\/([^/]+)\/revoke$/.exec(route);
    if (revoke && m === "POST") {
      if (!opsWorkerIdSchema.safeParse(revoke[1]).success) return json({ error: "not_found" }, 404);
      return store.revoke(user.email, revoke[1]!) ? json({ ok: true }) : json({ error: "not_found" }, 404);
    }
    return json({ error: "not_found" }, 404);
  }

  return {
    sweep: () => store.sweep(),
    async handle(ctx: OpsRouteContext): Promise<Response> {
      const route = ctx.path.startsWith(opsPathPrefix) ? ctx.path.slice(opsPathPrefix.length) : ctx.path === "/api/v1/ops" ? "" : null;
      if (route === null) return ctx.json({ error: "not_found" }, 404);
      try {
        if (ctx.request.method === "POST" && opsWorkerAuthPaths.includes(ctx.path)) return await workerRoute(ctx, route.slice("worker/".length));
        if (route.startsWith("worker/")) return ctx.json({ error: "not_found" }, 404);
        return await ownerRoute(ctx, route);
      } catch (error) {
        if (error instanceof OpsError) {
          if (error.status === 429) return new Response(JSON.stringify({ error: error.code }), { status: 429, headers: { "content-type": "application/json", "retry-after": "30" } });
          return ctx.json({ error: error.code }, error.status);
        }
        throw error;
      }
    },
  };
}
