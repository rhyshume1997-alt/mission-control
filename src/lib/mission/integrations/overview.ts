/**
 * The Services and Integrations overview, built from facts the host collected. Pure: the host gathers the facts, this
 * decides every state with `assess`, so the browser only ever displays a state the server decided. Nothing here accepts a
 * state from outside. Demonstration (fixture) records are kept in their own list and never counted as services.
 */
import type { MonitorState, SysMonitoringView } from "../sys/monitoring.ts";
import type { AutomationView } from "./n8n.ts";
import { estimateTodayPence, type HomeConfig, type HomeGroup } from "./home.ts";
import { assess, countStates, noEvidence, type Assessment, type Evidence, type IntegrationState } from "./status.ts";

export type ServiceGroup = "automation" | "monitoring" | "devices" | "workers" | "business" | "home";
export type ServiceEntry = Assessment & {
  id: string;
  name: string;
  group: ServiceGroup;
  /** One plain line about what it is or what it last reported. */
  detail: string;
  source: "real" | "simulated" | "fixture";
};

export type N8nFacts = {
  configured: boolean;
  evidence: Evidence;
  view: AutomationView | null;
  keyScope: { scope: "narrow" | "broad" | "unknown"; reason: string } | null;
  readAt: number | null;
  failure: string | null;
  address: string | null;
};
export type HomeFacts = {
  configured: boolean;
  provenance: "real" | "fixture" | "none";
  evidence: Evidence;
  groups: { group: Pick<HomeGroup, "id" | "name" | "configured">; evidence: Evidence; readings: HomeGroup["readings"] }[];
  tariff: HomeConfig["tariff"] | null;
  readAt: number | null;
  failure: string | null;
  address: string | null;
};
export type OverviewFacts = {
  now: number;
  /** A preview session or simulation host: nothing it shows is real. */
  simulated: boolean;
  monitoring: SysMonitoringView;
  collectors: { id: string; name: string; platform: string; lastHeartbeatAt: number | null; intervalSec: number }[];
  workers: { id: string; name: string; online: boolean; lastSeen: number | null; upgradeNeeded: boolean; leases: { taskId: string; title: string | null; executor: string; expiresAt: number }[] }[];
  recentLeases: { workerName: string; taskId: string; title: string | null; state: string; endedAt: number | null; reason: string | null }[];
  approvals: { pending: { id: string; kind: string; taskId: string; taskTitle: string | null; createdAt: number; expiresAt: number }[]; demonstrationPending: number };
  business: {
    liveFlag: boolean;
    live: { adapter: string; label: string; workspaces: number; approved: number; lastRefreshAt: number | null; lastStatus: string }[];
    demonstration: { adapter: string; label: string }[];
  };
  n8n: N8nFacts;
  home: HomeFacts;
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const provenance = (simulated: boolean) => (simulated ? ("simulated" as const) : ("real" as const));
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const entry = (base: Omit<ServiceEntry, keyof Assessment>, evidence: Evidence, now: number): ServiceEntry => ({ ...base, ...assess(evidence, now) });

function kumaEvidence(view: SysMonitoringView, simulated: boolean): Evidence {
  const offline = view.counts?.offline ?? 0;
  const configured = view.status !== "not_connected";
  return {
    configured, provenance: configured ? provenance(simulated) : "none",
    lastAttemptAt: view.lastReportAt, lastAttemptOk: configured ? view.status === "current" : null,
    lastContactAt: view.lastSuccessfulAt, lastWorkingAt: view.status === "current" ? view.lastSuccessfulAt : null,
    failureReason: view.status === "unavailable" ? view.reason.replace(/^Monitoring unavailable: /, "") : null,
    problem: offline > 0 ? `${plural(offline, "monitor")} offline.` : null, staleAfterMs: 3 * MIN,
  };
}

/** Home facts for a host with no Home Assistant configured. */
export const noHome = (): HomeFacts => ({
  configured: false, provenance: "none", evidence: noEvidence(5 * MIN), tariff: null, readAt: null, failure: null, address: null,
  groups: (["electricity", "solar-battery", "sunshine"] as const).map((id) => ({ group: { id, name: id === "electricity" ? "Electricity usage and tariff" : id === "solar-battery" ? "Solar and battery" : "Sunshine and Moonlight host", configured: false }, evidence: noEvidence(5 * MIN), readings: [] })),
});

export function buildOverview(f: OverviewFacts) {
  const services: ServiceEntry[] = [];

  // Automation: n8n.
  const n8nDetail = !f.n8n.configured ? "No n8n address or API key is set on the server." : f.n8n.view ? `${plural(f.n8n.view.summary.workflows, "workflow")}, ${plural(f.n8n.view.summary.executionsRead, "recent run")}, ${f.n8n.view.summary.needsIntervention} need attention.` : "Not read just now.";
  services.push(entry({ id: "n8n", name: "n8n automation", group: "automation", detail: n8nDetail, source: "real" }, f.n8n.evidence, f.now));

  // Home: Home Assistant, then the groups mapped onto its entities. Fixture data stays unverified and shows no readings.
  const homeSource = f.home.provenance === "fixture" ? ("fixture" as const) : provenance(f.simulated);
  services.push(entry({ id: "home-assistant", name: "Home Assistant", group: "home", detail: f.home.configured ? "Read-only, GET /api/states." : "No Home Assistant address or token is set on the server.", source: homeSource }, f.home.evidence, f.now));
  const groupDetail: Record<string, string> = { electricity: "Usage from Home Assistant entities; the tariff is typed in by you.", "solar-battery": "From Home Assistant entities, not a vendor cloud.", sunshine: "From a Home Assistant entity you name." };
  for (const g of f.home.groups.length ? f.home.groups : noHome().groups) {
    const detail = g.group.configured ? groupDetail[g.group.id]! : "No Home Assistant entities are named for it.";
    services.push(entry({ id: g.group.id, name: g.group.name, group: "home", detail, source: homeSource }, g.evidence, f.now));
  }
  // Central notifications: no external delivery channel exists to configure yet, so this says so.
  services.push(entry({ id: "notifications", name: "Central notifications", group: "home", detail: "No external delivery channel is set up. Mission Control's own in-app notifications are separate and are not an integration.", source: "real" }, noEvidence(5 * MIN), f.now));

  // Monitoring: Uptime Kuma through the collector.
  const kumaDetail = f.monitoring.status === "not_connected" ? "No monitoring source has reported yet." : f.monitoring.reason;
  services.push(entry({ id: "uptime-kuma", name: "Uptime Kuma", group: "monitoring", detail: kumaDetail, source: provenance(f.simulated) }, kumaEvidence(f.monitoring, f.simulated), f.now));

  // Device collectors: one per registered, un-revoked collector.
  for (const c of f.collectors) {
    const ev: Evidence = { configured: true, provenance: provenance(f.simulated), lastAttemptAt: c.lastHeartbeatAt, lastAttemptOk: c.lastHeartbeatAt === null ? null : true, lastContactAt: c.lastHeartbeatAt, lastWorkingAt: c.lastHeartbeatAt, problem: null, staleAfterMs: Math.max(3 * MIN, c.intervalSec * 3 * 1000) };
    services.push(entry({ id: `collector:${c.id}`, name: `${c.name} collector`, group: "devices", detail: `Reports from ${c.platform}.`, source: provenance(f.simulated) }, ev, f.now));
  }

  // Desktop workers: the heartbeat is both contact and working evidence.
  for (const w of f.workers) {
    const ev: Evidence = { configured: true, provenance: provenance(f.simulated), lastAttemptAt: w.lastSeen, lastAttemptOk: w.lastSeen === null ? null : true, lastContactAt: w.lastSeen, lastWorkingAt: w.lastSeen, problem: w.upgradeNeeded ? "It needs upgrading and gets no jobs until it is." : null, staleAfterMs: 2 * MIN };
    services.push(entry({ id: `worker:${w.id}`, name: `${w.name} worker`, group: "workers", detail: w.leases.length ? `Running ${plural(w.leases.length, "job")}.` : "No job running.", source: provenance(f.simulated) }, ev, f.now));
  }

  // Business connections the owner has set up for real (the n8n feed has its own entry above).
  for (const b of f.business.live) {
    const ok = b.lastStatus === "ok" || b.lastStatus === "partial";
    const attempted = b.lastRefreshAt !== null && b.lastStatus !== "";
    const ev: Evidence = {
      configured: true, provenance: provenance(f.simulated || !f.business.liveFlag), lastAttemptAt: attempted ? b.lastRefreshAt : null, lastAttemptOk: attempted ? ok : null,
      lastContactAt: attempted && ok ? b.lastRefreshAt : null, lastWorkingAt: attempted && b.lastStatus === "ok" ? b.lastRefreshAt : null,
      failureReason: attempted && !ok ? "the last refresh failed" : null, problem: b.lastStatus === "partial" ? "Some of its requests failed on the last refresh." : null, staleAfterMs: 24 * HOUR,
    };
    const detail = !f.business.liveFlag ? "Set up, but live business reads are switched off on this host." : b.approved === 0 ? "Connected in a workspace but not yet approved." : `Read on demand, ${plural(b.workspaces, "workspace")}.`;
    services.push(entry({ id: `business:${b.adapter}`, name: b.label, group: "business", detail, source: provenance(f.simulated || !f.business.liveFlag) }, ev, f.now));
  }

  // Demonstration records: fixtures the owner switched on. Shown apart, never counted, never real.
  const demonstration = f.business.demonstration.map((d) => ({
    id: `demo:${d.adapter}`, name: d.label, source: "fixture" as const, detail: "Demonstration data only. It is not read from the real service.",
    ...assess({ configured: true, provenance: "fixture", lastAttemptAt: f.now, lastAttemptOk: true, lastContactAt: f.now, lastWorkingAt: f.now, problem: null, staleAfterMs: HOUR }, f.now),
  }));

  const counts = countStates(services);
  const attention = services.filter((s) => s.state === "degraded");
  const monitorCounts = f.monitoring.counts;
  return {
    at: f.now,
    simulated: f.simulated,
    summary: {
      counts,
      total: services.length,
      headline: services.length === 0 ? "Nothing is set up yet." : attention.length ? `${plural(attention.length, "service")} degraded or unavailable.` : counts.operational === services.length ? "Every set-up service is operational." : "Nothing is failing; some services are not yet confirmed working.",
    },
    services,
    demonstration,
    approvals: { pending: f.approvals.pending.length, items: f.approvals.pending.slice(0, 10), demonstrationPending: f.approvals.demonstrationPending, link: "/approvals" },
    infrastructure: {
      monitoring: {
        status: f.monitoring.status, reason: f.monitoring.reason, lastSuccessfulAt: f.monitoring.lastSuccessfulAt, truncated: f.monitoring.truncated,
        counts: monitorCounts as Record<MonitorState, number> | null,
        monitors: f.monitoring.status === "current" ? f.monitoring.monitors.slice(0, 30).map((m) => ({ name: m.name, state: m.state })) : [],
      },
      collectors: f.collectors.length,
      workersOnline: f.workers.filter((w) => w.online).length,
      workers: f.workers.length,
    },
    automation: {
      configured: f.n8n.configured,
      address: f.n8n.address,
      readAt: f.n8n.readAt,
      failure: f.n8n.failure,
      keyScope: f.n8n.keyScope,
      summary: f.n8n.view?.summary ?? null,
      needsAttention: f.n8n.view?.workflows.filter((w) => w.needsIntervention).map((w) => ({ id: w.id, name: w.name, reason: w.intervention })) ?? [],
    },
    home: {
      configured: f.home.configured,
      address: f.home.address,
      readAt: f.home.readAt,
      failure: f.home.failure,
      groups: (f.home.groups.length ? f.home.groups : noHome().groups).map((g) => ({ id: g.group.id, name: g.group.name, configured: g.group.configured, readings: g.readings })),
      tariff: f.home.tariff ?? null,
      /** An estimate from a real energy reading and your own tariff; null when either is missing. */
      estimateTodayPence: estimateTodayPence(f.home.tariff ?? undefined, ((): number | null => { const r = f.home.groups.find((g) => g.group.id === "electricity")?.readings.find((x) => x.id === "usage-energy"); return r && r.ok && typeof r.value === "number" ? r.value : null; })()),
    },
    workerActivity: {
      workers: f.workers.map((w) => ({ id: w.id, name: w.name, online: w.online, lastSeen: w.lastSeen, leases: w.leases })),
      recent: f.recentLeases,
    },
  };
}
export type Overview = ReturnType<typeof buildOverview>;
export type { IntegrationState };
