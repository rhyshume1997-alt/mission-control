# Sys: coverage, rules and incidents

Branch `claude/sys-security`, built on production RC2 (`c4df38e`). Status: **built and tested with fixtures and temporary
databases; not yet run against a live Mission Control.** Live readings were taken on the desktop, unelevated and read
only, to fix the shapes (7 December 2026). Nothing was read from the Lenovo: agents do not SSH to it.

Sys is the security officer. He reports what Mission Control can measure, keeps three kinds of finding apart (confirmed
threat, unusual activity, monitoring unavailable), and never says a machine is secure. He changes nothing: not
Defender, not the firewall, not Tailscale, not any setting. Any remedy is the owner's to make.

## Coverage matrix

"Live" means real data reaches Mission Control as soon as the source exists, with nothing further to switch on.
"Fixture only" means the collector and host code are built and tested against recorded shapes, but Mission Control has
not yet received a live reading (it needs the owner to enable the section in a `collector.json`). "Unavailable" means
Sys cannot collect it today, and the rule says so instead of staying silent.

| Source | Collected | How | Needs admin | Status |
| --- | --- | --- | --- | --- |
| Defender status | yes | Windows collector, `Get-MpComputerStatus` | no | fixture only (read live on the desktop) |
| Defender detection history | yes | Windows collector, `Get-MpThreatDetection`, counts only (total, last 24 h, not dealt with, failed actions, latest time) | no | fixture only (read live: 0 detections) |
| Registered antivirus and firewall products | yes | Windows collector, `root/SecurityCenter2` names only | no | fixture only |
| Windows Firewall profiles | yes | Windows collector, `Get-NetFirewallProfile` / `Get-NetFirewallSetting` (active store) | no | fixture only |
| System log: service installed (7045), log cleared (104), unexpected shutdown (6008) | yes | Windows collector, counts over 24 h | no | fixture only |
| Defender Operational: 1116, 1117, 5001 | yes | Windows collector, counts | no | fixture only |
| Firewall log: setting changed (2083) | yes | Windows collector, counts | no | fixture only |
| Security log: 4625, 4740, 4720, 4732, 4719 | no | would be `Get-WinEvent` | **yes** | unavailable: reported as "needs admin", never as zero, not escalated |
| Sysmon Operational: events 1, 3, 6 | yes, if installed | Windows collector, `Image` and `Signed` fields only | **yes** (to install; reading needs Event Log Readers) | unavailable: Sysmon is not installed (see [SYSMON.md](SYSMON.md)) |
| Tailnet devices | yes | any collector with `sysSources.tailnet`: `tailscale status --json` (ID, name, DNS label, OS, online, self, created) | no | fixture only (read live on the desktop: 4 devices) |
| Listening ports on the Lenovo | yes | Ubuntu collector with `sysSources.listeningPorts`: `/proc/net/tcp`, `tcp6`, `udp`, `udp6` (protocol, port, scope) | no | fixture only (not run on the Lenovo) |
| Uptime Kuma service status | yes | Ubuntu collector, Kuma's public status page | no | fixture only (Kuma not installed yet) |
| AdGuard Home blocked threats | no | no reader built: AdGuard is not installed | no | unavailable |
| Mission Control failed sign-ins | yes | Mission Control's audit log (`Sign-in failed`) | no | live |
| Agent gate refusals | yes | audit log (`Agent action refused (gate closed)`) | no | live |
| Agent permission refusals | yes | worker job logs, lines starting `Security: permission refused:` | no | live |
| Refused worker and collector credentials | yes | counted when a bearer credential is refused (new: 5-minute buckets, kept 7 days, no credential stored) | no | live |
| Agent budget limits | yes | agent task events (`budget_overrun`, blocked at budget) | no | live (AI workspace monthly-cap refusals are not recorded durably yet) |
| Backups | yes | Mission Control's backup records: age, verification, rehearsal | no | live (Mission Control's own backups only) |
| Collector heartbeats | yes | collector registry | no | live |

Not collected and never will be: passwords, keystrokes, clipboard, message contents, encrypted payloads, command lines,
file hashes, user names, IP addresses of connections. Sysmon itself writes command lines to the desktop's own log; the
collector does not read them (see SYSMON.md).

The same matrix is shown on the Security page with a live column (receiving, stopped, not connected, not available) and
served at `GET /api/v1/sys/rules` (`coverage`). Source: `src/lib/mission/sys/coverage.ts`.

## Rules

