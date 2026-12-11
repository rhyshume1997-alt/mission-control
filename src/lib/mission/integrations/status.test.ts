import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assess, countStates, FUTURE_SKEW_MS, INTEGRATION_STATES, noEvidence, STATE_LABELS, type Evidence, type Provenance } from "./status.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const real = (patch: Partial<Evidence> = {}): Evidence => ({
  configured: true, provenance: "real", lastAttemptAt: NOW - MIN, lastAttemptOk: true, lastContactAt: NOW - MIN, lastWorkingAt: NOW - MIN, problem: null, staleAfterMs: 5 * MIN, ...patch,
});

describe("integration status: the five states", () => {
  it("has exactly five states with plain labels", () => {
    assert.deepEqual([...INTEGRATION_STATES], ["not_configured", "unverified", "connected", "operational", "degraded"]);
    assert.deepEqual(Object.values(STATE_LABELS), ["Not configured", "Configured but unverified", "Connected", "Operational", "Degraded or unavailable"]);
  });

  it("not configured: nothing is set up, whatever else is claimed", () => {
    assert.equal(assess(noEvidence(5 * MIN), NOW).state, "not_configured");
    assert.equal(assess(real({ configured: false }), NOW).state, "not_configured");
    assert.equal(assess(real({ configured: false, provenance: "simulated" }), NOW).state, "not_configured");
  });

  it("unverified: configured with no real contact or attempt", () => {
    const a = assess(real({ lastAttemptAt: null, lastAttemptOk: null, lastContactAt: null, lastWorkingAt: null }), NOW);
    assert.equal(a.state, "unverified");
    assert.equal(a.evidenceAt, null);
    assert.equal(assess(real({ provenance: "none" }), NOW).state, "unverified");
  });

  it("connected: fresh contact but no working evidence yet, or the working evidence has aged", () => {
    assert.equal(assess(real({ lastWorkingAt: null }), NOW).state, "connected");
    const aged = assess(real({ lastWorkingAt: NOW - 6 * MIN }), NOW);
    assert.equal(aged.state, "connected");
    assert.equal(aged.stale, true);
  });

  it("operational: fresh contact and fresh working evidence and no problem", () => {
    const a = assess(real(), NOW);
    assert.equal(a.state, "operational");
    assert.equal(a.label, "Operational");
    assert.equal(a.evidenceAt, NOW - MIN);
  });

  it("degraded: the latest real attempt failed, even after earlier successes", () => {
    const failed = assess(real({ lastAttemptAt: NOW - 10_000, lastAttemptOk: false }), NOW);
    assert.equal(failed.state, "degraded");
    assert.equal(failed.evidenceAt, NOW - MIN);
    const never = assess(real({ lastAttemptAt: NOW - 10_000, lastAttemptOk: false, lastContactAt: null, lastWorkingAt: null }), NOW);
    assert.equal(never.state, "degraded");
  });

  it("degraded: a service that reports a problem is not operational", () => {
    const a = assess(real({ problem: "2 monitors are offline." }), NOW);
    assert.equal(a.state, "degraded");
    assert.match(a.reason, /offline/);
  });
});

