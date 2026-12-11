import { MAX_LIMIT, type ReadDb, type SourceId, type SourceStatus, type TimelineEvent, type TimelineQuery, type TimelineResult } from "./types.ts";
import { BOUNDARY_PROBES, KEYS, PROBES, SOURCES, boundaryParams, pageSql, type Probe } from "./sources.ts";

/** The most rows one probe will fetch and process looking for matches. (SQLite may still step over extra index entries to find them.) */
export const MAX_SCAN_PER_PROBE = 50_000;
export const BOUNDARY_LIMIT = 500;

type Scan = { more: boolean; cut: boolean };

/**
 * Pages through one probe with keyset pagination (the next page starts after the last key seen), handing each mapped event to
 * `take`, which says whether it matched. Stops when more than `maxMatches` matched, the rows ran out, or the scan bound was reached.
 */
function scan(db: ReadDb, probe: Probe, base: number[], maxMatches: number, take: (e: TimelineEvent) => boolean): Scan {
  const key = KEYS[probe.kind]!;
  const pageSize = maxMatches + 1;
  let after: unknown[] | null = null;
  let matched = 0;
  let scanned = 0;
  for (;;) {
    // Never ask for more than the rows still allowed under the bound, so a probe processes at most MAX_SCAN_PER_PROBE rows.
    const batch = Math.min(pageSize, MAX_SCAN_PER_PROBE - scanned);
    const rows: any[] = db.prepare(pageSql(probe.sql, key, after !== null)).all(...base, ...(after ?? []), batch);
    for (const row of rows) if (take(probe.map(row))) matched += 1;
    scanned += rows.length;
    if (matched > maxMatches) return { more: true, cut: false };
    if (rows.length < batch) return { more: false, cut: false };
    if (scanned >= MAX_SCAN_PER_PROBE) return { more: false, cut: true };
    const last = rows[rows.length - 1];
    after = key.row.map((name) => last[name]);
  }
}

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
  let cut = false;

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
    const partial = (reason: string) => { if (status.state === "read") { status.state = "partial"; status.reason = reason; } };
    try {
      for (const probe of probes) {
        // The actor filter is applied while paging, so the limit counts matching events only.
        const r = scan(db, probe, [from, to], limit, (e) => {
          if (e.at < from || e.at > to || !wanted(e)) return false;
          collected.push(e);
          return true;
        });
        if (r.cut) { cut = true; partial(`Stopped after examining ${MAX_SCAN_PER_PROBE} rows looking for matches; narrow the range or the filters.`); }
      }
      const kept = source.keptSince?.(db, query.now, query.retention ?? {}) ?? null;
      // Inclusive: records that share the oldest kept timestamp may have been deleted with it.
      if (kept !== null && from <= kept) partial("The host has already removed older records from this source, so the start of this range is not fully covered.");
      const gap = source.coverage?.(db, from, to) ?? null;
      if (gap !== null) partial(gap);
      for (const [i, probe] of BOUNDARY_PROBES.entries()) {
        if (probe.source !== source.id || (kinds && !kinds.has(probe.kind))) continue;
        let kept = 0;
        const r = scan(db, probe, boundaryParams(from)[i]!, BOUNDARY_LIMIT, (e) => {
          if (e.at >= from || !wanted(e)) return false;
          if (kept < BOUNDARY_LIMIT) { boundary.push(e); kept += 1; }
          return true;
        });
        if (r.more || r.cut) partial(`Replay context is incomplete: more than ${BOUNDARY_LIMIT} activities were open when the range began, or the search bound was reached.`);
      }
    } catch (error) {
      status.state = "unreadable";
      status.reason = error instanceof Error ? error.message.slice(0, 160) : "could not be read";
    }
  }

  collected.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const truncated = collected.length > limit || cut;
  const events = collected.length > limit ? collected.slice(0, limit) : collected;
  for (const e of events) {
    const s = statuses.get(e.sourceId);
    if (s) s.count += 1;
  }
  const seen = new Set<string>();
  const uniqueBoundary = boundary.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true))).sort((a, b) => a.at - b.at);
  return { from, to, limit, events, boundary: uniqueBoundary, truncated, truncatedAfter: truncated && events.length ? events[events.length - 1]!.at : null, sources: SOURCES.map((s) => statuses.get(s.id)!) };
}
