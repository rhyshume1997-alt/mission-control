# Time machine and Mission Log

A read-only way to look back at what Mission Control has recorded. It is at `/timeline` (operator only, under Today in the sidebar). It never stores anything new except indexes, and it never starts, approves, sends or changes anything.

## What it is

- **Replay, never live.** The page carries a dashed amber "REPLAY — recorded history" banner, a dashed striped frame and a REPLAY tag. The cursor, play, pause, speed and scrub only move a marker over events that were already fetched. Playback makes no request at all (checked in the browser run described under Tests).
- **Only what exists.** Every event comes from one existing row, with its source table and row id, and is marked `confidence: "recorded"`. Nothing is made up to fill a gap.
- **Unknown stays unknown.** A record with a start and an end gives two events. A record with only one gives that one, marked "end unknown" or "start unknown" (it may still be running, or the other half was never recorded or was purged). Replay counts such an item as open with "end unknown"; an end whose start was never recorded is not counted as open.
- **Two times.** `occurredAt` (`at`) is when it happened. `recordedAt` is when Mission Control recorded or received it, shown only where the source keeps both (today the home platform events, observed and received). Everywhere else the page says "recorded time not kept separately".
- **UTC inside, London outside.** Stored and compared times are UTC milliseconds. The page shows Europe/London with the zone named (GMT or BST), so the repeated October hour reads as 01:30 BST then 01:30 GMT.

## Default range

"Last night" is 18:00 to 08:00 London. It ends at the most recent 08:00 London not after now and starts at 18:00 London the evening before. It is 13 hours on the night the clocks go forward, 15 on the night they go back, 14 otherwise.

## Where it reads from