describe("integration status: transitions", () => {
  it("never configured -> configured -> checked -> working", () => {
    assert.equal(assess(noEvidence(5 * MIN), NOW).state, "not_configured");
    assert.equal(assess({ ...noEvidence(5 * MIN), configured: true }, NOW).state, "unverified");
    assert.equal(assess({ ...noEvidence(5 * MIN), configured: true, provenance: "real", lastAttemptAt: NOW, lastAttemptOk: true, lastContactAt: NOW }, NOW).state, "connected");
    assert.equal(assess({ ...noEvidence(5 * MIN), configured: true, provenance: "real", lastAttemptAt: NOW, lastAttemptOk: true, lastContactAt: NOW, lastWorkingAt: NOW }, NOW).state, "operational");
  });

  it("recovers after a failure only when a later attempt succeeds", () => {
    const failing = real({ lastAttemptAt: NOW - 5_000, lastAttemptOk: false });
    assert.equal(assess(failing, NOW).state, "degraded");
    const recovered = { ...failing, lastAttemptAt: NOW, lastAttemptOk: true, lastContactAt: NOW, lastWorkingAt: NOW };
    assert.equal(assess(recovered, NOW).state, "operational");
  });

  it("time only moves an integration down: operational -> connected -> degraded", () => {
    const e = real({ lastAttemptAt: NOW, lastContactAt: NOW, lastWorkingAt: NOW });
    assert.equal(assess(e, NOW).state, "operational");
    assert.equal(assess(e, NOW + 5 * MIN).state, "operational", "exactly at the limit is still current");
    // Working evidence ages first when contact is refreshed more often.
    const refreshed = { ...e, lastContactAt: NOW + 6 * MIN, lastAttemptAt: NOW + 6 * MIN };
    assert.equal(assess(refreshed, NOW + 7 * MIN).state, "connected");
    assert.equal(assess(e, NOW + 5 * MIN + 1).state, "degraded");
    assert.equal(assess(e, NOW + 60 * MIN).state, "degraded");
  });
});

describe("integration status: stale evidence", () => {
  it("stale contact is degraded and marked stale, never operational or connected", () => {
    for (const age of [5 * MIN + 1, 30 * MIN, 24 * 60 * MIN]) {
      const a = assess(real({ lastAttemptAt: NOW - age, lastContactAt: NOW - age, lastWorkingAt: NOW - age }), NOW);
      assert.equal(a.state, "degraded", `age ${age}`);
      assert.equal(a.stale, true);
      assert.equal(a.evidenceAt, NOW - age);
    }
  });

  it("a fresh working time cannot rescue a stale contact", () => {
    const a = assess(real({ lastContactAt: NOW - 20 * MIN, lastWorkingAt: NOW - MIN }), NOW);
    assert.equal(a.state, "degraded");
    assert.equal(a.stale, true);
  });

  it("evidence from the future is not believed", () => {
    for (const patch of [{ lastContactAt: NOW + FUTURE_SKEW_MS + 1 }, { lastWorkingAt: NOW + FUTURE_SKEW_MS + 1 }, { lastAttemptAt: NOW + FUTURE_SKEW_MS + 1 }]) {
      assert.equal(assess(real(patch), NOW).state, "degraded");
    }
    assert.equal(assess(real({ lastContactAt: NOW + 1000, lastAttemptAt: NOW + 1000, lastWorkingAt: NOW + 1000 }), NOW).state, "operational", "a small skew is tolerated");
  });

  it("garbage timestamps count as no evidence", () => {
    const a = assess(real({ lastAttemptAt: Number.NaN, lastContactAt: -5, lastWorkingAt: Number.POSITIVE_INFINITY }), NOW);
    assert.equal(a.state, "unverified");
  });
});

describe("integration status: simulated and fixture data is never shown as real", () => {
  const kinds: Provenance[] = ["fixture", "simulated", "none"];
  it("cannot produce connected or operational, however fresh and healthy it looks", () => {
    for (const provenance of kinds) {
      const a = assess(real({ provenance, lastAttemptAt: NOW, lastContactAt: NOW, lastWorkingAt: NOW }), NOW);
      assert.equal(a.state, "unverified", provenance);
      assert.notEqual(a.state, "operational");
      assert.notEqual(a.state, "connected");
      assert.equal(a.evidenceAt, null, "no evidence time is claimed from simulated data");
    }
  });

  it("says plainly that it is fixture or simulated", () => {
    assert.match(assess(real({ provenance: "fixture" }), NOW).reason, /fixture/);
    assert.match(assess(real({ provenance: "simulated" }), NOW).reason, /simulated/);
  });

  it("is not made healthier by time or by an absent problem", () => {
    for (const provenance of kinds) {
      for (const at of [NOW, NOW - 1, NOW + 1000]) {
        const state = assess(real({ provenance, lastAttemptAt: at, lastContactAt: at, lastWorkingAt: at, problem: null }), NOW).state;
        assert.ok(state === "unverified", `${provenance} ${at}`);
      }
    }
  });
});

