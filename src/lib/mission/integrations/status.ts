/**
 * One integration-status model, used by every screen that says whether a service is working.
 *
 * Pure: no database, HTTP or browser code. An integration is always in exactly one of five states, decided only from
 * evidence (what Mission Control actually observed, and when). The rules, in order:
 *
 *  1. Nothing configured                              -> not_configured
 *  2. Configured, but the only data is fixture or
 *     simulated, or nothing real has been observed    -> unverified   (never connected, never operational)
 *  3. Evidence dated in the future (bad clock)         -> degraded
 *  4. The latest real attempt failed                   -> degraded
 *  5. Real contact is older than the stale limit       -> degraded    (stale evidence never counts as healthy)
 *  6. The service reports a problem                    -> degraded
 *  7. A required capability check failed               -> degraded
 *  8. Real contact is fresh, but not every required
 *     capability check has passed recently             -> connected
 *  9. Real contact and every required capability
 *     check fresh and passing, and no problem          -> operational
 *
 * "Contact" means the provider itself answered and accepted our credential (a real authentication). A configuration
 * check, a saved key or a reachable port is not contact. "Operational" needs more than authentication: every required
 * capability check (for n8n, reading workflows and reading executions) has to have succeeded recently.
 * A degraded integration keeps the time it was last verified and the reason it is failing.
 *
 * Time only ever moves an integration downwards: Operational falls to Connected when the working evidence ages, and to
 * Degraded when the contact itself ages. Nothing becomes healthier by waiting.
 */
export const INTEGRATION_STATES = ["not_configured", "unverified", "connected", "operational", "degraded"] as const;
export type IntegrationState = (typeof INTEGRATION_STATES)[number];

export const STATE_LABELS: Record<IntegrationState, string> = {
  not_configured: "Not configured",
  unverified: "Configured but unverified",
  connected: "Connected",
  operational: "Operational",
  degraded: "Degraded or unavailable",
};

/** Where the evidence came from. Only "real" can ever move an integration past unverified. */
export type Provenance = "real" | "fixture" | "simulated" | "none";

/** One capability the integration must be seen to have, e.g. "read workflows". */
export type CapabilityCheck = { id: string; label: string; ok: boolean | null; at: number | null };

export type Evidence = {
  /** The owner has set the integration up (an address, a key, a registered collector or worker). */
  configured: boolean;
  provenance: Provenance;
  /** The most recent real attempt to reach the service, and whether it succeeded with a valid reply. */
  lastAttemptAt: number | null;
  lastAttemptOk: boolean | null;
  /** The last time the provider answered validly AND accepted our credential (a real authentication). */
  lastContactAt: number | null;
  /** The last time the service was seen doing its job. Used only when `checks` is empty. */
  lastWorkingAt: number | null;
  /** Required capability checks. When there are any, they decide connected versus operational. */
  checks?: CapabilityCheck[];
  /** Why the latest attempt failed, in plain English, when it did. */
  failureReason?: string | null;
  /** Set when no request could be sent (for example a missing credential). Nothing reached the provider, so this is unverified, never degraded. */
  notCheckedBecause?: string | null;
  /** A plain-English problem the service itself reports, or null. */
  problem: string | null;
  /** How long contact and working evidence stay current. */
  staleAfterMs: number;
};

export type Assessment = {
  state: IntegrationState;
  label: string;
  /** One plain sentence saying why, for the screen. */
  reason: string;
  /** True when the state is what it is because evidence has aged out. */
  stale: boolean;
  /** The evidence time the state rests on, or null. */
  evidenceAt: number | null;
  /** The last successful real verification, kept even when the state is degraded. */
  lastVerifiedAt: number | null;
};

/** A source clock this far ahead of ours is not believed. */
export const FUTURE_SKEW_MS = 5 * 60_000;

