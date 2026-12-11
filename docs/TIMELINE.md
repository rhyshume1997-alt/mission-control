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

Each probe is one bounded range scan on one timestamp column, so each needs an index on it; without them a range read would scan the whole table. They are partial where the column can be null. They cost a few bytes per row on tables that are already capped. A test runs `explain query plan` for every probe and fails on a table scan.

`audit_log(at)`; `agent_tasks(created_at)`, `(started_at)`, `(finished_at)`; `agent_approvals(created_at)`, `(decided_at)`; `agent_reviews(created_at)`, `(updated_at)`; `worker_leases(created_at)`, `(ended_at)`; `ws_executions(created_at)`, `(updated_at)`; `business_audit(at)`; `network_outages(ended)`; `resilience_backups(at)`, `(verified_at)`, `(rehearsed_at)`; `resilience_incidents(opened_at)`; `resilience_incident_events(at)`; `sys_incidents(first_seen)`, `(resolved_at)`; `sys_incident_events(at)`; `commissioning_events(at)`; `platform_events(observed_at)`. Existing indexes already serve `network_outages(started)` and `hardware_events(at)`. The number 0048 may clash with another branch; the name is unique, and the statements are `if not exists`.

## Retention: what each source already keeps

The timeline adds none. It can only show what survives.

- Audit log: newest 5,000 rows. Agent tasks: newest 5,000. Business audit: newest 5,000. Backups: newest 20. Resilience incidents: newest 500. For these, when the table is full the page marks the source "partial" for any range that starts before the oldest surviving row.
- Platform events: 30 days (partial before that).
- Agent approvals and reviews: kept with their task. Worker leases: kept. Executions: kept with their chat.
- Network outages and hardware events: the policy and hardware retention windows, plus row caps. The page states this; it cannot tell exactly where the cut is, so "nothing notable" is never claimed beyond what can be checked.
- Sys incidents: resolved incidents up to Sys's limit; live ones not seen for Sys's inactivity window are retired.
- Ozo approvals and questions: purged after 30 days and not read here.

## Universe hook

`replayFrame(events, t)` in `src/lib/mission/timeline/replay.ts` is pure: for time `t` it returns which agents had a recorded open task, lease or review, with `endKnown: false` where the end was never recorded, plus the items that ended later with no recorded start. It uses a recorded end event's `span.otherAt`, so a range that starts mid-task still works. It does not touch `universe-scene.ts`.

## Tests

- `node --test src/lib/mission/timeline/timeline.test.ts`: normaliser, gaps never filled, occurredAt against recordedAt, kind and actor filters, the limit, access, "nothing notable", read-only SQL, index use, last-night ranges on both clock-change nights, the repeated October hour, the skipped March hour, `replayFrame`, playback.
- `node --test src/lib/mission/host/timeline-host.test.ts`: the API (auth, 404 for a viewer, 405, validation) and a runtime regression: reading and replaying, including write verbs, leave every table's row count unchanged and make no home, n8n or global `fetch` call.
- `docs/evidence/timeline-2026-12-11/`: `seed-fixture.ts` (a disposable folder, every row marked FIXTURE) and `capture.mjs` (Playwright against the dev server; asserts the REPLAY banner, unknown ends, playback making no request, filters, no non-GET request, no sideways scroll on a phone).
