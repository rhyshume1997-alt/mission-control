import type { DatabaseSync } from "node:sqlite";
import { ZodError, z } from "zod";
import type { SessionUser } from "./auth.ts";
import type { SysMonitoringView } from "../sys/monitoring.ts";
import { siteUptime } from "../growth/uptime.ts";
import { monthlyReportHtml } from "../growth/report.ts";
import { checkSubject, researchBrief, researchKinds, researchTemplate } from "../growth/research.ts";
import type { createAgents } from "./agents-router.ts";
import { GrowthError, createGrowthStore, type CredentialAuth } from "./growth-store.ts";
import { enquiryUpdate, intakeBody } from "../growth/enquiry.ts";

type Context = {
  request: Request;
  path: string;
  json: (body: unknown, status?: number) => Response;
  read: () => Promise<Record<string, unknown>>;
  operator: () => SessionUser | null;
  moduleEnabled: () => boolean;
};

export const growthPathPrefix = "/api/v1/growth/";
/** Paths that authenticate with a Growth Studio credential (bearer) instead of a session. The main router exempts exactly these from the CSRF header. */
export const growthCredentialPaths = ["intake", "runner/claim", "runner/complete", "runner/fail"].map((p) => `${growthPathPrefix}${p}`);

const ws = "([a-z][a-z0-9-]{1,31})";
const text = (max: number, min = 0) => z.string().max(max * 2).transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, " ").trim()).pipe(z.string().min(min).max(max));
const clientInput = z.strictObject({ name: text(120, 2), website: text(200).default(""), notes: text(2000).default("") });
const clientPatch = z.strictObject({ name: text(120, 2).optional(), website: text(200).optional(), notes: text(2000).optional(), archived: z.boolean().optional() });
const researchInput = z.strictObject({ kind: z.enum(researchKinds), subject: z.string().max(400), agentId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,39}$/) });
const siteInput = z.strictObject({ label: text(80, 2), url: z.string().max(400), clientId: z.string().regex(/^cl-[a-f0-9]{12}$/).nullable().default(null), kumaMonitor: text(80).default("") });
const credentialInput = z.strictObject({ kind: z.enum(["enquiry_intake", "audit_runner"]), name: text(60, 2) });

/**
 * Digital Growth Studio routes.
 * - Owner routes (`GET`, and writes with the request header and same origin, enforced by the main router) need an operator session.
 * - `intake` and `runner/*` accept only a Growth Studio bearer credential of the right kind, scoped to one business workspace.
 *   A session cookie does nothing on those paths and a credential does nothing on the owner routes.
 * Nothing in this module can contact an external service, and nothing here reaches a model.
 */
