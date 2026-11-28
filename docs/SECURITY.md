# Security

The dashboard is private. Do not put it on a public port.

- Operators sign in with an email and password. The hash is scrypt. The session cookie is httpOnly.
- Viewers can read. They cannot change the profile, register a collector, or restore the database.
- Cookie mutations require `X-MC-Request: 1`.
- Collector tokens are shown once and stored as SHA-256. Revoking a token rejects later posts.
- Failed sign-ins are rate limited per email and client IP.
- Restore requires the confirmation header `RESTORE` and a SQLite file that passes `integrity_check`.
- The admin switch cannot send a command. There is no command channel.
- Forms still reject API keys and links that contain a username or password.
- The dashboard container does not receive the Docker socket.
- `MC_PREVIEW_SESSION=1` must not be set on the Lenovo. The container entrypoint exits if it is.
- Do not commit `collector.json`, `data/`, or passwords.
- Google, X, GitHub, Stripe, and customer systems are not connected.
- Monitoring stays separate from administration. A collector token cannot wake a host.
