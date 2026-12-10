# Reliability: health watch, service states and the maintenance report

Branch `claude/reliability`, December 2026. Nothing here changes a machine, a container or a setting. The server
asks the operating system for free space on its own data disk (one `statfs` call a minute, which reads no files);
everything else comes from what Mission Control already records. It writes only to its own notifications inbox.

## Health watch

Every minute the server reads:

| Reading | Problem when | Severity |
|---|---|---|
| Free space on the disk that holds Mission Control's data | Under 15% free, under 5% free | Warning, critical |
| Mission Control's storage budget (database, WAL, pre-restore copy) | Past 256 MB, past 1 GB | Warning, critical |
| Each disk in the Lenovo collector's latest sample | 90% used, 97% used | Warning, critical |
| The Lenovo collector's heartbeat | No report for 15 minutes, or three missed reports if longer (only if it ever reported) | Warning |
| Containers in the Lenovo collector's latest sample | Unhealthy, or restarting | Warning |

Each check gives one of three answers: a problem, a reading that shows no problem, or no reading. No reading is never
turned into a problem, and it never counts as recovery either: a problem stays open until real readings show it has
gone. In particular:

- every figure in a sample is checked again before use (finite, not negative, used no more than the total; a
  container's status must start with a state Docker prints, and its health, if given, must be one Docker knows). A
  disk or container whose figures fail is "not checked", never "fine";
- a disk or container that drops out of the list leaves its problem open (Docker lists running containers only, so
  a container that stopped cannot be told apart from one that was removed);
- disk and container figures come from the newest sample by when the collector took it, not when it arrived, so a
  sample that arrives late never replaces a newer one, after a restart too. They count only if that sample was taken
  within the heartbeat limit. A sample stamped more than five minutes in the future is never chosen. The collector
  keeps its latest 200 samples by arrival and always the newest by collection time, so a burst of late samples cannot
  push the newest out;
- each reading counts once: checking the same stored sample again every minute does not move recovery on, and a
  reading taken before the last one counted (a delayed sample arriving late) is ignored, whether it shows a problem or
  not: a late clear reading cannot start recovery before the last known problem, and a late problem reading cannot
  reopen or worsen one that newer readings have moved past (clear readings keep moving this mark after a problem has
  resolved). A silent collector is judged at the time of the check, and each heartbeat counts as a clear reading
  dated when it arrived;
- a check that cannot run at all breaks every clear spell, as a missing reading does.

Problems go to the Notifications inbox with the source "health", one row per problem. A row's subject comes from the
disk's mount point or the container's name plus a 32-bit hash of the whole name, so two names are very unlikely to
share a row (it is not a guarantee). To keep the
inbox readable:

- a problem is posted when it starts, when it gets worse, and once a day while it lasts. One that eases and rises
  back to the level already posted is posted again once an hour has passed since the last post;
- "Resolved" is posted only after 15 minutes of unbroken clear readings (no gap between them longer than five
  minutes for Mission Control's own readings, or the heartbeat limit for the Lenovo's), so a problem that comes and
  goes is not posted again and again;
- at most six posts in any hour, critical first. The count comes from the event log, so a restart does not reset it.
  Anything over the cap is not queued: it is looked at afresh on the next check, and an escalation held back this
  way is still posted once there is room;
- once recovery is established, "Resolved" stays due while the reading that established it is still fresh (for
  example when the hourly cap or a failed post held it back). If that reading expires before "Resolved" is posted,
  the recovery lapses and has to be shown again by new readings: the conservative choice;
- if a post fails, only the record of what was posted is rolled back; what was seen (a new severity, a broken clear
  spell) is kept;
- a problem that comes back after it was dismissed is shown again (only its own row returns to unread). "Resolved"
  never reopens a row;
- after a restart the watch rebuilds what it posted from its own inbox rows, so a problem that lasts is not posted
  again. Until those rows can be read it posts nothing, and tries again a minute later.

Health notices name mount points and containers, so they are for the operator only: viewers never see them, whatever
their Notifications access. Nothing outside the watch can post with the "health" source.

Health posts may use a reserve of 200 rows past the event and notification budgets, so "storage is full" can still be
posted. The reserve is bounded, and the hourly clean-up of events older than 30 days frees it again.

Preview and simulated servers never post. If the Notifications module is off, nothing is posted and the watch tries
again once it is on. Failures (earlier posts unreadable, readings not taken, inbox off, a post refused) are written to
the server log, at most once every 30 minutes for each of those four kinds. There are no push notifications, so quiet hours are not needed: the inbox is only read when you open it.

Code: `src/lib/mission/resilience/health-watch.ts` (rules and posting policy, no I/O) and
`src/lib/mission/host/health-host.ts` (reads the facts, runs the timer).

## Service states on the kiosk

The kiosk's Services panel takes each service's state from Uptime Kuma's status page first, because Kuma checks the
service from outside. A service Kuma does not watch now takes its state from the Lenovo collector's list of running
containers, matched by the exact names the homelab Compose files create (for example `jellyfin-jellyfin-1`,
`umami-app`, `searxng`). The service's app container decides whether it runs: Healthy, Running, Starting, Paused,
Unhealthy or Restarting. A listed dependency (Umami's database) can only make it look worse. If the database is missing
and the app looks fine, the tile says Incomplete; if the app already looks worse than that, the worse state is shown. "Not running" means Docker listed no running app container for it, which can also mean it is
not installed. The list is used only while the Lenovo's collector is online and Docker was read.

## Logs and disk limits

Container logs were already capped at 10 MB x 3 files (json-file driver) in Mission Control's own Compose file and in
every homelab Compose file. Mission Control writes its log to standard output, so the same cap applies. The Lenovo
collector runs under systemd, so the journal's own limits apply.

## Maintenance report

At the top of the Backups page (operator only). It gathers what the page's checks already found, plus the health
watch's current problems and the checks it could not make, into one verdict (OK, worth a look, needs action) with a short list for each area: disk
and database, backups, configuration, passwords and keys, dependencies and live health. "Save as Markdown" downloads
it. A live capability that is switched on is listed but does not count against the verdict, because it is a choice.
A health check that could not be made is listed as "Not checked" and counts as worth a look, never as fine. A problem
still open in the inbox that this check did not confirm is listed as "Still open, awaiting confirmed recovery", so
the report never says all is well while the inbox says otherwise. The inbox is read separately from the readings,
so open problems are listed even when the readings cannot be taken, and an inbox that cannot be read is listed as
"Not checked" rather than taken as empty. Passwords
and keys that are due or were never recorded count too; procedures marked "(future)" are listed but not counted.

Not covered yet: checking AI providers on a schedule (use Test connections on the Connections page), and checking
packages for newer versions (vulnerabilities are checked by the repository's CI audit).

The subject format changed during review (hashed names). No earlier version of the health watch was ever deployed, so
no stored rows use the old format.
