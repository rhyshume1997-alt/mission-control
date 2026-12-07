/**
 * Rate limiting and failure auditing for device bearer credentials (viewer devices and companion credentials).
 *
 * Three separate things, deliberately independent:
 * - A valid credential is checked first and is never refused because of anyone else's failures. It is limited only by
 *   its own per-device request budget.
 * - Failed attempts are throttled per bucket and under a global ceiling. Throttling only changes a failing caller's
 *   answer from 401 to 429; it never touches a valid credential. The host's handlers receive only the `Request`, with no
 *   peer address, so buckets are keyed by what was presented: the device id when it names a real row (a wrong secret, a
 *   revoked or expired credential), otherwise one shared bucket for missing, malformed or unknown credentials. A revoked
 *   device that keeps polling therefore fills only its own bucket.
 * - Failures are written to the audit log individually up to a small cap per window, then summarised once, so a flood
 *   of failures cannot roll the audit log (it keeps 5000 rows). The cap has no effect on authentication.
 *
 * Every map is bounded in size and its entries expire.
 */
export type LimiterOptions = {
  clock: () => number;
  audit: (actor: string, action: string, detail: string) => void;
  /** Audit actor and wording, e.g. "viewer-device" and "Viewer device". */
  actor: string;
  label: string;
  requestsPerMinute: number;
  failuresPerBucket: number;
  failuresGlobal: number;
  windowMs: number;
  auditedFailuresPerWindow: number;
  maxDeviceEntries: number;
  maxFailureBuckets: number;
};

type Count = { start: number; n: number };

export function createCredentialLimiter(o: LimiterOptions) {
  const perDevice = new Map<string, Count>();
  const failures = new Map<string, Count>();
  let global: Count = { start: o.clock(), n: 0 };
  let audits: Count & { summarised: boolean } = { start: o.clock(), n: 0, summarised: false };

  const expired = (c: Count, span: number, now: number) => now - c.start >= span || now < c.start;
  function prune(map: Map<string, Count>, span: number, max: number, now: number) {
    for (const [k, c] of map) if (expired(c, span, now)) map.delete(k);
    // Still too many: drop the oldest (Map keeps insertion order).
    while (map.size > max) map.delete(map.keys().next().value as string);
  }
  function bump(map: Map<string, Count>, key: string, span: number, max: number, now: number): number {
    let c = map.get(key);
    if (!c || expired(c, span, now)) {
      map.delete(key);
      if (map.size >= max) prune(map, span, max - 1, now);
      c = { start: now, n: 0 };
      map.set(key, c);
    }
    c.n += 1;
    return c.n;
  }

  return {
    /** A valid credential's own request budget. */
    allow(deviceId: string): boolean {
      return bump(perDevice, deviceId, 60_000, o.maxDeviceEntries, o.clock()) <= o.requestsPerMinute;
    },
    /** Forget a device at once, for example when it is revoked or rotated. */
    forget(deviceId: string): void {
      perDevice.delete(deviceId);
      failures.delete(deviceId);
    },
    /** Record a failed attempt. Returns the status to answer: 401, or 429 once this bucket or the global ceiling is spent. */
    failure(bucket: string, detail: string): 401 | 429 {
      const now = o.clock();
      if (expired(global, o.windowMs, now)) global = { start: now, n: 0 };
      global.n += 1;
      const mine = bump(failures, bucket, o.windowMs, o.maxFailureBuckets, now);
      if (expired(audits, o.windowMs, now)) audits = { start: now, n: 0, summarised: false };
      if (audits.n < o.auditedFailuresPerWindow) {
        audits.n += 1;
        o.audit(o.actor, `${o.label} refused`, detail);
      } else if (!audits.summarised) {
        audits.summarised = true;
        o.audit(o.actor, `${o.label} failures not itemised`, `More than ${o.auditedFailuresPerWindow} failed attempts in ${Math.round(o.windowMs / 60_000)} minutes; the rest of this window is counted, not listed`);
      }
      return mine > o.failuresPerBucket || global.n > o.failuresGlobal ? 429 : 401;
    },
    /** For tests and diagnostics: how much state is held. */
    state(): { devices: number; failureBuckets: number } {
      const now = o.clock();
      prune(perDevice, 60_000, o.maxDeviceEntries, now);
      prune(failures, o.windowMs, o.maxFailureBuckets, now);
      return { devices: perDevice.size, failureBuckets: failures.size };
    },
  };
}
export type CredentialLimiter = ReturnType<typeof createCredentialLimiter>;
