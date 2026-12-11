import { ZodError, z } from "zod";
import type { SessionUser } from "./auth.ts";
import { INCIDENT_ID, RELAY_ID, SysError, type BaselineKind, type SysStore } from "./sys-store.ts";
import { RULES, SEVERITIES } from "../sys/rules.ts";
import { COVERAGE } from "../sys/coverage.ts";
import { AUTOMATION_LIMITS, PLAYBOOK } from "../sys/automation.ts";
import { radarQuery } from "./sys-radar.ts";
import { AskError, askLimits, type AskSys } from "./sys-ask.ts";

/**
 * /api/v1/sys/*: Sys's incidents, briefing, coverage and approved lists. Operator only; anyone else gets 404. GETs only
 * read what the evaluation timer stored and never evaluate; POST refresh runs the rules at most once per 10 seconds. Writes go
 * through the main router's same-origin check (custom header, matching Origin) and are refused for preview sessions.
 * Nothing here changes Defender, the firewall, Tailscale or any other system: the only writes are Sys's own records.
 */
type Context = {
  request: Request; path: string; json: (body: unknown, status?: number) => Response; read: () => Promise<Record<string, unknown>>;
  operator: () => SessionUser | null;
};
const kinds = ["tailnet_device", "listening_port", "program"] as const;
const key = z.string().min(1).max(260);

export function createSysRouter(store: SysStore, options: { ask?: AskSys } = {}) {
  return async function handle(ctx: Context): Promise<Response> {
    const { request, json } = ctx;
    const user = ctx.operator();
    if (!user) return json({ error: "not_found" }, 404);
    const route = ctx.path.slice("/api/v1/sys/".length);
    const m = request.method;
    try {
      if (m === "GET") {
        const url = new URL(request.url);
        if (route === "state") return json(store.state());
        if (route === "radar") { radarQuery.parse(Object.fromEntries(url.searchParams)); return json(store.radar()); }
        if (route === "observatory") { radarQuery.parse(Object.fromEntries(url.searchParams)); return json(store.observatory()); }
        if (route === "briefing") return json({ briefing: store.briefing() });
        if (route === "rules") return json({ rules: RULES, coverage: COVERAGE });
        if (route === "automation") return json({ automation: store.automation(), playbook: PLAYBOOK });
        if (route === "notices") {
          const q = z.strictObject({ audience: z.enum(["owner", "ozo"]) }).parse(Object.fromEntries(url.searchParams));
          return json({ notices: store.notices(q.audience) });
        }
        if (route === "incidents") {
          const q = z.strictObject({ state: z.enum(["open", "acknowledged", "resolved", "live"]).optional(), severity: z.enum(SEVERITIES).optional() }).parse(Object.fromEntries(url.searchParams));
          return json({ incidents: store.incidents({ ...q, limit: 200 }) });
        }
        const one = /^incidents\/(si-[a-f0-9]{12})$/.exec(route);
        if (one) return json(store.incident(one[1]!));
        return json({ error: "not_found" }, 404);
      }
      if (user.preview) return json({ error: "preview" }, 403);
      const body = await ctx.read();
      // The session must still be the same one after the body was read.
      if (ctx.operator()?.sessionId !== user.sessionId) return json({ error: "unauthorized" }, 401);
      if (route === "refresh" && m === "POST") {
        z.strictObject({}).parse(body);
        const result = store.refresh();
        return result === "done" ? json(store.state()) : json({ error: result }, result === "too_soon" ? 429 : 409);
      }
      // Ask Sys: answered from the stored incidents by the local Qwen model only. Reads; changes nothing.
      if (route === "ask" && m === "POST") {
        const p = z.strictObject({ question: z.string().min(1).max(askLimits.questionChars) }).parse(body);
        if (!options.ask) return json({ error: "local_model_unavailable" }, 503);
        return json(await options.ask(p.question, request.signal));
      }
      if (route === "automation" && m === "PUT") {
        const p = z.strictObject({
          notifyOwner: z.boolean(), notifyOzo: z.boolean(), notifyLow: z.boolean(), notifyUnavailable: z.boolean(), investigate: z.boolean(),
          notificationsPerHour: z.number().int().min(AUTOMATION_LIMITS.notificationsPerHour[0]).max(AUTOMATION_LIMITS.notificationsPerHour[1]),
          investigationsPerHour: z.number().int().min(AUTOMATION_LIMITS.investigationsPerHour[0]).max(AUTOMATION_LIMITS.investigationsPerHour[1]),
        }).parse(body);
        return json({ automation: store.setAutomation(user, p) });
      }
      const inc = /^incidents\/(si-[a-f0-9]{12})$/.exec(route);
      if (inc && m === "PUT" && INCIDENT_ID.test(inc[1]!)) {
        const p = z.strictObject({ state: z.enum(["open", "acknowledged", "resolved"]), note: z.string().max(300).default("") }).parse(body);
        store.move(user, inc[1]!, p.state, p.note);
        return json(store.incident(inc[1]!));
      }
      const relay = /^incidents\/(si-[a-f0-9]{12})\/relay$/.exec(route);
      if (relay && m === "POST") {
        z.strictObject({}).parse(body);
        return json({ id: store.proposeRelay(user, relay[1]!) }, 201);
      }
      const decide = /^relays\/(sr-[a-f0-9]{12})$/.exec(route);
      if (decide && m === "POST" && RELAY_ID.test(decide[1]!)) {
        const p = z.strictObject({ approve: z.boolean() }).parse(body);
        store.decideRelay(user, decide[1]!, p.approve);
        return json({ ok: true });
      }
      const base = /^baselines\/(tailnet_device|listening_port|program)$/.exec(route);
      if (base && m === "POST") {
        const p = z.strictObject({ keys: z.array(key).max(200) }).parse(body);
        store.approve(user, base[1] as BaselineKind, [...new Set(p.keys)]);
        return json({ baselines: store.baselines() });
      }
      const remove = /^baselines\/(tailnet_device|listening_port|program)\/remove$/.exec(route);
      if (remove && m === "POST") {
        const p = z.strictObject({ key }).parse(body);
        store.removeBaseline(user, remove[1] as (typeof kinds)[number], p.key);
        return json({ baselines: store.baselines() });
      }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof SysError) return json({ error: error.message }, error.status);
      if (error instanceof AskError) return json({ error: error.code }, error.status);
      if (error instanceof ZodError) return json({ error: "invalid" }, 400);
      if (error instanceof SyntaxError) return json({ error: "invalid_json" }, 400);
      return json({ error: "internal" }, 500);
    }
  };
}
