# SQLite schema

`0001_init.sql` is the schema the host applies on an empty database.
The running copy is the `0001_init.sql` string in
`src/lib/mission/host/db.ts`. The migrator records applied names in
`schema_migrations`.

`migrations/auth/` belongs to the unused template broker. Mission Control
does not apply those statements to `mission.sqlite`.

Live database files (`data/`, `*.sqlite`, WAL, and SHM) are gitignored.