| Source | Table | Events |
| --- | --- | --- |
| Audit log | `audit_log` | owner and service actions |
| Agent tasks | `agent_tasks` | created, started, finished |
| Approvals | `agent_approvals` | asked, decided (given or refused) |
| Reviews | `agent_reviews` | started, concluded |
| Worker leases | `worker_leases` | started, ended |
| Executions | `ws_executions` | started, ended (project subject; the owner's objective is never read) |
| Business audit | `business_audit` | action and outcome only |
| Network | `network_outages` | outage began, ended |
| Hardware | `hardware_events` | recorded gaps and resets |
| Backups | `resilience_backups` | made, checked, rehearsed |
| Incidents | `resilience_incidents`, `resilience_incident_events` | opened, events |
| Security | `sys_incidents`, `sys_incident_events` | opened, resolved, events |
| Commissioning | `commissioning_events` | kind only |
| Home platform | `platform_events` | type, source and severity only |

Not used, on purpose: prompts, task inputs and outputs, chat text, forwarded replies, business rows and payloads. **Ozo's approvals and questions (`ws_ozo_proposals`, `ws_ozo_clarifications`) are not read at all.** They hold the owner's words and are purged after 30 days; the timeline cannot bring them back. Integration status and telemetry readings are computed or sampled live and have no event history, so they are not sources; hardware gaps and network outages are the recorded state changes. A test checks that every statement the reader runs is a `select` and that none mentions Ozo's approval tables or free-text columns.

## Access

Same gate as the office state: a signed-in operator with the agents module on. Anyone else, including a viewer, gets 404. No source is on a viewer route today, so a viewer would see none; the reader itself withholds every source from a non-operator role and names them as withheld (tested).

## API (read only)

- `GET /api/v1/timeline?from&to&kinds&actors&limit` — `from` and `to` are UTC milliseconds or ISO 8601 with an offset; `kinds` and `actors` are comma lists; `limit` is 1 to 5000 (default 5000). The longest range is 31 days. Omitting `from` and `to` gives last night. Validation uses zod; a bad query is a 400. Results are the earliest events first; if more than the limit match, `truncated` is true and `truncatedAfter` says where it stopped.
- `GET /api/v1/mission-log?from&to` — completed tasks (counted), approvals given or refused, failures, infrastructure changes, security incidents and backup results, each linked to its source record. Routine successes are collapsed into counts.
- Any other method is 405. Responses are `no-store` and carry `replay: true`.

**"Nothing notable" is said only when** every source was readable for the range, the host has trimmed nothing from the start of it, and no event was cut off by the limit. Otherwise the log lists the sources it could not read, those withheld, and those already trimmed.

## Indexes (migration 0048, the only new storage)

Each probe is one bounded range scan on one timestamp column, so it needs an index on it; without one a range read would scan the whole table. They are partial where the column can be null and cost a few bytes per row on tables that are already capped. The requirement is no full table scan: a test runs `explain query plan` for every probe (and every replay boundary query) and fails on a scan. An index is kept only where the plan needs it; `ws_executions(updated_at)` was dropped because the existing `state` index serves that probe with a search, and nothing was benchmarked to justify another.

`audit_log(at)`; `agent_tasks(created_at)`, `(started_at)`, `(finished_at)`; `agent_approvals(created_at)`, `(decided_at)`; `agent_reviews(created_at)`, `(updated_at)`; `worker_leases(created_at)`, `(ended_at)`; `ws_executions(created_at)`; `business_audit(at)`; `network_outages(ended)`; `resilience_backups(at)`, `(verified_at)`, `(rehearsed_at)`; `resilience_incidents(opened_at)`; `resilience_incident_events(at)`; `sys_incidents(first_seen)`, `(resolved_at)`; `sys_incident_events(at)`; `commissioning_events(at)`; `platform_events(observed_at)`. Existing indexes already serve `network_outages(started)` and `hardware_events(at)`. The number 0048 may clash with another branch; the name is unique, and the statements are `if not exists`.

Migration 0048 has never been applied to any persistent host (nothing is deployed), so changing the index set needs no removal migration; the indexes are edited in place.

## Retention: what each source already keeps

The timeline adds none. It can only show what survives.

- Audit log: newest 5,000 rows. Agent tasks: newest 5,000. Business audit: newest 5,000. Backups: newest 20. Resilience incidents: newest 500. For these, when the table is full the page marks the source "partial" for any range that starts before the oldest surviving row.
- Platform events: 30 days (partial before that).
- Agent approvals and reviews: kept with their task. Worker leases: kept. Executions: kept with their chat.
- Network outages: the network policy's summary window (read from the policy; 90 days by default) and the newest 1,000 outages. Hardware events: the hardware hourly retention (90 days unless the host overrides it) and the newest 1,000 events. A range that starts at or before the window edge, or at or before the oldest row of a full table, is marked partial (inclusive, since records can share a timestamp).
- Sys incidents: Sys keeps the newest 2,000 resolved incidents **by resolved time** and deletes the rest with their events; a live incident is never deleted (one unseen for 30 days is retired, that is, resolved). So once 2,000 resolved rows exist, the boundary is the oldest resolved time kept, and a range starting at or before it is partial (the check is inclusive, because several incidents can be resolved at the same instant and a deleted one can share the oldest kept time; an old live incident does not move it, and first_seen is not used). Sys also keeps at most 50 recurred, returned or cleared events per incident, deleting the oldest. Sys prunes those by sequence, not by time, so a clock that went backwards would make a timestamp boundary wrong; therefore any incident overlapping the range that has reached the 50-event cap makes the source partial, with no timestamp test. The deletion policy is derived from the code, not recorded: no prune cutoff is stored.
- Ozo approvals and questions: purged after 30 days and not read here.

## Filters

Every probe uses keyset paging (the next page starts after the last time and key seen), so there is no offset that re-walks earlier pages; at most 50,000 returned rows are processed per probe (SQLite may still step over extra index entries to find them). The actor filter is applied while paging, so the limit counts matching events only and a requested actor is never missed behind other actors' rows; `truncated` reflects matching rows. If a probe has to examine 50,000 rows without finding enough matches, that source is marked partial and the result truncated. Replay boundary queries page the same way with the actor filter applied, return at most 500 activities per query, and mark the source partial ("Replay context is incomplete") if more were open or the 50,000-row bound was hit. A source the kind filter leaves out is shown as "Excluded by filter", never "read".

## Universe hook

`replayFrame(events, t)` in `src/lib/mission/timeline/replay.ts` is pure: for time `t` it returns which agents had a recorded open task, lease or review, with `endKnown: false` where the end was never recorded, plus the items that ended later with no recorded start. It uses a recorded end event's `span.otherAt`. The timeline result also carries `boundary`: the real start events (same rows, same record references, earlier than `from`) of tasks, leases and reviews that were open when the range began or ended after it. They are never listed as range events; pass `[...boundary, ...events]` to `replayFrame`. It does not touch `universe-scene.ts`.

## Tests

- `node --test src/lib/mission/timeline/timeline.test.ts`: normaliser, gaps never filled, occurredAt against recordedAt, kind and actor filters, the limit, access, "nothing notable", read-only SQL, index use, last-night ranges on both clock-change nights, the repeated October hour, the skipped March hour, `replayFrame`, playback.
- `node --test src/lib/mission/host/timeline-host.test.ts`: the API (auth, 404 for a viewer, 405, validation) and a runtime regression: reading and replaying, including write verbs, leave every table's row count unchanged and make no home, n8n or global `fetch` call.
- `docs/evidence/timeline-2026-12-11/`: `seed-fixture.ts` (a disposable folder, every row marked FIXTURE) and `capture.mjs` (Playwright against the dev server; asserts the REPLAY banner, unknown ends, playback making no request, filters, no non-GET request, no sideways scroll on a phone).
