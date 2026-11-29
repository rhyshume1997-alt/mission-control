import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { writeAudit, type SessionUser } from "./auth.ts";
import { adapterById, adapters, feedsFor, interfaceKinds, type InterfaceKind } from "../business/adapters.ts";
import { fixtureFor, type Fixture } from "../business/fixtures.ts";
import { performanceSummary, type Summary } from "../business/summaries.ts";

export const businessLimits = { workspaces: 12, audit: 5000 };
export class BusinessError extends Error {
  readonly status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}
const fail = (status: number, code: string): never => { throw new BusinessError(status, code); };

export const workspaceId = z.string().regex(/^[a-z][a-z0-9-]{1,31}$/);
export const integrationInput = z.strictObject({ enabled: z.boolean(), scopes: z.array(z.string().max(60)).max(10) });
export type WorkspaceRow = { id: string; name: string; archived: boolean };

/** Workspace records, per-workspace integration scoping and the external-action audit trail. */
export function createBusinessStore(db: DatabaseSync, clock: () => number = Date.now) {
  const workspace = (id: string): WorkspaceRow | null => {
    const r = db.prepare("select id, name, archived from business_workspaces where id=?").get(id);
    return r ? { id: String(r.id), name: String(r.name), archived: r.archived === 1 } : null;
  };
  const record = (ws: string, adapter: string, actor: string, action: string, outcome: string, detail: string) => {
    db.prepare("insert into business_audit(at,workspace_id,adapter,actor,action,outcome,detail) values (?,?,?,?,?,?,?)").run(clock(), ws, adapter, actor.slice(0, 120), action.slice(0, 60), outcome.slice(0, 40), detail.slice(0, 200));
    db.prepare("delete from business_audit where seq in (select seq from business_audit order by seq desc limit -1 offset ?)").run(businessLimits.audit);
  };
  const enabledAdapters = (ws: string): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const r of db.prepare("select adapter, scopes from business_integrations where workspace_id=? and enabled=1").all(ws)) out.set(String(r.adapter), JSON.parse(String(r.scopes)));
    return out;
  };

  return {
    audit: record,
    workspaces: (): WorkspaceRow[] => db.prepare("select id, name, archived from business_workspaces order by name").all().map((r) => ({ id: String(r.id), name: String(r.name), archived: r.archived === 1 })),
    workspace,
    createWorkspace(user: SessionUser, id: string, name: string) {
      workspaceId.parse(id);
      if (name.trim().length < 2 || name.length > 60) fail(400, "invalid");
      if (workspace(id)) fail(409, "exists");
      if (Number(db.prepare("select count(*) as n from business_workspaces").get()?.n) >= businessLimits.workspaces) fail(409, "too_many_workspaces");
      db.prepare("insert into business_workspaces values (?,?,?,0)").run(id, name.trim(), clock());
      record(id, "-", user.email, "workspace created", "recorded", name.trim());
      writeAudit(db, user.email, "Business workspace created", id);
    },
    renameWorkspace(user: SessionUser, id: string, name: string) {
      if (!workspace(id)) fail(404, "not_found");
      if (name.trim().length < 2 || name.length > 60) fail(400, "invalid");
      db.prepare("update business_workspaces set name=? where id=?").run(name.trim(), id);
      record(id, "-", user.email, "workspace renamed", "recorded", name.trim());
    },
    integrations(ws: string) {
      const on = enabledAdapters(ws);
      return adapters.map((a) => ({ adapter: a.id, enabled: on.has(a.id), scopes: on.get(a.id) ?? [] }));
    },
    /** Enabling only turns on the adapter's labelled fixture feed for this workspace. Scopes must come from the adapter's declared read list. */
    setIntegration(user: SessionUser, ws: string, adapterId: string, input: z.infer<typeof integrationInput>) {
      if (!workspace(ws)) fail(404, "not_found");
      const a = adapterById.get(adapterId) ?? fail(404, "unknown_adapter");
      const scopes = [...new Set(input.scopes)];
      if (scopes.some((s) => !a.scopes.includes(s))) { record(ws, adapterId, user.email, "scope change", "refused", "unknown scope"); fail(400, "unknown_scope"); }
      if (input.enabled && scopes.length === 0) fail(400, "scope_required");
      db.prepare(
        "insert into business_integrations values (?,?,?,?,?,?) on conflict(workspace_id, adapter) do update set enabled=excluded.enabled, scopes=excluded.scopes, changed_at=excluded.changed_at, changed_by=excluded.changed_by",
      ).run(ws, adapterId, Number(input.enabled), JSON.stringify(input.enabled ? scopes : []), clock(), user.email);
      record(ws, adapterId, user.email, input.enabled ? "integration enabled (fixture feed only)" : "integration disabled", "recorded", input.enabled ? `scopes: ${scopes.join(", ")}` : "");
      writeAudit(db, user.email, "Business integration changed", `${ws} ${adapterId} ${input.enabled ? "on" : "off"}`);
    },
    /** Data for one workspace, only from interfaces that an enabled integration supplies. Other kinds are reported as unavailable. */
    data(ws: string): { feeds: Partial<Record<InterfaceKind, Fixture>>; unavailable: InterfaceKind[]; summary: Summary } {
      if (!workspace(ws)) fail(404, "not_found");
      const on = enabledAdapters(ws);
      const now = clock();
      const feeds: Partial<Record<InterfaceKind, Fixture>> = {};
      const unavailable: InterfaceKind[] = [];
      for (const kind of interfaceKinds) {
        if (feedsFor(kind).some((id) => on.has(id))) feeds[kind] = fixtureFor(ws, kind, now);
        else unavailable.push(kind);
      }
      return { feeds, unavailable, summary: performanceSummary(feeds, now) };
    },
    auditTrail: (ws?: string) => db.prepare(`select * from business_audit ${ws ? "where workspace_id=?" : ""} order by seq desc limit 200`).all(...(ws ? [ws] : [])).map((r) => ({
      at: Number(r.at), workspace: String(r.workspace_id), adapter: String(r.adapter), actor: String(r.actor), action: String(r.action), outcome: String(r.outcome), detail: String(r.detail),
    })),
  };
}
export type BusinessStore = ReturnType<typeof createBusinessStore>;
