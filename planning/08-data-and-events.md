# Data architecture

## Authority

`src/lib/mission/host/db.ts` remains the only migrator. The next change is `0002_...` in that list, applied in a transaction, with unknown versions refused. Do not put Mission Control SQL back under `migrations/`, and do not restore Postgres.

SQLite stays. A second database has to earn its place with a measured failure: lock time, file size, or a query the planner cannot answer. Vector search, if added, is an extension or a table in this file first.

## Event envelope

New history uses one shape:

- `id`
- `type`
- `source`
- `observed_at` and `received_at`
- `severity`
- `device_id` and `project_id`, nullable
- `correlation_id`
- `payload_version`
- `payload` JSON

Sources are named: `collector`, `home_assistant`, `tailscale`, `ollama`, `n8n`, `restic`, `operator`. Demonstration rows are not written into this table.

## Retention

| Series | Hot detail | Then | Drop |
| --- | --- | --- | --- |
| Collector samples | Current v0.1.0 caps until a release raises them on purpose | — | Cap stays unless a decision changes it |
| Availability | 1 minute for 48 hours | 5 minute, then hourly | Raw after 14 days, hourly for 400 days |
| Speed tests | Every run | — | 400 days |
| Solar and house energy | 1 minute for 7 days if the sensor is that fine | 15 minute, then hourly, plus daily kWh | Raw after 14 days |
| Notifications and approvals | Full row | — | Operator-controlled, default 400 days |
| Conversations | Until you delete them | — | Deletion removes the row |
| Knowledge chunks | Until the source is removed | — | With the source |
| Audit | Existing 5,001 cap | Export before raising it | Do not lift the cap silently |

Aggregates store the method (sum, mean, max) and the count of gaps. A gap is not a zero.

## Budgets

Alert when `mission.sqlite` passes 256 MB and refuse optional ingest when it passes 1 GB. The pre-restore file counts toward the same disk budget. WAL and SHM are part of the live set and are not copied alone.

## Backups of this file

The existing `mc-maintenance.mjs` snapshot remains the application backup. It is not the house backup. Restic, when added, includes that snapshot plus the configuration files, and excludes live WAL sidecars by using the snapshot API rather than copying the file while it is being written.