const make = (state: IntegrationState, reason: string, evidenceAt: number | null, stale = false, lastVerifiedAt: number | null = null): Assessment => ({ state, label: STATE_LABELS[state], reason, stale, evidenceAt, lastVerifiedAt });
const valid = (t: number | null | undefined): t is number => t !== null && t !== undefined && Number.isFinite(t) && t >= 0;
const validOrNull = (t: number | null): number | null => (valid(t) ? t : null);

export function assess(evidence: Evidence, now: number): Assessment {
  if (!evidence.configured) return make("not_configured", "Nothing is set up for this yet.", null);

  if (evidence.provenance !== "real") {
    const kind = evidence.provenance === "fixture" ? "fixture" : evidence.provenance === "simulated" ? "simulated" : "no";
    return make("unverified", kind === "no" ? "Set up, but nothing has been read from the real service yet." : `Only ${kind} data so far, which is never shown as real.`, null);
  }

  const checkTimes = (evidence.checks ?? []).map((c) => c.at).filter(valid);
  const times = [evidence.lastAttemptAt, evidence.lastContactAt, evidence.lastWorkingAt, ...checkTimes].filter(valid);
  if (times.some((t) => t > now + FUTURE_SKEW_MS)) return make("degraded", "A reading is dated in the future, so the clock cannot be trusted.", null, false, validOrNull(evidence.lastContactAt));

  const contact = validOrNull(evidence.lastContactAt);
  const attempt = validOrNull(evidence.lastAttemptAt);
  if (contact === null && attempt === null) return make("unverified", evidence.notCheckedBecause ? `Set up, but it cannot be checked yet: ${evidence.notCheckedBecause}.` : "Set up, but it has not been checked yet.", null);

  if (evidence.lastAttemptOk === false && attempt !== null && (contact === null || attempt >= contact)) {
    const why = evidence.failureReason ? `The latest check failed: ${evidence.failureReason}` : "The latest check failed.";
    return make("degraded", contact === null ? `${why} It has never been verified.` : why, contact, false, contact);
  }
  if (contact === null) return make("unverified", "Set up, but it has never answered a check.", null);

  if (now - contact > evidence.staleAfterMs) return make("degraded", "No recent answer, so its state is not known.", contact, true, contact);
  if (evidence.problem) return make("degraded", evidence.problem, contact, false, contact);

  const checks = evidence.checks ?? [];
  if (checks.length > 0) {
    const failed = checks.find((c) => c.ok === false);
    if (failed) return make("degraded", `A required check failed: ${failed.label}.`, contact, false, contact);
    const current = (c: CapabilityCheck) => c.ok === true && valid(c.at) && now - c.at <= evidence.staleAfterMs;
    if (!checks.every(current)) {
      const aged = checks.some((c) => c.ok === true && !current(c));
      return make("connected", "It answers and accepts the credential, but not every required check has passed recently.", contact, aged, contact);
    }
    return make("operational", "It answers, accepts the credential, and every required check has passed recently.", Math.min(...checks.map((c) => c.at as number)), false, contact);
  }

  const working = validOrNull(evidence.lastWorkingAt);
  if (working === null || now - working > evidence.staleAfterMs) {
    return make("connected", working === null ? "It answers, but it has not been seen doing its job yet." : "It answers, but it has not been seen doing its job recently.", contact, working !== null, contact);
  }
  return make("operational", "It answers and has been seen doing its job recently.", working, false, contact);
}

/** Counts for the summary line. Every state is present, so a screen never has to guess a missing key. */
export function countStates(assessments: readonly Pick<Assessment, "state">[]): Record<IntegrationState, number> {
  const counts = Object.fromEntries(INTEGRATION_STATES.map((s) => [s, 0])) as Record<IntegrationState, number>;
  for (const a of assessments) counts[a.state] += 1;
  return counts;
}

/** Evidence for a source that has nothing at all. */
export const noEvidence = (staleAfterMs: number): Evidence => ({ configured: false, provenance: "none", lastAttemptAt: null, lastAttemptOk: null, lastContactAt: null, lastWorkingAt: null, problem: null, staleAfterMs });
