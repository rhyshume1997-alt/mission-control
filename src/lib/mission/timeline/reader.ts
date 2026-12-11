import { MAX_LIMIT, type ReadDb, type SourceId, type SourceStatus, type TimelineEvent, type TimelineQuery, type TimelineResult } from "./types.ts";
import { PROBES, SOURCES } from "./sources.ts";

/**
 * The read-only timeline reader. It runs bounded `select` statements over existing records and normalises them. It writes
 * nothing, calls nothing outside the database, and never makes an event that no record supports. A source that cannot be
 * read is named, never skipped silently, so a caller can tell "nothing happened" from "could not look".
 */
export function readTimeline(db: ReadDb, query: TimelineQuery): TimelineResult {
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(query.limit ?? MAX_LIMIT)));
  const { from, to } = query;
  const kinds = query.kinds && query.kinds.length ? new Set(query.kinds) : null;
  const actors = query.actors && query.actors.length ? new Set(query.actors) : null;
  const statuses = new Map<SourceId, SourceStatus>();
  const collected: TimelineEvent[] = [];

  for (const source of SOURCES) {
    const status: SourceStatus = { id: source.id, label: source.label, state: "read", reason: null, count: 0, retention: source.retention };
    statuses.set(source.id, status);
    if (source.audience === "operator" && query.role !== "operator") {
      status.state = "withheld";
      status.reason = "Operator only, as on its existing page.";
      continue;
    }
    // A kind filter that excludes every probe of a source means the source was not asked, which is not the same as unreadable.
    const probes = PROBES.filter((p) => p.source === source.id && (!kinds || kinds.has(p.kind)));
    try {
      for (const probe of probes) {
        const rows = db.prepare(probe.sql).all(from, to, limit + 1);
        for (const row of rows) {
          const event = probe.map(row);
          if (event.at < from || event.at > to) continue;
          collected.push(event);
        }
      }
      const kept = source.keptSince?.(db, query.now) ?? null;
      if (kept !== null && from < kept) {
        status.state = "partial";
        status.reason = "The host has already removed older records from this source, so the start of this range is not fully covered.";
      }
    } catch (error) {
      status.state = "unreadable";
      status.reason = error instanceof Error ? error.message.slice(0, 160) : "could not be read";
    }
  }

  const filtered = collected.filter((e) => !actors || actors.has(e.actor.id) || actors.has(`${e.actor.type}:${e.actor.id}`));
  filtered.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const truncated = filtered.length > limit;
  const events = truncated ? filtered.slice(0, limit) : filtered;
  for (const e of events) {
    const s = statuses.get(e.sourceId);
    if (s) s.count += 1;
  }
  return { from, to, limit, events, truncated, truncatedAfter: truncated ? events[events.length - 1]!.at : null, sources: SOURCES.map((s) => statuses.get(s.id)!) };
}
