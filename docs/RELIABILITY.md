# Reliability: health watch, service states and the maintenance report

Branch `claude/reliability`, December 2026. Nothing here changes a machine, a container or a setting. Each part only
reads what Mission Control already records and writes to its own notifications inbox.

## Health watch

Every minute the server reads:

| Reading | Problem when | Severity |
|---|---|---|
| Free space on the disk that holds Mission Control's data | Under 15% free, under 5% free | Warning, critical |
| Mission Control's storage budget (database, WAL, pre-restore copy) | Past 256 MB, past 1 GB | Warning, critical |
| Each disk in the Lenovo collector's latest sample | 90% used, 97% used | Warning, critical |
| The Lenovo collector's heartbeat | No report for 15 minutes (only if it ever reported) | Warning |
| Containers in the Lenovo collector's latest sample | Unhealthy, or restarting | Warning |

A reading that cannot be read is left out. It is never turned into a problem, and while the Lenovo is silent its old
disk reading is not used.

Problems go to the Notifications inbox with the source "health", one row per problem. To keep the inbox readable:

- a problem is posted when it starts, when it gets worse, and once a day while it lasts;
- "Resolved" is posted only after the problem has been clear for 15 minutes, so a problem that comes and goes is not
  posted again and again;
- at most six posts an hour, critical first; the rest wait for a later minute;
- a problem that comes back after it was dismissed is shown again (its row returns to unread). "Resolved" never
  reopens a row;
- after a restart the watch rebuilds what it posted from its own inbox rows, so nothing is posted twice.

Preview and simulated servers never post. If the Notifications module is off, nothing is posted and the watch tries
again once it is on. There are no push notifications, so quiet hours are not needed: the inbox is only read when
you open it.

Code: `src/lib/mission/resilience/health-watch.ts` (rules and posting policy, no I/O) and
`src/lib/mission/host/health-host.ts` (reads the facts, runs the timer).

## Service states on the kiosk

The kiosk's Services panel takes each service's state from Uptime Kuma's status page first, because Kuma checks the
service from outside. A service Kuma does not watch now takes its state from the Lenovo collector's list of running
containers: Healthy, Running, Starting, Paused, Unhealthy, Restarting or Stopped, the worst of its containers (for
example Umami and its database). "Not running" means Docker listed no running container for it, which can also mean
it is not installed. The list is used only while the Lenovo's collector is online and Docker was read.

## Logs and disk limits

Container logs were already capped at 10 MB x 3 files (json-file driver) in Mission Control's own Compose file and in
every homelab Compose file. Mission Control writes its log to standard output, so the same cap applies. The Lenovo
collector runs under systemd, so the journal's own limits apply.

## Maintenance report

At the top of the Backups page (operator only). It gathers what the page's checks already found, plus the health
watch's current problems, into one verdict (OK, worth a look, needs action) with a short list for each area: disk
and database, backups, configuration, passwords and keys, dependencies and live health. "Save as Markdown" downloads
it. A live capability that is switched on is listed but does not count against the verdict, because it is a choice.

Not covered yet: checking AI providers on a schedule (use Test connections on the Connections page), and checking
packages for newer versions (vulnerabilities are checked by the repository's CI audit).
