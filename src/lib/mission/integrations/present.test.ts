import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildOverview, noHome } from "./overview.ts";
import { integrationRegister } from "../host/platform-integrations.ts";
import { REGISTER_COVERED_BY_OVERVIEW, ago, asOverview, coveredByOverview, stateTone } from "./present.ts";
import { INTEGRATION_STATES, noEvidence } from "./status.ts";

const NOW = 1_800_000_000_000;
const sample = () => JSON.parse(JSON.stringify(buildOverview({
  now: NOW, simulated: false,
  monitoring: { source: "uptime-kuma", status: "not_connected", presence: "not_connected", reason: "none", statusPage: null, lastReportAt: null, lastSuccessfulAt: null, counts: null, monitors: [], truncated: false },
  collectors: [], workers: [], recentLeases: [], approvals: { pending: [], demonstrationPending: 0 }, business: { liveFlag: false, live: [], demonstration: [] },
  n8n: { configured: false, evidence: noEvidence(1), view: null, keyScope: null, readAt: null, failure: null, address: null }, home: noHome(),
})));

describe("overview presentation", () => {
  it("accepts what the server sends", () => assert.ok(asOverview(sample())));

  it("refuses a body with a state outside the five, or a missing section", () => {
    const bad = sample();
    bad.services[0].state = "healthy";
    assert.equal(asOverview(bad), null);
    const missing = sample();
    delete missing.workerActivity;
    assert.equal(asOverview(missing), null);
    for (const junk of [null, 1, "x", [], {}]) assert.equal(asOverview(junk), null);
    const counts = sample();
    delete counts.summary.counts.degraded;
    assert.equal(asOverview(counts), null);
  });

  it("has a tone for every state and none for anything else", () => {
    assert.deepEqual(Object.keys(stateTone).sort(), [...INTEGRATION_STATES].sort());
  });

  it("words ages plainly", () => {
    assert.equal(ago(null, NOW), "never");
    assert.equal(ago(NOW - 10_000, NOW), "just now");
    assert.equal(ago(NOW + 60_000, NOW), "just now");
    assert.equal(ago(NOW - 5 * 60_000, NOW), "5 minutes ago");
    assert.equal(ago(NOW - 60 * 60_000, NOW), "1 hour ago");
    assert.equal(ago(NOW - 72 * 3_600_000, NOW), "3 days ago");
  });

  it("the older register never shows a state for a service the overview covers", () => {
    const overviewIds = new Set<string>(sample().services.map((s: { id: string }) => s.id));
    const registerIds = new Set(integrationRegister.map((r) => r[0] as string));
    for (const [registerId, overviewId] of Object.entries(REGISTER_COVERED_BY_OVERVIEW)) {
      assert.ok(registerIds.has(registerId), `${registerId} is in the register`);
      assert.ok(overviewIds.has(overviewId), `${overviewId} is in the overview`);
      assert.equal(coveredByOverview(registerId), overviewId);
    }
    for (const must of ["n8n", "uptime-kuma"]) assert.ok(coveredByOverview(must));
    assert.equal(coveredByOverview("dns"), null);
  });
});
