/**
 * Audio-owner lease, kept on the host. Only one device plays voices at a time; the others show subtitles only, so a phone, a tablet and the
 * desktop never talk over each other.
 *
 * - The last device to interact (press a button, hold to talk, enable voice) claims the lease at once.
 * - The owner keeps it by polling while its page is visible. If it stops (tab hidden, closed, asleep) the lease lapses after `ttlMs`.
 * - A visible device that polls while nobody owns the lease picks it up, so voices resume without anyone having to tap.
 * - A hidden page never claims. Nothing here is persisted: a restart leaves nobody as the owner until a device polls or interacts.
 * Device ids are random strings made by the page; they carry no personal data and are held in memory only.
 */
export const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/;
export const LEASE_TTL_MS = 120_000;

export function createLease(options: { clock?: () => number; ttlMs?: number } = {}) {
  const clock = options.clock ?? (() => Date.now());
  const ttl = options.ttlMs ?? LEASE_TTL_MS;
  let owner: { device: string; renewedAt: number } | null = null;

  const live = () => (owner && clock() - owner.renewedAt <= ttl ? owner : null);

  return {
    /** The device interacted: it owns audio from now on. */
    claim(device: string): boolean {
      if (!DEVICE_ID.test(device)) return false;
      owner = { device, renewedAt: clock() };
      return true;
    },
    /** A poll from a device. Renews the owner's lease, or picks up a vacant one if the page is visible. Returns whether this device owns audio. */
    touch(device: string, visible: boolean): boolean {
      if (!DEVICE_ID.test(device)) return false;
      const current = live();
      if (current?.device === device) {
        if (visible) current.renewedAt = clock();
        return true;
      }
      if (!current && visible) { owner = { device, renewedAt: clock() }; return true; }
      return false;
    },
    owns(device: string): boolean { return DEVICE_ID.test(device) && live()?.device === device; },
    /** Whether anyone owns audio right now (the id itself is not exposed to other devices). */
    held(): boolean { return live() !== null; },
    release(device: string): void { if (owner?.device === device) owner = null; },
  };
}
export type Lease = ReturnType<typeof createLease>;
