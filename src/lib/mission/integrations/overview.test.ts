import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SysMonitoringView } from "../sys/monitoring.ts";
import { buildOverview, noHome, type OverviewFacts } from "./overview.ts";
import { noEvidence } from "./status.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const notConnected: SysMonitoringView = { source: "uptime-kuma", status: "not_connected", presence: "not_connected", reason: "No verified monitoring source is connected yet, so Sys reports nothing.", statusPage: null, lastReportAt: null, lastSuccessfulAt: null, counts: null, monitors: [], truncated: false };
const current = (offline = 0): SysMonitoringView => ({
  source: "uptime-kuma", status: "current", presence: "available", reason: "Watching 2 services.", statusPage: "main", lastReportAt: NOW - MIN, lastSuccessfulAt: NOW - MIN,
  counts: { online: 2 - offline, offline, pending: 0, maintenance: 0, stale: 0, unknown: 0, unmonitored: 0 },
  monitors: [{ id: 1, name: "Site", state: "online", lastBeatAt: NOW, lastOnlineAt: NOW, uptime24: 1 }, { id: 2, name: "Db", state: offline ? "offline" : "online", lastBeatAt: NOW, lastOnlineAt: NOW, uptime24: 1 }], truncated: false,
});
const facts = (patch: Partial<OverviewFacts> = {}): OverviewFacts => ({
  now: NOW, simulated: false, monitoring: notConnected, collectors: [], workers: [], recentLeases: [],
  approvals: { pending: [], demonstrationPending: 0 },
  business: { liveFlag: true, live: [], demonstration: [] },
  n8n: { configured: false, evidence: noEvidence(5 * MIN), view: null, keyScope: null, readAt: null, failure: null, address: null },
  home: noHome(),
  ...patch,
});

describe("overview", () => {
  it("counts only set-up services, and says so when none is", () => {
    const o = buildOverview(facts());
    assert.equal(o.summary.total, 7);
    assert.equal(o.summary.counts.not_configured, 7);
    assert.equal(o.summary.counts.operational, 0);
  });

  it("derives Kuma's state from the monitoring evidence and a monitor offline is degraded", () => {
    assert.equal(buildOverview(facts({ monitoring: current() })).services.find((s) => s.id === "uptime-kuma")!.state, "operational");
    const bad = buildOverview(facts({ monitoring: current(1) })).services.find((s) => s.id === "uptime-kuma")!;
    assert.equal(bad.state, "degraded");
    assert.match(bad.reason, /1 monitor offline/);
    const old: SysMonitoringView = { ...notConnected, status: "unavailable", presence: "disconnected", reason: "Monitoring unavailable: no report from the Lenovo for over 3 minutes.", lastReportAt: NOW - 10 * MIN, lastSuccessfulAt: NOW - 10 * MIN };
    const stale = buildOverview(facts({ monitoring: old })).services.find((s) => s.id === "uptime-kuma")!;
    assert.equal(stale.state, "degraded");
    assert.equal(stale.lastVerifiedAt, NOW - 10 * MIN);
  });

  it("a worker heartbeat makes it operational, and ageing out makes it degraded, never healthy", () => {
    const worker = (lastSeen: number | null) => ({ id: "w1", name: "Desktop", online: true, lastSeen, upgradeNeeded: false, leases: [] });
    const state = (lastSeen: number | null) => buildOverview(facts({ workers: [worker(lastSeen)] })).services.find((s) => s.id === "worker:w1")!.state;
    assert.equal(state(NOW - 10_000), "operational");
    assert.equal(state(NOW - 3 * MIN), "degraded");
    assert.equal(state(null), "unverified");
  });

  it("simulated hosts: nothing is ever connected or operational", () => {
    const o = buildOverview(facts({
      simulated: true, monitoring: current(),
      collectors: [{ id: "c1", name: "Lenovo", platform: "linux", lastHeartbeatAt: NOW, intervalSec: 30 }],
      workers: [{ id: "w1", name: "Desktop", online: true, lastSeen: NOW, upgradeNeeded: false, leases: [] }],
    }));
    for (const s of o.services.filter((x) => x.state !== "not_configured")) {
      assert.equal(s.state, "unverified", s.id);
      assert.equal(s.source, "simulated");
    }
    assert.equal(o.simulated, true);
    assert.equal(o.summary.counts.operational + o.summary.counts.connected, 0);
  });

  it("live business reads that are switched off, or never refreshed, are unverified; refreshed ones can be operational", () => {
    const row = (lastStatus: string, lastRefreshAt: number | null) => ({ adapter: "github", label: "GitHub", workspaces: 1, approved: 1, lastRefreshAt, lastStatus });
    const state = (live: boolean, r: ReturnType<typeof row>) => buildOverview(facts({ business: { liveFlag: live, live: [r], demonstration: [] } })).services.find((s) => s.id === "business:github")!.state;
    assert.equal(state(false, row("ok", NOW - MIN)), "unverified");
    assert.equal(state(true, row("", null)), "unverified");
    assert.equal(state(true, row("ok", NOW - MIN)), "operational");
    assert.equal(state(true, row("partial", NOW - MIN)), "degraded");
    assert.equal(state(true, row("failed", NOW - MIN)), "degraded");
    assert.equal(state(true, row("ok", NOW - 48 * 60 * MIN)), "degraded");
  });

  it("keeps demonstration records apart: listed as fixtures, never counted as services, never connected", () => {
    const o = buildOverview(facts({ business: { liveFlag: true, live: [], demonstration: [{ adapter: "github", label: "GitHub (demonstration)" }] } }));
    assert.equal(o.demonstration.length, 1);
    assert.equal(o.demonstration[0]!.source, "fixture");
    assert.equal(o.demonstration[0]!.state, "unverified");
    assert.equal(o.services.some((s) => s.id.startsWith("demo:")), false);
    assert.equal(o.summary.total, 7);
  });

  it("separates real approvals from demonstration approvals", () => {
    const o = buildOverview(facts({ approvals: { pending: [{ id: "a", kind: "write", taskId: "t", taskTitle: "x", createdAt: NOW, expiresAt: NOW + 1 }], demonstrationPending: 3 } }));
    assert.equal(o.approvals.pending, 1);
    assert.equal(o.approvals.demonstrationPending, 3);
  });
});