Ruleset `2026-12-07.1`, every rule version 1, in `src/lib/mission/sys/rules.ts`. The engine (`src/lib/mission/sys/engine.ts`)
is pure and deterministic: no AI, no clock of its own, no input other than what the host gathered. Each run reports an
outcome for every rule: **raised**, **nothing found**, **could not check** (the source is connected but not readable, or
a list is unapproved) or **not collected** (no source). A stopped source is a finding in its own right, never silence.

| Rule | Title | Severity | Classification | Source |
| --- | --- | --- | --- | --- |
| `defender.detection` | Defender detected malware or unwanted software | high | confirmed threat | defender |
| `defender.unresolved` | A Defender detection was not dealt with | critical | confirmed threat | defender |
| `defender.protection_off` | Defender real-time protection is off with no other antivirus registered | high | unusual activity | defender |
| `defender.signatures_old` | Defender signatures are out of date | medium | unusual activity | defender |
| `firewall.active_profile_off` | Windows Firewall is off for a profile in use | high | unusual activity | firewall |
| `firewall.inactive_profile_off` | Windows Firewall is off for a profile not in use | low | unusual activity | firewall |
| `windows.log_cleared` | A Windows event log was cleared | high | unusual activity | windows_events |
| `windows.security_config_changed` | Windows security settings changed | medium | unusual activity | windows_events |
| `windows.service_installed` | A Windows service was installed | low | unusual activity | windows_events |
| `windows.log_disabled` | A Windows log Sys reads is turned off | medium | monitoring unavailable | windows_events |
| `sysmon.user_writable_program` | A program ran from a user-writable folder | medium | unusual activity | sysmon |
| `sysmon.unsigned_driver` | An unsigned driver was loaded | high | unusual activity | sysmon |
| `ports.new_listening_port` | A port is listening that is not on the approved list | medium | unusual activity | listening_ports |
| `tailnet.unfamiliar_device` | A device on the tailnet is not on the approved list | high | unusual activity | tailnet |
| `kuma.service_down` | A monitored service is down | medium | unusual activity | kuma |
| `adguard.blocked_threat_spike` | AdGuard blocked an unusual number of threat domains | medium | unusual activity | adguard |
| `auth.repeated_failed_logins` | Repeated failed sign-ins to Mission Control | high | unusual activity | mc_audit |
| `agents.permission_refused` | An agent tried something it is not allowed to do | medium | unusual activity | worker_logs |
| `agents.gate_refused` | An agent action was refused because its gate is closed | low | unusual activity | mc_audit |
| `workers.credential_refused` | A worker credential was refused | medium | unusual activity | credential_signals |
| `collectors.credential_refused` | A collector credential was refused | medium | unusual activity | credential_signals |
| `budget.limit_hit` | An agent task hit its budget limit | low | unusual activity | agent_budgets |
| `backups.failed` | The latest backup failed its check | high | unusual activity | backups |
| `backups.stale` | No recent backup | medium | monitoring unavailable | backups |
| `collector.silent` | A collector has gone silent | high | monitoring unavailable | collectors |
| `source.windows_security_unavailable` | The desktop security reading has stopped | medium | monitoring unavailable | defender |
| `source.kuma_unavailable` | Uptime Kuma monitoring has stopped | medium | monitoring unavailable | kuma |
| `source.inventory_unavailable` | The tailnet or port inventory has stopped | medium | monitoring unavailable | tailnet |

Thresholds (`thresholds` in engine.ts): 5 failed sign-ins in 15 minutes or 10 in 24 hours; backups stale after 7 days;
a collector is silent after 6 missed intervals and never sooner than 5 minutes; signatures old after 7 days. Defender in
passive mode with another antivirus registered is not "protection off"; the outcome note names the other product.

Each rule carries its evidence fields and a recommended first step for the owner. None of the steps is automatic.

## Incidents

Migration `0029_sys_incidents.sql` (additive: new tables only, plus an index on `worker_logs(at)`). Store:
`src/lib/mission/host/sys-store.ts`.

- A finding's fingerprint is its rule and subject. While an incident for that fingerprint is open or acknowledged, a
  repeat is the same incident: a new observation adds an occurrence; the same observation does not.
- When the condition is no longer seen, the incident is marked "no longer seen" but **stays open** until the owner
  resolves it. If the rule could not check, nothing is assumed. If the condition comes back it counts as a new occurrence.
- After the owner resolves an incident, a recurrence opens a new incident whose history says which one it followed.
- States: open, acknowledged, resolved (open to acknowledged or resolved; acknowledged to resolved or back to open;
  resolved is final). Every change is in the incident's history and in Mission Control's audit log.
