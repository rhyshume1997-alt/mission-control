import type { DatabaseSync } from "node:sqlite";
import { ZodError } from "zod";
import { RuntimeError, actionRequest, destructive, gateFor, gatesSchema, runtimeConfig, type ActionRequest } from "../ai/contracts.ts";
import { ollamaPlans, ollamaSnapshot, parsePerf, type PlannedRequest, type Transport } from "../ai/ollama.ts";
import { writeAudit, type SessionUser } from "./auth.ts";
import { AiError, createAiStore } from "./ai-store.ts";
import { createPrivateTransport } from "./ai-transport.ts";

export type AiOptions = {
  /** Host flags. Both default to false and are forced false in preview and simulation. */
  runtimeLive: boolean;
  actionsLive: boolean;
  /** Test hook: supplies a transport (a local test double) instead of the private network transport. */
  transport?: (endpoint: string, timeoutMs: number) => Transport;
  clock?: () => number;
};
type Context = {
  request: Request;
  path: string;
  json: (body: unknown, status?: number) => Response;
  read: () => Promise<Record<string, unknown>>;
  operator: () => SessionUser | null;
  moduleEnabled: () => boolean;
};

const timeouts: Record<ActionRequest["action"], number> = { probe: 3000, load: 60_000, unload: 15_000, pull: 600_000, delete: 30_000, infer: 120_000 };

function plan(req: ActionRequest): PlannedRequest {
  switch (req.action) {
    case "probe": return { method: "GET", path: "/api/tags", summary: "Read version, installed models and loaded models" };
    case "load": return ollamaPlans.load(req.model, req.keepAlive);
    case "unload": return ollamaPlans.unload(req.model);
    case "pull": return ollamaPlans.pull(req.model);
    case "delete": return ollamaPlans.delete(req.model);
    case "infer": return ollamaPlans.infer(req.model, req.prompt, req.contextTokens);
  }
}

export function createAi(db: DatabaseSync, options: AiOptions) {
  const clock = options.clock ?? Date.now;
  const store = createAiStore(db, clock);
  const make = options.transport ?? ((endpoint: string, timeoutMs: number) => createPrivateTransport(endpoint, { timeoutMs }));

  const audit = (user: SessionUser, req: ActionRequest, outcome: string) =>
    writeAudit(db, user.email, `AI action ${outcome}`, `${req.action} ${req.runtime}${"model" in req ? ` ${req.model}` : ""}${req.action === "infer" ? ` prompt_chars=${req.prompt.length}` : ""}`);

  async function run(user: SessionUser, req: ActionRequest, json: Context["json"]): Promise<Response> {
    const config = store.runtime(req.runtime);
    if (!config) return json({ error: "not_found" }, 404);
    if (!config.enabled) return json({ error: "runtime_disabled" }, 409);
    const gate = gateFor[req.action];
    if (!store.gates()[gate]) {
      audit(user, req, "refused (gate closed)");
      return json({ error: "gate_closed", gate }, 403);
    }
    const planned = plan(req);
    if ((req.action === "pull" || req.action === "delete") && destructive.has(req.action) && req.confirm !== req.model) {
      audit(user, req, "refused (confirmation missing)");
      return json({ error: "confirmation_required", expected: "Type the exact model name to confirm.", plan: planned }, 400);
    }
    const live = req.action === "probe" ? options.runtimeLive : options.runtimeLive && options.actionsLive;
    if (!live) {
      audit(user, req, "planned (dry run)");
      return json({ executed: false, dryRun: true, reason: "Host live flag is off. Nothing was sent.", plan: planned });
    }
    audit(user, req, "executing");
    const transport = make(config.endpoint, timeouts[req.action]);
    try {
      if (req.action === "probe") {
        const snapshot = await ollamaSnapshot(config.id, transport, clock(), "runtime");
        const { events } = store.ingest(snapshot);
        audit(user, req, `completed (${snapshot.status})`);
        return json({ executed: true, status: snapshot.status, models: snapshot.models.length, loaded: snapshot.loaded.length, events });
      }
      const result = await transport.request(planned.method, planned.path, planned.body);
      let measured = null;
      if (req.action === "infer") {
        const perf = parsePerf(config.id, req.model, clock(), result);
        if (perf) {
          store.recordPerf(perf);
          measured = { evalTokens: perf.evalTokens, evalNs: perf.evalNs };
        }
      }
      audit(user, req, "completed");
      // The runtime's own body is untrusted and is not echoed back.
      return json({ executed: true, measured });
    } catch (error) {
      const code = error instanceof RuntimeError ? error.code : "unreachable";
      audit(user, req, `failed (${code})`);
      return json({ executed: false, error: code }, 502);
    }
  }

  return async function handle(ctx: Context): Promise<Response> {
    const { request, json } = ctx;
    const route = ctx.path.slice("/api/v1/ai/".length);
    const user = ctx.operator();
    if (!user) return json({ error: "not_found" }, 404);
    try {
      if (route === "state" && request.method === "GET") {
        const now = clock();
        return json({
          now,
          moduleEnabled: ctx.moduleEnabled(),
          flags: { runtimeLive: options.runtimeLive, actionsLive: options.runtimeLive && options.actionsLive },
          gates: store.gates(),
          runtimes: store.runtimes().map((config) => ({ config, snapshot: store.latest(config.id) })),
          events: store.events(),
          perf: store.perf(),
        });
      }
      // Every change below needs the module to be on. Retained history above stays readable.
      if (!ctx.moduleEnabled()) return json({ error: "module_disabled" }, 409);
      const body = request.method === "DELETE" ? {} : await ctx.read();
      if (ctx.operator()?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
      const named = /^runtimes\/([a-z0-9][a-z0-9-]{0,31})$/.exec(route);
      if (named && request.method === "PUT") {
        if (body.id !== named[1]) return json({ error: "invalid" }, 400);
        return json(store.configure(user, runtimeConfig.parse(body)));
      }
      if (named && request.method === "DELETE") {
        store.remove(user, named[1]!);
        return json({ ok: true });
      }
      if (route === "gates" && request.method === "PUT") {
        store.setGates(user, gatesSchema.parse(body));
        return json(store.gates());
      }
      if (route === "actions" && request.method === "POST") return await run(user, actionRequest.parse(body), json);
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof AiError) return json({ error: error.message }, error.status);
      if (error instanceof ZodError) return json({ error: "invalid" }, 400);
      return json({ error: "internal" }, 500);
    }
  };
}
export type AiHandler = ReturnType<typeof createAi>;