describe("integration status: counts", () => {
  it("always has every state", () => {
    assert.deepEqual(countStates([]), { not_configured: 0, unverified: 0, connected: 0, operational: 0, degraded: 0 });
    assert.deepEqual(countStates([{ state: "operational" }, { state: "operational" }, { state: "degraded" }]), { not_configured: 0, unverified: 0, connected: 0, operational: 2, degraded: 1 });
  });
});

describe("integration status: authentication and capability checks", () => {
  const checks = (patch: Partial<{ ok: boolean | null; at: number | null }>[] = [{}, {}]) =>
    patch.map((p, i) => ({ id: `c${i}`, label: `check ${i}`, ok: true as boolean | null, at: NOW - MIN as number | null, ...p }));
  const withChecks = (patch: Partial<{ ok: boolean | null; at: number | null }>[] = [{}, {}], extra: Partial<Evidence> = {}) => real({ lastWorkingAt: null, checks: checks(patch), ...extra });

  it("a saved key is not authentication: configured with no provider answer stays unverified", () => {
    const a = assess(real({ lastAttemptAt: null, lastAttemptOk: null, lastContactAt: null, lastWorkingAt: null, checks: checks() }), NOW);
    assert.equal(a.state, "unverified");
  });

  it("connected needs the provider to have answered and accepted the credential", () => {
    assert.equal(assess(withChecks([{ ok: null, at: null }, { ok: null, at: null }]), NOW).state, "connected");
    assert.equal(assess(withChecks([{}, { ok: null, at: null }]), NOW).state, "connected", "one required check not yet passed");
  });

  it("operational needs every required check to pass, not only authentication", () => {
    assert.equal(assess(withChecks(), NOW).state, "operational");
    assert.equal(assess(withChecks([{}, { ok: null, at: null }]), NOW).state, "connected");
  });

  it("a failed required check is degraded and names the check", () => {
    const a = assess(withChecks([{}, { ok: false }]), NOW);
    assert.equal(a.state, "degraded");
    assert.match(a.reason, /check 1/);
    assert.equal(a.lastVerifiedAt, NOW - MIN);
  });

  it("an aged check drops operational to connected, never the reverse", () => {
    const a = assess(withChecks([{}, { at: NOW - 6 * MIN }]), NOW);
    assert.equal(a.state, "connected");
    assert.equal(a.stale, true);
  });

  it("degraded keeps the last successful verification time and shows the failure reason", () => {
    const failing = assess(real({ lastAttemptAt: NOW, lastAttemptOk: false, failureReason: "n8n did not answer in time" }), NOW);
    assert.equal(failing.state, "degraded");
    assert.equal(failing.lastVerifiedAt, NOW - MIN);
    assert.match(failing.reason, /did not answer in time/);
    const stale = assess(real({ lastAttemptAt: NOW - 20 * MIN, lastContactAt: NOW - 20 * MIN }), NOW);
    assert.equal(stale.lastVerifiedAt, NOW - 20 * MIN);
    const never = assess(real({ lastAttemptAt: NOW, lastAttemptOk: false, lastContactAt: null, lastWorkingAt: null, failureReason: "key rejected" }), NOW);
    assert.equal(never.lastVerifiedAt, null);
    assert.match(never.reason, /never been verified/);
  });

  it("fixture and simulated evidence cannot pass a check either", () => {
    assert.equal(assess(withChecks([{}, {}], { provenance: "fixture" }), NOW).state, "unverified");
    assert.equal(assess(withChecks([{}, {}], { provenance: "simulated" }), NOW).state, "unverified");
  });
});

describe("a credential that cannot be used", () => {
  it("is Configured but unverified, not Degraded: no request reached the provider", () => {
    const a = assess({ ...noEvidence(300_000), configured: true, provenance: "real", notCheckedBecause: "the API key file is missing" }, 1_000_000);
    assert.equal(a.state, "unverified");
    assert.match(a.reason, /cannot be checked yet: the API key file is missing/);
    assert.equal(a.lastVerifiedAt, null);
  });
});
