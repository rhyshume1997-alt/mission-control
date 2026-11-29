import { existsSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { liveAdapters, liveById } from "../business/live/adapters.ts";
import type { LiveAdapter, Result, Results } from "../business/live/types.ts";
import type { Fixture } from "../business/fixtures.ts";
import { performanceSummary } from "../business/summaries.ts";
import type { InterfaceKind } from "../business/adapters.ts";
import type { SessionUser } from "./auth.ts";
import { writeAudit } from "./auth.ts";
import { BusinessError, type BusinessStore } from "./business-store.ts";
import { createFetcher, type Fetcher } from "./integration-http.ts";

export const liveLimits = { minRefreshGapMs: 60_000, totalMs: 30_000, secretBytes: 4096 };
export const confirmationFor = (adapter: string, ws: string) => `CONNECT ${adapter} ${ws}`;
const fail = (status: number, code: string): never => { throw new BusinessError(status, code); };

export type LiveOptions = { live: boolean; secretsDir: string; fetcher?: Fetcher; clock?: () => number };
export type SecretResult = { ok: true; text: string } | { ok: false; code: "secret_missing" | "secret_permissions" | "secret_too_large" | "secret_invalid" };

/**
 * Credentials are files the owner places on the host, one per workspace and integration, readable by the service user only.
 * They are never accepted over the API, stored in the database, logged or returned.
 */
export function readSecret(dir: string, ws: string, adapter: string): SecretResult {
  const file = join(dir, `${ws}.${adapter}`);
  if (!existsSync(file)) return { ok: false, code: "secret_missing" };
  const st = statSync(file);
  if (!st.isFile()) return { ok: false, code: "secret_invalid" };
  if (process.platform !== "win32" && (st.mode & 0o077) !== 0) return { ok: false, code: "secret_permissions" };
  if (st.size > liveLimits.secretBytes) return { ok: false, code: "secret_too_large" };
  return { ok: true, text: readFileSync(file, "utf8").trim() };
}
const oauthSecret = z.strictObject({ client_id: z.string().min(5).max(200), client_secret: z.string().max(300).optional(), refresh_token: z.string().min(8).max(2000), tenant: z.string().regex(/^[A-Za-z0-9.-]{1,64}$/).optional() });

export function createBusinessLive(db: DatabaseSync, store: BusinessStore, options: LiveOptions) {
  const clock = options.clock ?? Date.now;
  const allHosts = [...new Set(liveAdapters.flatMap((a) => a.hosts))];
  const fetcher: Fetcher = options.fetcher ?? createFetcher({ vendorHosts: allHosts });
  const tokens = new Map<string, { token: string; until: number }>();

  const row = (ws: string, adapter: string) => db.prepare("select * from business_live where workspace_id=? and adapter=?").get(ws, adapter) as Record<string, unknown> | undefined;
  const status = (ws: string) => liveAdapters.map((a) => {
    const r = row(ws, a.id);
    const secret = a.secret === "none" ? { ok: true } : readSecret(options.secretsDir, ws, a.id);
    return {
      adapter: a.id, label: a.label, secretKind: a.secret, permissions: a.permissions, requestCap: a.limits.requests,
      secretPresent: secret.ok, secretProblem: secret.ok ? null : (secret as { code: string }).code,
      connected: Boolean(r), config: r ? JSON.parse(String(r.config)) : null, approved: Boolean(r && r.approved_at != null), approvedAt: r?.approved_at == null ? null : Number(r.approved_at),
      lastRefreshAt: r?.last_refresh_at == null ? null : Number(r.last_refresh_at), lastStatus: r ? String(r.last_status) : "",
      confirmation: confirmationFor(a.id, ws),
    };
  });

  async function authFor(a: LiveAdapter, ws: string): Promise<Record<string, string>> {
    if (a.secret === "none") return {};
    const s = readSecret(options.secretsDir, ws, a.id);
    if (!s.ok) fail(409, s.code);
    const text = (s as { text: string }).text;
    if (a.secret === "token") {
      if (!/^[\x21-\x7e]{8,512}$/.test(text)) fail(409, "secret_invalid");
      return a.id === "n8n" ? { "x-n8n-api-key": text } : { authorization: `Bearer ${text}` };
    }
    const cached = tokens.get(`${ws}|${a.id}`);
    if (cached && cached.until > clock() + 60_000) return { authorization: `Bearer ${cached.token}` };
    let parsed: z.infer<typeof oauthSecret>;
    try { parsed = oauthSecret.parse(JSON.parse(text)); } catch { return fail(409, "secret_invalid"); }
    const google = a.secret === "oauth_google";
    const form: Record<string, string> = { client_id: parsed.client_id, refresh_token: parsed.refresh_token, grant_type: "refresh_token", ...(parsed.client_secret ? { client_secret: parsed.client_secret } : {}), ...(google ? {} : { scope: "https://graph.microsoft.com/Calendars.Read offline_access" }) };
    const url = google ? "https://oauth2.googleapis.com/token" : `https://login.microsoftonline.com/${parsed.tenant ?? "common"}/oauth2/v2.0/token`;
    const r = await fetcher({ id: "token", method: "POST", url, form, rule: "vendor" }, {});
    store.audit(ws, a.id, "system", "oauth token refresh", r.ok ? "ok" : r.code, new URL(url).hostname);
    const access = r.ok ? (r.json as { access_token?: unknown; expires_in?: unknown }) : null;
    if (!access || typeof access.access_token !== "string") return fail(502, "token_refresh_failed");
    tokens.set(`${ws}|${a.id}`, { token: access.access_token, until: clock() + (typeof access.expires_in === "number" ? access.expires_in * 1000 : 3_000_000) });
    return { authorization: `Bearer ${access.access_token}` };
  }

  return {
    status,
    connect(user: SessionUser, ws: string, adapterId: string, rawConfig: unknown) {
      if (!store.workspace(ws)) fail(404, "not_found");
      const a = liveById.get(adapterId) ?? fail(404, "unknown_adapter");
      if (!options.live) { store.audit(ws, adapterId, user.email, "live connect", "refused", "host live flag is off"); fail(403, "live_flag_off"); }
      const enabled = store.integrations(ws).find((i) => i.adapter === adapterId);
      if (!enabled?.enabled || enabled.scopes.length === 0) fail(409, "not_enabled");
      let config: Record<string, unknown>;
      try { config = a.config.parse(rawConfig); } catch { return fail(400, "invalid_config"); }
      if (a.secret !== "none") { const s = readSecret(options.secretsDir, ws, adapterId); if (!s.ok) { store.audit(ws, adapterId, user.email, "live connect", "refused", s.code); fail(409, s.code); } }
      db.prepare("insert into business_live(workspace_id,adapter,config,connected_at,connected_by,approved_at,approved_by,last_refresh_at,last_status) values (?,?,?,?,?,null,null,null,'') on conflict(workspace_id,adapter) do update set config=excluded.config, connected_at=excluded.connected_at, connected_by=excluded.connected_by, approved_at=null, approved_by=null")
        .run(ws, adapterId, JSON.stringify(config), clock(), user.email);
      store.audit(ws, adapterId, user.email, "live connected (not yet approved)", "recorded", "");
    },
    approve(user: SessionUser, ws: string, adapterId: string, confirm: string) {
      const r = row(ws, adapterId) ?? fail(409, "not_connected");
      if (confirm !== confirmationFor(adapterId, ws)) fail(400, "confirmation_required");
      if (r.approved_at != null) fail(409, "already_approved");
      db.prepare("update business_live set approved_at=?, approved_by=? where workspace_id=? and adapter=?").run(clock(), user.email, ws, adapterId);
      store.audit(ws, adapterId, user.email, "live approved", "recorded", "read-only");
      writeAudit(db, user.email, "Business integration approved", `${ws} ${adapterId}`);
    },
    disconnect(user: SessionUser, ws: string, adapterId: string) {
      if (!row(ws, adapterId)) fail(404, "not_found");
      db.prepare("delete from business_live where workspace_id=? and adapter=?").run(ws, adapterId);
      db.prepare("delete from business_snapshots where workspace_id=? and adapter=?").run(ws, adapterId);
      tokens.delete(`${ws}|${adapterId}`);
      store.audit(ws, adapterId, user.email, "live disconnected", "recorded", "stored snapshots removed");
    },
    /** One owner-initiated read pass. Every request is bounded, scoped and audited. Nothing runs in the background. */
    async refresh(user: SessionUser, ws: string, adapterId: string) {
      const a = liveById.get(adapterId) ?? fail(404, "unknown_adapter");
      if (!options.live) { store.audit(ws, adapterId, user.email, "live refresh", "refused", "host live flag is off"); fail(403, "live_flag_off"); }
      const r = row(ws, adapterId);
      if (!r) fail(409, "not_connected");
      if (r!.approved_at == null) { store.audit(ws, adapterId, user.email, "live refresh", "refused", "not approved"); fail(409, "not_approved"); }
      const enabled = store.integrations(ws).find((i) => i.adapter === adapterId);
      if (!enabled || !enabled.enabled) return fail(409, "not_enabled");
      const now = clock();
      if (r!.last_refresh_at != null && now - Number(r!.last_refresh_at) < liveLimits.minRefreshGapMs) fail(429, "rate_limited");
      db.prepare("update business_live set last_refresh_at=? where workspace_id=? and adapter=?").run(now, ws, adapterId);
      const config = JSON.parse(String(r!.config)) as Record<string, unknown>;
      const plan = a.plan(config, now).filter((q) => enabled.scopes.includes(a.scopeFor(q.id))).slice(0, a.limits.requests);
      if (plan.length === 0) fail(409, "no_permitted_requests");
      const auth = await authFor(a, ws);
      const results: Results = {};
      const started = Date.now();
      for (const spec of plan) {
        let result: Result;
        if (Date.now() - started > liveLimits.totalMs) result = { ok: false, status: null, code: "time_budget", ms: 0 };
        else result = await fetcher(spec, auth);
        results[spec.id] = result;
        const u = (() => { try { return new URL(spec.url); } catch { return null; } })();
        store.audit(ws, adapterId, user.email, "external read", result.ok ? String(result.status) : result.code, u ? `${u.hostname}${u.pathname}`.slice(0, 150) : "invalid");
      }
      const normalized = a.normalize(config, results, now);
      const okCount = Object.values(results).filter((x) => x.ok).length;
      const outcome = okCount === 0 ? "failed" : okCount < plan.length ? "partial" : "ok";
      if (okCount > 0) {
        for (const [kind, rows] of Object.entries(normalized.rows)) {
          db.prepare("insert into business_snapshots values (?,?,?,?,?,?) on conflict(workspace_id,adapter,kind) do update set fetched_at=excluded.fetched_at, rows=excluded.rows, notes=excluded.notes")
            .run(ws, adapterId, kind, now, JSON.stringify(rows), JSON.stringify(normalized.notes));
        }
      }
      db.prepare("update business_live set last_status=? where workspace_id=? and adapter=?").run(outcome, ws, adapterId);
      return { status: outcome, requests: plan.length, succeeded: okCount, kinds: Object.keys(normalized.rows), notes: normalized.notes };
    },
    /** Replace fixture feeds with live snapshots from approved integrations, and recompute the summary from what is shown. */
    overlay(ws: string, base: { feeds: Partial<Record<InterfaceKind, Fixture>>; unavailable: InterfaceKind[]; summary: ReturnType<typeof performanceSummary> }) {
      const feeds = { ...base.feeds };
      const unavailable = new Set(base.unavailable);
      const notes: string[] = [];
      const snaps = db.prepare("select s.adapter, s.kind, s.fetched_at, s.rows, s.notes from business_snapshots s join business_live l on l.workspace_id=s.workspace_id and l.adapter=s.adapter where s.workspace_id=? and l.approved_at is not null").all(ws);
      for (const s of snaps) {
        const kind = String(s.kind) as InterfaceKind;
        feeds[kind] = { source: "live", asOf: Number(s.fetched_at), rows: JSON.parse(String(s.rows)) };
        unavailable.delete(kind);
        for (const n of JSON.parse(String(s.notes)) as string[]) if (!notes.includes(n)) notes.push(`${String(s.adapter)}: ${n}`);
      }
      const summary = performanceSummary(feeds, clock());
      return { feeds, unavailable: [...unavailable], summary: { figures: summary.figures, notes: [...summary.notes, ...notes] } };
    },
  };
}
export type BusinessLive = ReturnType<typeof createBusinessLive>;
