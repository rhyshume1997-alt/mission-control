import type { DatabaseSync } from "node:sqlite";
import { ZodError, z } from "zod";
import { writeAudit, type SessionUser } from "./auth.ts";
import { BusinessError, createBusinessStore, integrationInput } from "./business-store.ts";
import { adapterById, adapters, forbiddenActions, isForbidden, planRead } from "../business/adapters.ts";
import { classify, transferDecision } from "../business/separation.ts";
import { createBusinessLive, confirmationFor } from "./business-live.ts";
import type { Fetcher } from "./integration-http.ts";

type Context = {
  request: Request;
  path: string;
  json: (body: unknown, status?: number) => Response;
  read: () => Promise<Record<string, unknown>>;
  operator: () => SessionUser | null;
  moduleEnabled: () => boolean;
};

/**
 * Business workspaces. There is no network client in this module: nothing it does can contact an external service.
 * Reads return labelled fixtures, and every outward action is refused and audited.
 */
export type BusinessHandle = ((ctx: Context) => Promise<Response>) & { live: ReturnType<typeof createBusinessLive> };
export function createBusiness(db: DatabaseSync, options: { clock?: () => number; live?: boolean; secretsDir?: string; fetcher?: Fetcher } = {}) {
  const store = createBusinessStore(db, options.clock ?? Date.now);
  const live = createBusinessLive(db, store, { live: options.live === true, secretsDir: options.secretsDir ?? "/nonexistent/integration-secrets", fetcher: options.fetcher, clock: options.clock });
  const handle = async function handle(ctx: Context): Promise<Response> {
    const { request, json } = ctx;
    const route = ctx.path.slice("/api/v1/business/".length);
    const user = ctx.operator();
    if (!user) return json({ error: "not_found" }, 404);
    try {
      if (route === "state" && request.method === "GET") {
        return json({
          moduleEnabled: ctx.moduleEnabled(),
          network: "Fixture feeds never contact anything. Live reads happen only for an integration you have connected and approved, with the host live switch on.",
          forbiddenActions,
          adapters: adapters.map((a) => ({ id: a.id, label: a.label, api: a.api, auth: a.auth, scopes: a.scopes, feeds: a.feeds, read: a.read })),
          liveFlag: options.live === true,
          workspaces: store.workspaces().map((w) => ({ ...w, integrations: store.integrations(w.id), live: live.status(w.id) })),
          audit: store.auditTrail(),
        });
      }
      const dataMatch = /^workspaces\/([a-z][a-z0-9-]{1,31})\/data$/.exec(route);
      if (dataMatch && request.method === "GET") {
        const merged = live.overlay(dataMatch[1]!, store.data(dataMatch[1]!));
        const sources = new Set(Object.values(merged.feeds).map((f) => f?.source));
        return json({ workspace: dataMatch[1], ...merged, label: sources.has("live") ? "Contains live read-only data from approved integrations. Fixture feeds are labelled." : "Fixture data. Not from any real account." });
      }
      if (!ctx.moduleEnabled()) return json({ error: "module_disabled" }, 409);
      const body = await ctx.read();
      if (ctx.operator()?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
      const m = request.method;
      if (route === "workspaces" && m === "POST") {
        const parsed = z.strictObject({ id: z.string(), name: z.string() }).parse(body);
        store.createWorkspace(user, parsed.id, parsed.name);
        return json({ ok: true }, 201);
      }
      const named = /^workspaces\/([a-z][a-z0-9-]{1,31})$/.exec(route);
      if (named && m === "PUT") { store.renameWorkspace(user, named[1]!, z.strictObject({ name: z.string() }).parse(body).name); return json({ ok: true }); }
      const integ = /^workspaces\/([a-z][a-z0-9-]{1,31})\/integrations\/([a-z0-9_]{2,32})$/.exec(route);
      if (integ && m === "PUT") { store.setIntegration(user, integ[1]!, integ[2]!, integrationInput.parse(body)); return json({ ok: true }); }
      const liveRoute = /^workspaces\/([a-z][a-z0-9-]{1,31})\/live\/([a-z0-9_]{2,32})\/(connect|approve|refresh|disconnect)$/.exec(route);
      if (liveRoute && m === "POST") {
        const [, ws, adapter, verb] = liveRoute as unknown as [string, string, string, string];
        if (verb === "connect") { live.connect(user, ws, adapter, body.config); return json({ ok: true, approved: false }); }
        if (verb === "approve") { live.approve(user, ws, adapter, String(body.confirm ?? "")); return json({ ok: true }); }
        if (verb === "disconnect") { live.disconnect(user, ws, adapter); return json({ ok: true }); }
        return json(await live.refresh(user, ws, adapter));
      }
      const action = /^workspaces\/([a-z][a-z0-9-]{1,31})\/actions$/.exec(route);
      if (action && m === "POST") {
        const ws = action[1]!;
        if (!store.workspace(ws)) return json({ error: "not_found" }, 404);
        const parsed = z.strictObject({ adapter: z.string().max(40), action: z.string().max(40) }).parse(body);
        if (!adapterById.has(parsed.adapter)) return json({ error: "unknown_adapter" }, 404);
        // A write or outward action is refused whether or not the integration is enabled, and is always recorded.
        if (isForbidden(parsed.action)) {
          store.audit(ws, parsed.adapter, user.email, parsed.action, "refused", "not permitted in this release");
          return json({ executed: false, error: "not_permitted_in_this_release" }, 403);
        }
        if (parsed.action !== "read") return json({ error: "invalid" }, 400);
        const enabled = store.integrations(ws).find((i) => i.adapter === parsed.adapter)?.enabled === true;
        store.audit(ws, parsed.adapter, user.email, "read plan", enabled ? "planned" : "refused", enabled ? "dry run, nothing sent" : "integration not enabled");
        if (!enabled) return json({ executed: false, error: "integration_disabled" }, 403);
        return json({ executed: false, dryRun: true, plan: planRead(parsed.adapter) });
      }
      if (route === "transfer" && m === "POST") {
        const parsed = z.strictObject({ kind: z.string().max(40), from: z.string().max(32), to: z.string().max(32), confirm: z.string().max(200).optional() }).parse(body);
        if (!store.workspace(parsed.from) || !store.workspace(parsed.to)) return json({ error: "not_found" }, 404);
        const decision = transferDecision(parsed.kind, parsed.from, parsed.to, parsed.confirm);
        store.audit(parsed.from, "-", user.email, "transfer decision", decision.allowed ? "approved" : "refused", `${classify(parsed.kind)} to ${parsed.to}`);
        writeAudit(db, user.email, `Business transfer ${decision.allowed ? "approved" : "refused"}`, `${parsed.kind} ${parsed.from} to ${parsed.to}`);
        // The decision is advisory for any future export. This release moves no data.
        return json({ ...decision, moved: false }, decision.allowed ? 200 : 403);
      }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof BusinessError) return json({ error: error.message }, error.status);
      if (error instanceof ZodError) return json({ error: "invalid" }, 400);
      return json({ error: "internal" }, 500);
    }
  };
  return Object.assign(handle, { live }) as BusinessHandle;
}
export type BusinessHandler = ReturnType<typeof createBusiness>;
