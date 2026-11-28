# SQLite migrations

The authoritative ordered migrations are embedded in `src/lib/mission/host/db.ts`.
The Node host applies them when opening the application database. It records
migration names in `schema_migrations` under a SQLite write transaction.
Keep existing migrations immutable and append new numbered entries.

Grok's legacy Postgres tooling has no application startup or build entry point.
