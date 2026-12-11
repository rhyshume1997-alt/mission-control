# ntfy: private notifications

Prepared 11 December 2026; **not installed, no installer yet.** Run once in throwaway Docker on a PC with the pinned image
(v2.38.4): healthy; an anonymous publish and an anonymous read both got 403; sign-up was refused (400); a user with a grant on `mc-*`
could publish (200) and read back a message with its priority and tags; the same user was refused (403) on another topic; a wrong
password got 401. Not run on the Lenovo, not published with Tailscale Serve, no phone tested.

## Owner steps (OWNER APPROVAL REQUIRED; none were run)

1. `sudo install -d -m 0755 /etc/homelab-ntfy && sudo cp deploy/homelab/ntfy/server.yml /etc/homelab-ntfy/server.yml`, then set `base-url` to the
   tailnet address you will publish.
2. `sudo docker volume create ntfy_ntfy-data && sudo docker run --rm -v ntfy_ntfy-data:/d alpine:3.20 chown 10070:10070 /d`
3. `sudo docker compose -f deploy/homelab/ntfy/compose.yml up -d`
4. Users (the password is asked for; never put it on a command line):
   `sudo docker exec -it ntfy-ntfy-1 ntfy user add --role=user mc-publisher` then `... ntfy access mc-publisher "mc-*" write-only`;
   and one for your phone: `ntfy user add you` then `ntfy access you "mc-*" read-only`.
5. `sudo tailscale serve --bg --https=10443 http://127.0.0.1:2586` (check the Serve status first, as the other installers do).
6. Rollback: `sudo tailscale serve --https=10443 off`, then `sudo docker compose -f deploy/homelab/ntfy/compose.yml down`. The volume (users,
   cache) is kept.
Before and after each step: `tailscale status` still shows this machine and SSH from your other device still works.

## Topics: category and severity

One topic per category, so you can mute a category without muting the rest. Severity is ntfy's priority (1 to 5) plus a tag.

| Topic | Used for | Priorities used |
|---|---|---|
| `mc-critical` | something is down or data is at risk (a backup failed, disk past 90%, a service unhealthy) | 5 (urgent), tag `rotating_light` |
| `mc-warning` | needs attention soon (backup late, disk past 80%, a certificate near expiry) | 4 (high), tag `warning` |
| `mc-info` | a job finished, a daily digest | 3 (default) or 2 (low), tag `white_check_mark` |
| `mc-agents` | an agent has a result or needs a decision | 3 |

## What a notification may contain

- **Never a secret**: no password, token, key, passphrase, full URL with a token, customer data or price. A title and one plain
  sentence ("n8n backup is 2 days old").
- **Only a link to an authenticated Mission Control view** (for example the Mission Control address on your tailnet and the page path).
  Opening it needs your Mission Control login, so a notification read over someone's shoulder or by a stolen phone shows no data.
- Attachments are off (`attachment-cache-dir` empty), so a file can never travel in a notification.
- The publisher account can only write to `mc-*`; the phone account can only read. A leaked publisher password cannot read history.

## iOS background delivery: an owner decision (left off)

On iPhone the app cannot hold its own connection in the background; instant delivery needs a poke from Apple's push service, and only
the ntfy.sh service can send it. The setting is `upstream-base-url: "https://ntfy.sh"` (commented out in `server.yml`). With it on, this
server tells ntfy.sh, for each message, the message ID and a hash of the topic name, plus this server's address; the title, body, tags
and links stay on this server and the app fetches them from here. So the relay learns that a message arrived and when, not what it said.
With it off, iOS gets messages when the app is opened and by iOS background refresh, which can be minutes late. Android needs no relay.
Choose once; changing it later is one line and a restart (`docker compose restart ntfy`).
