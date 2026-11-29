import type { HardwareDevice } from "./hardware.ts";

/** How often an open page re-fetches, which revalidates grants, revocation and freshness. */
export const revalidateEveryMs = 60_000;
/** A snapshot this old without a successful refresh can no longer drive a current diagnosis. */
export const maxUnverifiedAgeMs = 150_000;

/**
 * "Now" for evidence questions: the host clock at fetch time plus the monotonic time elapsed locally
 * since. Using the fetch time itself as now would let an old page keep presenting old data as current,
 * and using the browser wall clock would import its skew.
 */
export function snapshotNow(asOf: number | undefined, fetchedAtMono: number, nowMono: number, wall = Date.now()) {
  return asOf === undefined ? wall : asOf + Math.max(0, nowMono - fetchedAtMono);
}

/**
 * Authorisation (grant, revocation, module access) is only known as of the last successful fetch. When
 * that is too old, a device that was current is treated as stale: historical evidence stays visible and
 * Ozo declines to explain a current state it cannot verify.
 */
export function withVerifiedCurrency(devices: HardwareDevice[], unverifiedForMs: number): HardwareDevice[] {
  if (unverifiedForMs <= maxUnverifiedAgeMs) return devices;
  return devices.map((device) => (device.state === "current" ? { ...device, state: "stale" as const } : device));
}

export type RefreshResult<T> = { ok: true; value: T } | { ok: false };

/**
 * What the page shows after a refresh attempt. A failure (network, 401/404 after a role or grant change,
 * a revoked session) returns nothing: the last good snapshot is not kept as if it were still current.
 */
export function afterRefresh<T>(previous: T | undefined, result: RefreshResult<T>): T | undefined {
  void previous;
  return result.ok ? result.value : undefined;
}