export function createGrowth(db: DatabaseSync, options: { clock?: () => number; monitoring?: () => SysMonitoringView; agents?: () => ReturnType<typeof createAgents>; agentsEnabled?: () => boolean } = {}) {
  const store = createGrowthStore(db, options.clock ?? Date.now);

  const withUptime = <T extends { kumaMonitor: string }>(sites: T[]) => {
    const view = options.monitoring?.() ?? null;
    return sites.map((s) => ({ ...s, uptime: view ? siteUptime(s.kumaMonitor, view) : null }));
  };

  async function credentialRoute(ctx: Context, route: string): Promise<Response> {
    const { request, json } = ctx;
    const kind = route === "intake" ? "enquiry_intake" : "audit_runner";
    const auth: CredentialAuth | null = store.authenticate(request.headers.get("authorization"), kind);
    if (!auth) return json({ error: "unauthorised" }, 401);
    if (!store.allowCredential(auth)) return new Response(JSON.stringify({ error: "rate_limited" }), { status: 429, headers: { "content-type": "application/json", "retry-after": "30" } });
    if (!ctx.moduleEnabled()) return json({ error: "module_disabled" }, 409);
    const body = await ctx.read();
    if (route === "intake") return json(store.ingest(auth, intakeBody.parse(body)), 201);
    if (route === "runner/claim") return json({ job: store.claimAudit(auth) });
    const id = z.string().regex(/^aud-[a-f0-9]{16}$/).parse(body.auditId);
    if (route === "runner/complete") { store.completeAudit(auth, id, body.summary); return json({ ok: true }); }
    store.failAudit(auth, id, z.string().max(600).parse(body.reason ?? "failed"));
    return json({ ok: true });
  }

  return async function handle(ctx: Context): Promise<Response> {
    const { request, json } = ctx;
    const route = ctx.path.slice(growthPathPrefix.length);
    try {
      if (request.method === "POST" && growthCredentialPaths.includes(ctx.path)) return await credentialRoute(ctx, route);
      const user = ctx.operator();
      if (!user) return json({ error: "not_found" }, 404);
      const m = request.method;
      const query = new URL(request.url).searchParams;
      if (route === "overview" && m === "GET") {
        const businesses = db.prepare("select id, name from business_workspaces where archived = 0 order by name").all().map((r) => ({ id: String(r.id), name: String(r.name) }));
        return json({
          moduleEnabled: ctx.moduleEnabled(),
          businesses: businesses.map((b) => ({ ...b, counts: store.enquiryCounts(b.id) })),
          notes: [
            "Enquiries are client data. They are kept in this business's workspace only, are never sent to an AI model unless you ask, and never appear in logs.",
            "Nothing here sends a message to anyone.",
          ],
        });
      }
      const w = new RegExp(`^w/${ws}/(.*)$`).exec(route);
      if (!w) return json({ error: "not_found" }, 404);
      const [, space, rest] = w as unknown as [string, string, string];
      if (m === "GET") {
        if (rest === "enquiries") return json({ enquiries: store.enquiries(space, { status: query.get("status") ?? undefined, due: query.get("due") === "1" }), counts: store.enquiryCounts(space) });
        if (rest === "clients") return json({ clients: store.clients(space) });
        if (rest === "sites") return json({ sites: withUptime(store.sites(space)), uptimeSource: "Sys, from Uptime Kuma through the collector. Growth Studio never calls Kuma." });
        if (rest === "credentials") return json({ credentials: store.credentials(space) });
        if (rest === "research") {
          const agents = options.agentsEnabled?.() === false ? undefined : options.agents?.();
          const opts = agents ? agents.briefOptions(Object.values(researchTemplate)) : { gateOpen: false, stopped: false, agents: [] };
          return json({
            research: store.research(space).map((r) => ({ ...r, task: agents?.briefStatus(r.taskId) ?? null })),
            options: { ...opts, templates: researchTemplate },
            notes: ["Each request is an ordinary agent task with a fixed brief. Nothing from your enquiries or clients is in it.", "Anything an agent writes back is a draft. It has not been checked. Use synthetic or sector-level subjects only; no real people."],
          });
        }
        if (rest === "report") {
          const month = query.get("month") ?? new Date((options.clock ?? Date.now)()).toISOString().slice(0, 7);
          const data = store.reportData(space, month);
          const view = options.monitoring?.() ?? null;
          const html = monthlyReportHtml({
            business: data.business, month: data.month, generatedAt: (options.clock ?? Date.now)(), enquiries: data.enquiries,
            sites: data.sites.map((x) => ({ label: x.label, url: x.url, failedAudits: x.failedAudits, uptime: view ? siteUptime(x.kumaMonitor, view) : null, audits: x.audits.map((a) => ({ finishedAt: a.finishedAt, scores: a.summary?.scores ?? { performance: null, accessibility: null, seo: null, bestPractices: null }, failing: a.summary?.failing.length ?? 0 })) })),
          });
          return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "content-disposition": `attachment; filename="report-${space}-${month}.html"`, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" } });
        }
        const hist = /^sites\/(site-[a-f0-9]{12})\/audits$/.exec(rest);
        if (hist) return json({ audits: store.auditHistory(space, hist[1]!) });
        return json({ error: "not_found" }, 404);
      }
      if (user.preview) return json({ error: "preview" }, 403);
      if (!ctx.moduleEnabled()) return json({ error: "module_disabled" }, 409);
      if (m !== "POST" && m !== "PUT") return json({ error: "not_found" }, 404);
      const body = await ctx.read();
      if (ctx.operator()?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
      if (rest === "credentials" && m === "POST") {
        const input = credentialInput.parse(body);
        return json({ ...store.createCredential(user, space, input.kind, input.name), note: "Shown once. Store it in the n8n credential store or the runner's token file. It cannot be shown again." }, 201);
      }
      const revoke = /^credentials\/(gc-[a-f0-9]{16})\/revoke$/.exec(rest);
      if (revoke && m === "POST") return store.revokeCredential(user, space, revoke[1]!) ? json({ ok: true }) : json({ error: "not_found" }, 404);
      const enq = /^enquiries\/(enq-[a-f0-9]{16})(\/delete)?$/.exec(rest);
      if (enq && m === "PUT" && !enq[2]) return json({ enquiry: store.updateEnquiry(user, space, enq[1]!, enquiryUpdate.parse(body)) });
      if (enq && m === "POST" && enq[2]) return store.deleteEnquiry(user, space, enq[1]!) ? json({ ok: true }) : json({ error: "not_found" }, 404);
      if (rest === "clients" && m === "POST") return json({ client: store.createClient(user, space, clientInput.parse(body)) }, 201);
      const cl = /^clients\/(cl-[a-f0-9]{12})$/.exec(rest);
      if (cl && m === "PUT") return json({ client: store.updateClient(user, space, cl[1]!, clientPatch.parse(body)) });
      if (rest === "research" && m === "POST") {
        const input = researchInput.parse(body);
        const subject = checkSubject(input.subject);
        if (!subject.ok) return json({ error: "invalid_subject", reason: subject.reason }, 400);
        const agents = options.agents?.();
        if (!agents || options.agentsEnabled?.() === false) return json({ error: "agents_module_off" }, 409);
        if (!store.researchAllowed(user)) return json({ error: "rate_limited" }, 429);
        const agent = agents.briefOptions([researchTemplate[input.kind]]).agents.find((a) => a.id === input.agentId);
        if (!agent) return json({ error: "agent_not_suitable" }, 400);
        const brief = researchBrief(input.kind, subject.subject);
        try {
          const { taskId } = agents.queueBrief(user, { agentId: agent.id, title: brief.title, input: brief.input });
          return json({ research: store.recordResearch(user, space, input.kind, subject.subject, taskId) }, 201);
        } catch (error) {
          const status = (error as { status?: number }).status;
          if (typeof status === "number") return json({ error: String((error as Error).message) }, status);
          throw error;
        }
      }
      if (rest === "sites" && m === "POST") return json({ site: store.addSite(user, space, siteInput.parse(body)) }, 201);
      const site = /^sites\/(site-[a-f0-9]{12})\/(audit|archive)$/.exec(rest);
      if (site && m === "POST") {
        if (site[2] === "audit") return json({ audit: store.requestAudit(user, space, site[1]!) }, 201);
        return store.archiveSite(user, space, site[1]!) ? json({ ok: true }) : json({ error: "not_found" }, 404);
      }
      const cancel = /^audits\/(aud-[a-f0-9]{16})\/cancel$/.exec(rest);
      if (cancel && m === "POST") return store.cancelAudit(user, space, cancel[1]!) ? json({ ok: true }) : json({ error: "not_found" }, 404);
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof GrowthError) return json({ error: error.message, ...("reason" in error ? { reason: (error as unknown as { reason: string }).reason } : {}) }, error.status);
      if (error instanceof ZodError) return json({ error: "invalid" }, 400);
      throw error;
    }
  };
}
export type GrowthHandler = ReturnType<typeof createGrowth>;
