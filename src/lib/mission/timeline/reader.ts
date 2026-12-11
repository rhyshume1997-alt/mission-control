import { MAX_LIMIT, type ReadDb, type SourceId, type SourceStatus, type TimelineEvent, type TimelineQuery, type TimelineResult } from "./types.ts";
import { BOUNDARY_PROBES, PROBES, SOURCES, boundaryParams } from "./sources.ts";

/** With an actor filter the reader pages through a probe until it has enough matching rows. This bounds the rows examined per probe. */
export const MAX_SCAN_PER_PROBE = 50_000;
const BOUNDARY_LIMIT = 500;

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
  const wanted = (e: TimelineEvent) => !actors || actors.has(e.actor.id) || actors.has(`${e.actor.type}:${e.actor.id}`);
  const statuses = new Map<SourceId, SourceStatus>();
  const collected: TimelineEvent[] = [];
  const boundary: TimelineEvent[] = [];
  let scanCut = false;

  for (const source of SOURCES) {
    const status: SourceStatus = { id: source.id, label: source.label, state: "read", reason: null, count: 0, retention: source.retention };
    statuses.set(source.id, status);
    if (source.audience === "operator" && query.role !== "operator") {
      status.state = "withheld";
      status.reason = "Operator only, as on its existing page.";
      continue;
    }
    const probes = PROBES.filter((p) => p.source === source.id && (!kinds || kinds.has(p.kind)));
    if (probes.length === 0) {
      // The caller's kind filter left this source out: it was not looked at, which is not the same as "read".
      status.state = "excluded";
      status.reason = "Excluded by filter.";
      continue;
    }
    try {
      for (const probe of probes) {
        // The actor filter is applied while reading, page by page, so the limit counts matching events only.
        const pageSize = limit + 1;
        let matched = 0;
        let scanned = 0;
        for (let offset = 0; ; offset += pageSize) {
          const rows = db.prepare(probe.sql).all(from, to, pageSize, offset);
          for (const row of rows) {
            const event = probe.map(row);
            if (event.at < from || event.at > to || !wanted(event)) continue;
            collected.push(event);
            matched += 1;
          }
          scanned += rows.length;
          if (rows.length < pageSize || matched > limit) break;
          if (scanned >= MAX_SCAN_PER_PROBE) {
            scanCut = true;
            status.state = "partial";
            status.reason = `Stopped after examining ${MAX_SCAN_PER_PROBE} rows looking for the requested actor; narrow the range.`;
            break;
          }
        }
      }
      if (status.state === "read") {
        const kept = source.keptSince?.(db, query.now, query.retention ?? {}) ?? null;
        if (kept !== null && from < kept) {
          status.state = "partial";
          status.reason = "The host has already removed older records from this source, so the start of this range is not fully covered.";
        }
      }
      for (const [i, probe] of BOUNDARY_PROBES.entries()) {
        if (probe.source !== source.id || (kinds && !kinds.has(probe.kind))) continue;
        for (const row of db.prepare(probe.sql).all(...boundaryParams(from, BOUNDARY_LIMIT)[i]!)) {
          const event = probe.map(row);
          if (event.at < from && wanted(event)) boundary.push(event);
        }
      }
    } catch (error) {
      status.state = "unreadable";
      status.reason = error instanceof Error ? error.message.slice(0, 160) : "could not be read";
    }
  }

  collected.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const truncated = collected.length > limit || scanCut;
  const events = collected.length > limit ? collected.slice(0, limit) : collected;
  for (const e of events) {
    const s = statuses.get(e.sourceId);
    if (s) s.count += 1;
  }
  const seen = new Set<string>();
  const uniqueBoundary = boundary.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true))).sort((a, b) => a.at - b.at);
  return { from, to, limit, events, boundary: uniqueBoundary, truncated, truncatedAfter: truncated && events.length ? events[events.length - 1]!.at : null, sources: SOURCES.map((s) => statuses.get(s.id)!) };
}
