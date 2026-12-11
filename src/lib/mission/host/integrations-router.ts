import type { DatabaseSync } from "node:sqlite";
import { liveById } from "../business/live/adapters.ts";
import { buildOverview, type OverviewFacts } from "../integrations/overview.ts";
import { latestMonitoring } from "./monitoring-store.ts";
import type { HostConfig } from "./config.ts";
import type { SessionUser } from "./auth.ts";
import type { N8nClient } from "./n8n-client.ts";
import type { HomeClient } from "./home-client.ts";
import type { WorkerStore } from "./worker-store.ts";

type Context = { request: Request; path: string; json: (body: unknown, status?: number, headers?: Headers) => Response; operator: () => SessionUser | null };

/**
 * The Services and Integrations overview and the n8n centre. Operator only, read only, GET only. Every state in the
 * answer is decided here from evidence by the status model; no request can set or suggest one. Anything that is not an
 * operator session gets the same 404 as the other operator-only routes.
 */
export function createIntegrations(db: DatabaseSync, config: HostConfig, deps: { n8n: N8nClient; home: HomeClient; workers: WorkerStore; clock?: () => number }) {
  const clock = deps.clock ?? Date.now;
  const simulated = config.previewSession || config.platformSimulation === true;
  const titleOf = (taskId: string): string | null => {
    const row = db.prepare("select title from agent_tasks where id = ?").get(taskId) as { title: string } | undefined;
    return row ? row.title.slice(0, 80) : null;
  };
  const count = (sql: string): number => {
    try { return Number((db.prepare(sql).get() as { n: number }).n); } catch { return 0; }
  };

  async function facts(): Promise<OverviewFacts> {
    const now = clock();
    const n8n = await deps.n8n.read();
    const home = await deps.home.read();
    const workers = deps.workers.list().filter((w) => w.revokedAt === null).slice(0, 16);
    const collectors = db.prepare("select id, name, platform, interval_sec, last_heartbeat_at from collectors where revoked_at is null order by created_at limit 32").all() as { id: string; name: string; platform: string; interval_sec: number; last_heartbeat_at: number | null }[];
    const pending = db.prepare("select id, task_id, action, created_at, expires_at from agent_approvals where state = 'pending' and expires_at > ? order by created_at desc limit 50").all(now) as { id: string; task_id: string; action: string; created_at: number; expires_at: number }[];
    const recent = db.prepare("select l.task_id, l.state, l.ended_at, l.end_reason, w.name from worker_leases l join workers w on w.id = l.worker_id where l.state != 'active' order by coalesce(l.ended_at, l.created_at) desc limit 10").all() as { task_id: string; state: string; ended_at: number | null; end_reason: string | null; name: string }[];
    const live = db.prepare("select adapter, count(*) as workspaces, sum(case when approved_at is not null then 1 else 0 end) as approved, max(last_refresh_at) as last_refresh_at from business_live where adapter != 'n8n' group by adapter order by adapter").all() as { adapter: string; workspaces: number; approved: number; last_refresh_at: number | null }[];
    const demo = db.prepare("select distinct i.adapter from business_integrations i where i.enabled = 1 and i.adapter != 'n8n' and not exists (select 1 from business_live l where l.workspace_id = i.workspace_id and l.adapter = i.adapter) order by i.adapter").all() as { adapter: string }[];
    return {
      now, simulated,
      monitoring: latestMonitoring(db, now),
      collectors: collectors.map((c) => ({ id: c.id, name: c.name, platform: c.platform, lastHeartbeatAt: c.last_heartbeat_at, intervalSec: c.interval_sec })),
      workers: workers.map((w) => ({ id: w.id, name: w.name, online: w.online, lastSeen: w.lastSeen, upgradeNeeded: w.upgradeNeeded, leases: w.leases.map((l) => ({ taskId: l.taskId, title: titleOf(l.taskId), executor: l.executor, expiresAt: l.expiresAt })) })),
      recentLeases: recent.map((r) => ({ workerName: r.name, taskId: r.task_id, title: titleOf(r.task_id), state: r.state, endedAt: r.ended_at, reason: r.end_reason ? r.end_reason.slice(0, 120) : null })),
      approvals: { pending: pending.map((a) => ({ id: a.id, kind: a.action, taskId: a.task_id, taskTitle: titleOf(a.task_id), createdAt: a.created_at, expiresAt: a.expires_at })), demonstrationPending: count("select count(*) as n from platform_approvals where status = 'pending'") },
      business: {
        liveFlag: config.businessLive === true,
        live: live.map((l) => ({ adapter: l.adapter, label: liveById.get(l.adapter)?.label ?? l.adapter, workspaces: Number(l.workspaces), approved: Number(l.approved), lastRefreshAt: l.last_refresh_at, lastStatus: String((db.prepare("select last_status from business_live where adapter = ? order by coalesce(last_refresh_at, 0) desc limit 1").get(l.adapter) as { last_status: string } | undefined)?.last_status ?? "") })),
        demonstration: demo.map((d) => ({ adapter: d.adapter, label: `${liveById.get(d.adapter)?.label ?? d.adapter} (demonstration)` })),
      },
      n8n,
      home,
    };
  }

  async function handle(ctx: Context): Promise<Response> {
    const { request, json } = ctx;
    if (!ctx.operator()) return json({ error: "not_found" }, 404);
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, new Headers({ allow: "GET" }));
    const route = ctx.path.slice("/api/v1/integrations/".length);
    try {
      if (route === "overview") return json(buildOverview(await facts()));
      if (route === "n8n") {
        const n8n = await deps.n8n.read();
        const overview = buildOverview({ ...(await facts()), n8n });
        const service = overview.services.find((s) => s.id === "n8n")!;
        return json({ at: overview.at, service, configured: n8n.configured, address: n8n.address, readAt: n8n.readAt, failure: n8n.failure, keyScope: n8n.keyScope, view: n8n.view });
      }
      return json({ error: "not_found" }, 404);
    } catch {
      return json({ error: "internal" }, 500);
    }
  }
  /** The same overview the operator route returns, for the restricted tablet feed (which keeps only counts and states). */
  return Object.assign(handle, { overview: async () => buildOverview(await facts()) });
}
export type IntegrationsHandler = ReturnType<typeof createIntegrations>;
