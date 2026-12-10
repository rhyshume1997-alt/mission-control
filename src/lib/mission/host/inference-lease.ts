/**
 * One lease for local inference, shared by Ozo and every agent in this host process. Only one holder generates at a time,
 * so the desktop never has two local models competing for memory because of Mission Control.
 *
 * Acquisition is synchronous, so it is atomic within the process: an agent is claimed and its lease taken with no await
 * between them. Ozo is interactive and takes priority: `acquire` for Ozo succeeds while an agent holds the lease (the runtime,
 * limited to one parallel request, queues Ozo's request behind the agent's), and no new agent run starts while Ozo holds it.
 */
export type LeaseHolder = { id: string; kind: "ozo" | "agent"; since: number };
export function createInferenceLease(clock: () => number = Date.now) {
  const holders = new Map<string, LeaseHolder>();
  return {
    /** Agents only start when nobody holds the lease. Returns false without waiting. */
    tryAcquireAgent(id: string): boolean {
      if (holders.size > 0) return false;
      holders.set(id, { id, kind: "agent", since: clock() });
      return true;
    },
    /** Ozo always proceeds, at most one Ozo generation at a time. */
    acquireOzo(id: string): void {
      holders.set(id, { id, kind: "ozo", since: clock() });
    },
    release(id: string): void {
      holders.delete(id);
    },
    busy: () => holders.size > 0,
    holders: (): LeaseHolder[] => [...holders.values()],
  };
}
export type InferenceLease = ReturnType<typeof createInferenceLease>;