- High and critical incidents, when opened or seen again after clearing, go to the Notifications inbox (source `sys`,
  type `sys.incident`) if the notifications module is on.
- Bounds: 2,000 resolved incidents kept; open ones are never pruned; 50 recurrence entries per incident; 600 inventory
  readings per collector; 60 daily briefings; 500 relays.

## Daily briefing

Built deterministically on every run and stored per day: new incidents in the last 24 hours by severity, open incidents
by severity, resolved in 24 hours, monitoring gaps (rules that could not check or have no source) and what changed since
yesterday's briefing. The headline never says "clean" or "secure".

## Relays to Ozo

From an incident, the owner can ask Sys to suggest an investigation. Sys writes a fixed brief from the stored evidence
(quoted as data, with "do not take any action"). It is a **proposal**: nothing is sent and no agent runs until the owner
approves it, and even then the owner copies the brief to Ozo. Sys does not start missions or agent tasks itself, because
missions can make web searches from model-written queries, which could carry incident evidence off the machine.
Starting an approved, local-only investigation automatically is remaining work.

## Owner-approved lists

"Unfamiliar" needs a list the owner has reviewed. For tailnet devices, listening ports and (with Sysmon) programs in
user folders, the Security page shows what Sys has actually seen; the owner approves entries one by one, or marks the
list reviewed with none. Only entries Sys has seen can be approved. Until a list has been reviewed once, its rule reports
"could not check".

## HTTP

All under `/api/v1/sys/`, operator only (anyone else gets 404). Writes need the same-origin header and a matching Origin,
and are refused for preview sessions.

| Method | Path | Body |
| --- | --- | --- |
| GET | `state` | runs the rules, returns outcomes, live coverage, briefing, open incidents, lists, inventory, relays |
| GET | `briefing`, `rules`, `incidents?state=&severity=`, `incidents/:id` | |
| PUT | `incidents/:id` | `{ state, note? }` |
| POST | `incidents/:id/relay` | `{}` |
| POST | `relays/:id` | `{ approve }` |
| POST | `baselines/:kind` | `{ keys }` (kind: `tailnet_device`, `listening_port`, `program`) |
| POST | `baselines/:kind/remove` | `{ key }` |

The host also runs the rules every 60 seconds.

### Office signal

`GET /api/v1/office/state` has a `sys` field for the office:

```ts
sys: { openIncidents: number; highestSeverity: "info" | "low" | "medium" | "high" | "critical" | null; confirmedThreat: boolean; monitoringUnavailable: boolean }
```

It counts incidents in the **open** state only (acknowledged ones are not counted), and carries no free text. Type:
`SysOfficeSignal` in `src/lib/mission/sys/rules.ts`.

## Collector configuration (owner)

Both sections are off unless present in `collector.json`:

```json
"windowsSecurity": { "intervalSec": 300 },
"sysSources": { "intervalSec": 300, "tailnet": true, "listeningPorts": true }
```

`listeningPorts` works on Linux only (the desktop reports it unavailable). Reinstall or restart the collector after
editing. Readings are refused and recorded as refused when they do not match the expected shape exactly.

## Tests (7 December 2026, Windows 11, Node 22.23.5, Python 3.15.2)

| Command | Result |
| --- | --- |
| `python -m unittest discover -s .` (in `collectors/`) | 150 tests, OK |
| `node --test src/lib/mission/sys/engine.test.ts` | 25 pass, 0 fail (every rule: raised, clear, could not check or not collected) |
| `node --test src/lib/mission/sys/sources.test.ts src/lib/mission/host/sys.test.ts` | 12 pass, 0 fail (migration 0029 on an existing database, deduplication, routes, notifications, relays, inventory, refused credentials) |
| `node --test` on the affected host and sys suites (agents-store, agents-worker, hardware-history, monitoring, ozo, platform, resilience-host, windows-security, workspace-missions, workspace, `sys/*.test.ts`) | 180 tests, 179 pass, then the one failure (a hard-coded migration list in hardware-history.test.ts) fixed and that file re-run: 14 pass, 0 fail |
| `npx vite build` | built (regenerates `src/routeTree.gen.ts` for `/security`) |
| `tsc --noEmit -p .` | no errors |

NOT RUN: the full `npm test` suite and the browser and e2e checks of the Security page (shared machine, heavy steps
limited to one at a time; the page was compiled and typechecked but not opened in a browser). Nothing has run against a
live Mission Control or the Lenovo.
