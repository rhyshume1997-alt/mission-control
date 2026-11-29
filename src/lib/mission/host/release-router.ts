import type { DatabaseSync } from "node:sqlite";
import { ZodError, z } from "zod";
import type { HostConfig } from "./config.ts";
import { writeAudit, type SessionUser } from "./auth.ts";
import { capabilities, effectiveState, states, type Capability } from "../release/capabilities.ts";
import { approvalGate, byId, confirmationFor } from "../release/commissioning.ts";
import { readiness } from "../release/readiness.ts";
import { validateConfig } from "../resilience/config-check.ts";

type Context = { request: Request; path: string; json: (body: unknown, status?: number) => Response; read: () => Promise<Record<string, unknown>>; operator: () => SessionUser | null };
const n = (db: DatabaseSync, sql: string, ...args: (string | number)[]) => Number(db.prepare(sql).get(...args)?.n ?? 0);

/** The capability register, commissioning records and the readiness checklist. Records are decisions, never switches. */
export function createRelease(db: DatabaseSync, config: HostConfig, options: { clock?: () => number; env?: NodeJS.ProcessEnv } = {}) {
  const clock = options.clock ?? Date.now;
  const env = options.env ?? process.env;
  const gate = (table: string, name: string) => n(db, `select count(*) as n from ${table} where gate=? and enabled=1`, name) > 0;

  const on = (): string[] => {
    const out: string[] = [];
    if (n(db, "select count(*) as n from collectors where revoked_at is null") > 0) out.push("fleet");
    if (env.MC_OZO_INFERENCE === "1" && !config.previewSession) out.push("ozo-inference");
    if (config.networkLive === true) out.push("network");
    if ((config.hardwareGrants?.size ?? 0) > 0) out.push("hardware");
    if (config.aiRuntimeLive === true && gate("ai_gates", "inspect")) out.push("local-ai-inspect");
    if (config.aiActionsLive === true && (gate("ai_gates", "models") || gate("ai_gates", "inference"))) out.push("local-ai-actions");
    if (config.agentsLive === true && config.aiRuntimeLive === true && config.aiActionsLive === true && gate("ai_gates", "inference") && gate("agent_gates", "execute")) out.push("local-ai-execution");
    if (gate("agent_gates", "register")) out.push("agent-library");
    if (gate("agent_gates", "schedule") || gate("agent_gates", "execute")) out.push("agent-fixture");
    if (n(db, "select count(*) as n from business_integrations where enabled=1") > 0) out.push("business-fixture");
    if (n(db, "select count(*) as n from business_live where approved_at is not null") > 0 && config.businessLive === true) out.push("business-live");
    if (n(db, "select count(*) as n from resilience_backups") > 0) out.push("backups");
    return out;
  };
  const records = (id: string) => db.prepare("select kind, ref from commissioning_records where capability=?").all(id).map((r) => ({ kind: String(r.kind), ref: String(r.ref) }));
  const progress = (id: string) => {
    const r = records(id);
    return { capability: id, acknowledged: r.filter((x) => x.kind === "prerequisite").map((x) => Number(x.ref)), approved: r.some((x) => x.kind === "approval") };
  };
  const view = (c: Capability, onNow: string[]) => {
    const p = progress(c.id);
    return {
      ...c, state: effectiveState(c, { on: onNow, approved: p.approved ? [c.id] : [] }), progress: p, on: onNow.includes(c.id),
      gate: c.commissionable ? approvalGate(c, p, { on: onNow.includes(c.id) }) : null, confirmation: c.commissionable ? confirmationFor(c.id) : null,
    };
  };
  const readinessFacts = (onNow: string[]) => {
    const gatesOpen = [...db.prepare("select gate from agent_gates where enabled=1").all().map((r) => `agents:${r.gate}`), ...db.prepare("select gate from ai_gates where enabled=1").all().map((r) => `ai:${r.gate}`)];
    for (const flag of ["agentsLive", "aiRuntimeLive", "aiActionsLive", "networkLive"] as const) if (config[flag] === true) gatesOpen.push(`host:${flag}`);
    const critical = validateConfig({
      production: env.NODE_ENV === "production", previewSession: config.previewSession, simulation: config.platformSimulation === true, publicOrigin: config.publicOrigin ?? null,
      passwordConfigured: Boolean(config.operatorPassword), sessionHours: Math.round(config.sessionMs / 3_600_000), liveFlags: [], dataDirMode: null,
    }).filter((f) => f.severity === "critical").length;
    return {
      collectors: n(db, "select count(*) as n from collectors where revoked_at is null"), backups: n(db, "select count(*) as n from resilience_backups"), rehearsalOk: n(db, "select count(*) as n from resilience_backups where rehearsal_ok=1") > 0,
      configCritical: critical, gatesOpen, commissioned: n(db, "select count(distinct capability) as n from commissioning_records where kind='approval'"),
      incidentsOpen: n(db, "select count(*) as n from resilience_incidents where state!='resolved'"), stopEngaged: db.prepare("select value from agent_control where key='global_stop'").get()?.value === "1",
    };
    void onNow;
  };

  return async function handle(ctx: Context): Promise<Response> {
    const { request, json } = ctx;
    const route = ctx.path.slice("/api/v1/release/".length);
    const user = ctx.operator();
    if (!user) return json({ error: "not_found" }, 404);
    try {
      if (route === "state" && request.method === "GET") {
        const onNow = on();
        const list = capabilities.map((c) => view(c, onNow));
        const count = Object.fromEntries(states.map((s) => [s, list.filter((c) => c.state === s).length]));
        return json({ now: clock(), states, count, capabilities: list, readiness: readiness(readinessFacts(onNow)),
          statement: "Commissioning records are your decisions. They do not switch anything on. Gates and host flags are changed separately and manually." });
      }
      const body = await ctx.read();
      if (ctx.operator()?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
      const m = /^commissioning\/([a-z0-9-]{2,40})\/(prerequisites|approve|revoke)$/.exec(route);
      if (m && request.method === "POST") {
        const c = byId.get(m[1]!);
        if (!c || !c.commissionable) return json({ error: "not_found" }, 404);
        if (m[2] === "prerequisites") {
          const { index } = z.strictObject({ index: z.number().int().min(0).max(20) }).parse(body);
          if (index >= c.prerequisites.length) return json({ error: "invalid" }, 400);
          db.prepare("insert or ignore into commissioning_records values (?,?,?,?,?)").run(c.id, "prerequisite", String(index), clock(), user.email);
          writeAudit(db, user.email, "Commissioning prerequisite reviewed", `${c.id} #${index}`);
          return json({ ok: true });
        }
        if (m[2] === "approve") {
          const { confirm } = z.strictObject({ confirm: z.string().max(80) }).parse(body);
          const decision = approvalGate(c, progress(c.id), { on: on().includes(c.id) });
          if (!decision.canApprove) { writeAudit(db, user.email, "Commissioning refused", c.id); return json({ error: "prerequisites_missing", reasons: decision.reasons }, 409); }
          if (confirm !== confirmationFor(c.id)) return json({ error: "confirmation_required", expected: confirmationFor(c.id) }, 400);
          db.prepare("insert or ignore into commissioning_records values (?,?,?,?,?)").run(c.id, "approval", "owner", clock(), user.email);
          writeAudit(db, user.email, "Commissioning approved", c.id);
          return json({ ok: true, enabled: false });
        }
        db.prepare("delete from commissioning_records where capability=?").run(c.id);
        writeAudit(db, user.email, "Commissioning revoked", c.id);
        return json({ ok: true });
      }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof ZodError) return json({ error: "invalid" }, 400);
      return json({ error: "internal" }, 500);
    }
  };
}
export type ReleaseHandler = ReturnType<typeof createRelease>;
