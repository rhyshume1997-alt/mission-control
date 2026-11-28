# Architecture

TanStack Start, React, TypeScript, and Tailwind are the application. SQLite through Node's built-in driver is the database. Postgres was not added. The Lenovo has 8GB of RAM.

The browser keeps a Zustand cache. A signed-in session syncs one shared profile: layout, devices, businesses, and tablet preferences. Telemetry is stored only on the server.

Collectors are Python programs on the machine they measure. They post JSON with a bearer token. A missing sensor is null. The dashboard never mounts the Docker socket. The Ubuntu collector may call the `docker` CLI on the host and records an error when that fails.

`MC_PREVIEW_SESSION=1` is a sandbox convenience. Production refuses it.

See `docs/HANDOVER.md` for the API, file map, and what is still outstanding.
