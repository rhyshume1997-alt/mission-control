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
 *  7. Real contact is fresh, but the service has not
 *     been seen doing its job recently                 -> connected
 *  8. Real contact and real working evidence, both
 *     fresh, and no problem                            -> operational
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

export type Evidence = {
  /** The owner has set the integration up (an address, a key, a registered collector or worker). */
  configured: boolean;
  provenance: Provenance;
  /** The most recent real attempt to reach the service, and whether it succeeded with a valid reply. */
  lastAttemptAt: number | null;
  lastAttemptOk: boolean | null;
  /** The last time the service answered validly (reachable, and the credential accepted). */
  lastContactAt: number | null;
  /** The last time the service was seen doing its job (valid data read, a monitor online, a worker heartbeat). */
  lastWorkingAt: number | null;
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
};

/** A source clock this far ahead of ours is not believed. */
export const FUTURE_SKEW_MS = 5 * 60_000;

const make = (state: IntegrationState, reason: string, evidenceAt: number | null, stale = false): Assessment => ({ state, label: STATE_LABELS[state], reason, stale, evidenceAt });
const valid = (t: number | null): t is number => t !== null && Number.isFinite(t) && t >= 0;

export function assess(evidence: Evidence, now: number): Assessment {
  if (!evidence.configured) return make("not_configured", "Nothing is set up for this yet.", null);

  if (evidence.provenance !== "real") {
    const kind = evidence.provenance === "fixture" ? "fixture" : evidence.provenance === "simulated" ? "simulated" : "no";
    return make("unverified", kind === "no" ? "Set up, but nothing has been read from the real service yet." : `Only ${kind} data so far, which is never shown as real.`, null);
  }

  const times = [evidence.lastAttemptAt, evidence.lastContactAt, evidence.lastWorkingAt].filter(valid);
  if (times.some((t) => t > now + FUTURE_SKEW_MS)) return make("degraded", "A reading is dated in the future, so the clock cannot be trusted.", null);

  const contact = valid(evidence.lastContactAt) ? evidence.lastContactAt : null;
  const attempt = valid(evidence.lastAttemptAt) ? evidence.lastAttemptAt : null;
  if (contact === null && attempt === null) return make("unverified", "Set up, but it has not been checked yet.", null);

  if (evidence.lastAttemptOk === false && attempt !== null && (contact === null || attempt >= contact)) {
    return make("degraded", contact === null ? "The latest check failed, and it has never answered." : "The latest check failed.", contact);
  }
  if (contact === null) return make("unverified", "Set up, but it has never answered a check.", null);

  if (now - contact > evidence.staleAfterMs) return make("degraded", "No recent answer, so its state is not known.", contact, true);
  if (evidence.problem) return make("degraded", evidence.problem, contact);

  const working = valid(evidence.lastWorkingAt) ? evidence.lastWorkingAt : null;
  if (working === null || now - working > evidence.staleAfterMs) {
    return make("connected", working === null ? "It answers, but it has not been seen doing its job yet." : "It answers, but it has not been seen doing its job recently.", contact, working !== null);
  }
  return make("operational", "It answers and has been seen doing its job recently.", working);
}

/** Counts for the summary line. Every state is present, so a screen never has to guess a missing key. */
export function countStates(assessments: readonly Pick<Assessment, "state">[]): Record<IntegrationState, number> {
  const counts = Object.fromEntries(INTEGRATION_STATES.map((s) => [s, 0])) as Record<IntegrationState, number>;
  for (const a of assessments) counts[a.state] += 1;
  return counts;
}

/** Evidence for a source that has nothing at all. */
export const noEvidence = (staleAfterMs: number): Evidence => ({ configured: false, provenance: "none", lastAttemptAt: null, lastAttemptOk: null, lastContactAt: null, lastWorkingAt: null, problem: null, staleAfterMs });
