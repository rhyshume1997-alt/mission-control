import type { TimelineEvent } from "./types.ts";

/**
 * Universe hook (no scene code): which agents had a recorded open task, lease or review at time `t`.
 * Pure. It only reads the events it is given, which are themselves recorded rows. It never fills a gap:
 *  - a start with no recorded end is reported as open with `endKnown: false` (it may be running or the end may be lost);
 *  - an end whose start was never recorded is not reported as open, and is listed under `unknownStart` if `t` falls before it.
 */
export type OpenItem = { kind: "task" | "lease" | "review"; subjectId: string; sourceTable: string; sourceId: string; since: number; until: number | null; endKnown: boolean };
export type ReplayFrame = { t: number; agents: { agentId: string; open: OpenItem[] }[]; unknownStart: { agentId: string; kind: OpenItem["kind"]; subjectId: string; until: number }[] };

const START_KIND: Record<string, OpenItem["kind"]> = { "task.started": "task", "lease.started": "lease", "review.started": "review" };
const END_KIND: Record<string, OpenItem["kind"]> = { "task.finished": "task", "lease.ended": "lease", "review.concluded": "review" };

export function replayFrame(events: readonly TimelineEvent[], t: number): ReplayFrame {
  type Acc = { kind: OpenItem["kind"]; agentId: string; subjectId: string; table: string; id: string; start: number | null; end: number | null };
  const items = new Map<string, Acc>();
  for (const e of events) {
    const startKind = START_KIND[e.kind];
    const endKind = END_KIND[e.kind];
    const kind = startKind ?? endKind;
    if (!kind || e.actor.type !== "agent") continue;
    // A task cancelled before it ever started has no missing start: there was never an open period to show.
    if (endKind && e.span.other === "none") continue;
    const key = `${kind}|${e.source.table}|${e.source.id}`;
    const acc = items.get(key) ?? { kind, agentId: e.actor.id, subjectId: e.subject.id, table: e.source.table, id: e.source.id, start: null, end: null };
    if (startKind) {
      acc.start = e.at;
      if (e.span.otherAt !== null && acc.end === null) acc.end = e.span.otherAt;
    } else {
      acc.end = e.at;
      if (e.span.otherAt !== null && acc.start === null) acc.start = e.span.otherAt;
    }
    items.set(key, acc);
  }
  const byAgent = new Map<string, OpenItem[]>();
  const unknownStart: ReplayFrame["unknownStart"] = [];
  for (const a of items.values()) {
    if (a.start === null) {
      if (a.end !== null && t < a.end) unknownStart.push({ agentId: a.agentId, kind: a.kind, subjectId: a.subjectId, until: a.end });
      continue;
    }
    if (a.start > t || (a.end !== null && t >= a.end)) continue;
    const list = byAgent.get(a.agentId) ?? [];
    list.push({ kind: a.kind, subjectId: a.subjectId, sourceTable: a.table, sourceId: a.id, since: a.start, until: a.end, endKnown: a.end !== null });
    byAgent.set(a.agentId, list);
  }
  const agents = [...byAgent.entries()].sort(([x], [y]) => (x < y ? -1 : 1)).map(([agentId, open]) => ({ agentId, open: open.sort((p, q) => p.since - q.since || (p.subjectId < q.subjectId ? -1 : 1)) }));
  unknownStart.sort((p, q) => (p.agentId + p.subjectId < q.agentId + q.subjectId ? -1 : 1));
  return { t, agents, unknownStart };
}
