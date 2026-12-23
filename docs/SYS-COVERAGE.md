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
| Registered antivirus and firewall products | yes | Windows collector, `root/SecurityCenter2`: names, and each antivirus product's `productState` (bits 12 to 15: on; bits 4 to 7: definitions current) | no | fixture only (read live: Windows Defender 393472 = 0x060100, off, current; Norton 360 for Gamers 331792 = 0x051010, on, definitions **out of date** by this decode) |
| Detections by another antivirus product (Norton) | no | no reader: Security Center says only whether a product is on and current | no | unavailable: reported as monitoring unavailable, never as clean |
| Windows Firewall profiles | yes | Windows collector, `Get-NetFirewallProfile` / `Get-NetFirewallSetting` (active store) | no | fixture only |
| System log: service installed (7045), log cleared (104), unexpected shutdown (6008) | yes | Windows collector, counts over 24 h | no | fixture only |
| Defender Operational: 1116, 1117, 5001 | yes | Windows collector, counts | no | fixture only |
| Firewall log: setting changed (2083) | yes | Windows collector, counts | no | fixture only |
| Security log: 4625, 4740, 4720, 4732, 4719 | no | would be `Get-WinEvent` | **yes** | unavailable: reported as "needs admin", never as zero, not escalated |
| Sysmon Operational: events 3 and 6 (event 1 only if the owner opts in) | yes, if installed | Windows collector, event property selector: event ID, `Image` and `Signed` only, never the whole event | **yes** (to install; reading needs Event Log Readers) | unavailable: Sysmon is not installed (see [SYSMON.md](SYSMON.md)) |
| Tailnet devices | yes | any collector with `sysSources.tailnet`: `tailscale status --json` (ID, name, DNS label, OS, online, self, created) | no | fixture only (read live on the desktop: 4 devices) |
| Listening ports on the Lenovo | yes | Ubuntu collector with `sysSources.listeningPorts`: `/proc/net/tcp`, `tcp6`, `udp`, `udp6` (protocol, port, scope) | no | fixture only (not run on the Lenovo) |
| Uptime Kuma service status | yes | Ubuntu collector, Kuma's public status page | no | fixture only (Kuma not installed yet) |
| AdGuard Home blocked threats | no | no reader built: AdGuard is not installed | no | unavailable |
| Mission Control failed sign-ins | yes | Mission Control's audit log (`Sign-in failed`) | no | live |
| Agent gate refusals | yes | audit log (`Agent action refused (gate closed)`) | no | live |
| Agent permission refusals | yes | worker job logs, lines starting `Security: permission refused:` | no | live |
| Refused worker and collector credentials | yes | counted in memory when a bearer credential is refused, written by the evaluation timer in 5-minute buckets, kept 7 days, no credential stored | no | live |
| Agent budget limits | yes | agent task events (`budget_overrun`, blocked at budget) | no | live (AI workspace monthly-cap refusals are not recorded durably yet) |
| Backups | yes | Mission Control's backup records: age, verification, rehearsal | no | live (Mission Control's own backups only) |
| Collector heartbeats | yes | collector registry | no | live |

Not collected and never will be: passwords, keystrokes, clipboard, message contents, encrypted payloads, command lines,
file hashes, user names, IP addresses of connections. The reviewed Sysmon configuration records no process starts, so
no command lines are written; if the owner opts in, Sysmon writes them to the desktop's own log and the collector still
renders only the event ID, `Image` and `Signed` (see SYSMON.md).

The same matrix is shown on the Security page with a live column (receiving, stopped, not connected, not available) and
served at `GET /api/v1/sys/rules` (`coverage`). Source: `src/lib/mission/sys/coverage.ts`.

## Rules

Ruleset `2026-12-07.3` in `src/lib/mission/sys/rules.ts`. The engine (`src/lib/mission/sys/engine.ts`)
is pure and deterministic: no AI, no clock of its own, no input other than what the host gathered. Each run reports an
outcome for every rule: **raised**, **nothing found**, **could not check** (the source is connected but not readable, or
a list is unapproved) or **not collected** (no source). A stopped source is a finding in its own right, never silence.

| Rule | Title | Severity | Classification | Source |
| --- | --- | --- | --- | --- |
| `defender.detection` | Defender detected malware or unwanted software | high | confirmed threat | defender |
| `defender.unresolved` | A Defender detection was not dealt with | critical | confirmed threat | defender |
| `defender.protection_off` | No antivirus is providing real-time protection | high | unusual activity | defender |
| `antivirus.definitions_old` | The antivirus in use reports out-of-date definitions | medium | unusual activity | security_center |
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
| `sys.incident_overflow` | Sys could not record every finding | high | monitoring unavailable | collectors |

Every rule is version 1 except `defender.protection_off` (version 2: judged by whether any registered antivirus is on)
and `tailnet.unfamiliar_device`, `kuma.service_down` and `sysmon.user_writable_program` (version 2: their summaries no longer carry the device name, monitor name or program path, and their subjects use the
monitor id or a hash of the path).

Thresholds (`thresholds` in engine.ts): 5 failed sign-ins in 15 minutes or 10 in 24 hours; backups stale after 7 days;
a collector is silent after 6 missed intervals and never sooner than 5 minutes; signatures old after 7 days.

Antivirus in use. Windows Security Center's `productState` is decoded (bits 12 to 15: 1 on, 0 off; bits 4 to 7: 0
definitions current, 1 out of date; anything else "not known"). Defender in passive mode while another registered
antivirus is on is expected, not a finding. Sys raises `defender.protection_off` only if no registered antivirus is on,
and `antivirus.definitions_old` if the one in use reports out-of-date definitions. When another product is in use, its
own detection history cannot be read, so `defender.detection` reports **could not check** (a briefing gap) even when
Defender's records are empty. The coverage view says it in plain words, for example "Norton 360 for Gamers primary (on,
up to date), Defender passive". Product names appear only there and in evidence.

The desktop as read on 7 December 2026: Norton's productState is 331792 (0x051010). Bits 4 to 7 are 1, which this
decode (and the usual reading of Security Center states, where a low byte of 0x10 means out of date) treats as
**definitions out of date**, so Sys raises `antivirus.definitions_old` (medium) on that reading. If Norton itself says
it is up to date, that disagreement is worth noting: Sys reports what Security Center says.

Each rule carries its evidence fields and a recommended first step for the owner. None of the steps is automatic.

## Incidents

Migration `0029_sys_incidents.sql` (additive: new tables only, plus an index on `worker_logs(at)`). Store:
`src/lib/mission/host/sys-store.ts`.

- A finding's fingerprint is its rule and subject. While an incident for that fingerprint is open or acknowledged, a
  repeat is the same incident: a new observation adds an occurrence; the same observation does not.
- **Clearing is per collector and per subject.** Each run records the scopes it observed completely (for example
  `windows.log_cleared|desktop:<collector>` or `tailnet.unfamiliar_device|device:`). An incident is marked "no longer
  seen" only when a fresh, complete negative observation covers its own subject. A partial or capped count, a truncated
  list, a stopped source or another collector's clear proves nothing, and nothing is assumed. Consequence: rules that
  depend on the Security log (`windows.log_cleared` for event 1102, `windows.security_config_changed` for 4719) can raise
  from the System and Firewall logs but **cannot clear** without administrator rights to read the Security log.
- A cleared incident **stays open** until the owner resolves it. If the condition comes back it is a new occurrence.
- After the owner resolves an incident, the same unchanged observation does **not** reopen it. Only a new observation, or
  the condition returning after a verified clear, opens a new incident whose history says which one it followed.
- States: open, acknowledged, resolved (open to acknowledged or resolved; acknowledged to resolved or back to open;
  resolved is final). Every change is in the incident's history and in Mission Control's audit log.
- **Bounded.** The engine emits at most 20 findings per rule per run. The store keeps at most 300 live incidents in all
  and 40 per rule. When a budget is full, the oldest incident of equal or lower severity that is no longer seen is
  retired to make room (clearing runs first, so incidents proved gone free their place in the same run); otherwise the
  finding is dropped and counted in one fixed incident, `sys.incident_overflow` (high, monitoring unavailable), so a
  source inventing new identities cannot fill the store and the overflow is never silent.
- **Retention.** A live incident not seen for 30 days, whether cleared or simply no longer reported, is retired (resolved
  by Sys, with a "retired" entry in its history). Anything still being seen is never retired. 2,000 resolved incidents
  kept; 50 recurrence entries per incident; 600 inventory readings per collector; 60 daily briefings; 500 relays;
  1,000 automatic notices; 500 finished investigations.
- **Collector text stays in the evidence.** Titles, summaries, outcome notes, the briefing and notifications use Sys's
  own words and closed codes only (failure reasons are a fixed list; a device's OS is one of `windows`, `linux`, `macOS`,
  `iOS`, `android`, `other`, `unknown`). Tailnet names and DNS labels, Kuma monitor names, antivirus product names and
  program paths appear only in an incident's evidence, rendered as text and capped.
- **One evaluator.** A run takes `BEGIN IMMEDIATE` before reading any input and holds it until incidents, briefing and
  snapshot are written; a run that finds the database held does nothing and reports busy.

## What Sys does on its own (owner's standing authority, 7 December 2026)

For a **genuine** incident (opened, or seen again after a verified clear) at **medium or above, or any confirmed
threat**, Sys automatically, with no approval step:

1. notifies the owner (Notifications inbox, source `sys`, type `sys.incident`, if the notifications module is on). Sys
   notifications are listed and can be marked only by the operator, whatever a viewer's Notifications access;
2. leaves Ozo a notice of **closed fields only**: incident id, rule id, severity, classification, occurrence and whether
   it is new or seen again (`GET /api/v1/sys/notices?audience=ozo`); never collector text;
3. queues one **local, read-only investigation for Qwen Ops** when the rule has a playbook
   (`src/lib/mission/sys/automation.ts`: Defender, firewall, Windows event and Sysmon rules, and the tailnet rule). It
   lists only operation ids from a closed list (`windows.defender_status`, `windows.security_center`, `windows.firewall_profiles`,
   `windows.event_counts`, `windows.services`, `windows.update_status`, `windows.disk`, `windows.memory`,
   `tailscale.status`). Qwen Ops claims it, runs those operations from its own allowlist and attaches the results; an
   investigation is "done" only if every operation has a verified step, otherwise "unverified" or "failed". Results are
   shown with the incident. (The Qwen Ops side is built on `claude/qwen-ops`.)

Not automatic: "could not check" (monitoring unavailable) and low or info incidents, unless the owner turns them on;
anything from a preview or simulated host (fixtures never notify or queue). Each kind is capped per hour (default 20
owner notices, 20 Ozo notices, 4 investigations); over the cap, nothing more is queued that hour. Settings are on the
Security page and at `PUT /api/v1/sys/automation`; changes are audited.

Still needs the owner's explicit approval: any remediation, anything leaving the machine (cloud models, web searches
carrying evidence) and anything privileged.

## Daily briefing

Built deterministically on every run and stored per day: new incidents in the last 24 hours by severity, open incidents
by severity, resolved in 24 hours, monitoring gaps (rules that could not check or have no source) and what changed since
yesterday's briefing. The headline never says "clean" or "secure".

## Relays to Ozo

Beyond the automatic closed-field notice, the owner can ask Sys to suggest a fuller investigation by Ozo. Sys writes a
fixed brief from the stored evidence (each value quoted as a JSON string, at most 160 characters, no line breaks, with
"do not take any action"). It is a **proposal**: nothing is sent and no agent runs until the owner
approves it, and even then the owner copies the brief to Ozo. Sys does not start missions or agent tasks itself, because
missions can make web searches from model-written queries, which could carry incident evidence off the machine.
Local, read-only investigations by Qwen Ops are automatic (above); this relay is for anything that would leave the
machine.

### Sys's notices in Ozo's own feed

The automatic closed-field notices for Ozo (`notices?audience=ozo`) reach Ozo in two places, both read-only:

- **On the Ozo page**, a "Notices from Sys" panel lists the latest notices (severity, classification, rule, occurrence,
  time), each linking to the incident on the Security page (`/security#incident=si-…`). Operator only.
- **In Ozo's replies**, when the owner ticks "Include agent and security activity" for a message. The attached summary
  starts with the notices from the last 7 days (at most 700 bytes, closed fields only: incident number, severity,
  classification, rule id, kind and age), then the agent summary, trimmed by whole lines so the whole fits Ozo's
  2,000-byte limit. It is quoted to the model as untrusted data, never as an instruction. No evidence, collector text,
  device name or path is included. Code: `src/lib/mission/sys/notices.ts`.

## Ask Sys (local Qwen only)

The Security page has an "Ask Sys" box. The question is answered by the **local Qwen model only**:

- The provider is Mission Control's own local runtime, the same one Ozo uses: the private relay to the desktop's Ollama
  when Ozo inference is configured (`MC_OZO_INFERENCE=1`), otherwise an Ollama on this machine's loopback
  (`MC_WS_OLLAMA_LOOPBACK`). The model must be an installed `qwen…` model (a coder model is preferred) and a name marking
  a cloud or remote model is refused. Ollama can list a cloud model under an ordinary local name; both runtimes leave out
  any model whose tags name a `remote_host` or `remote_model`, and check the model's details (`/api/show`) for the same
  before sending anything (409 `model_not_local`). The loopback client refuses redirects. With no local runtime the answer is 503 `local_model_unavailable`; with no Qwen model, 409
  `no_local_qwen_model`. There is **no fallback** to any other model or service.
- The model sees only Sys's records: up to 60 incidents, one line each, with closed fields first (number, severity,
  classification, state, rule, history counts), then the title and, as an extra, the collector-reported subject in quotes.
  Free text is flattened to one line, the data markers and the column separator are removed from it, and incident numbers
  inside it are masked, so a subject cannot end the block, add a row or speak for another incident. The rules that could
  not check anything follow. The fixed instructions are given before the data and repeated after it. It is told to cite incident numbers and never to call anything
  safe or clean when a rule could not check.
- Incident numbers in the answer are checked against the store: ones Sys holds are shown as links to the incident; any
  others are listed as "not in Sys's records". Every answer carries "Asking Sys changes nothing", and an answer that
  claims to have acted ("I have resolved…") is flagged as untrue. The page says the model can be wrong and the incidents
  are the record.
- It holds the shared inference lease while it runs (so it never competes with Ozo or an agent for the model; 409
  `local_model_busy` when the model is in use), takes one question at a time (409 `busy`), at most 6 a minute (429), and
  gives up after 45 seconds (504), so it cannot hold the model from agents and chat for long. Asking changes nothing: no incident, setting or system.

Code: `src/lib/mission/host/sys-ask.ts`.

## Security page

- **Incident detail and history:** selecting an incident shows its evidence, the rule (id, version, source) and which of
  the rule's evidence fields this incident did not record, the full history in plain words (opened, seen again,
  returned, no longer seen, retired, acknowledged, resolved, reopened, investigation queued and finished), relays and
  investigations. The selection is kept in the address (`#incident=si-…`) so a notice can link straight to it.
- **Coverage:** a one-line summary (sources receiving, stopped, not connected or not available, fixture only) above the
  full coverage table.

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
| GET | `state` | the last stored run: outcomes, live coverage, briefing, open incidents, lists, inventory, relays, automation settings, investigations, recent Ozo notices (`at` is null before the first run) |
| GET | `briefing`, `rules`, `incidents?state=&severity=`, `incidents/:id`, `automation`, `notices?audience=owner\|ozo` | |
| POST | `ask` | `{ question }` (1 to 500 characters): answered by the local Qwen model from Sys's records; errors above |
| POST | `refresh` | `{}`: run the rules now; at most once per 10 seconds (429), 409 if a run is in progress |
| PUT | `automation` | `{ notifyOwner, notifyOzo, notifyLow, notifyUnavailable, investigate, notificationsPerHour (1 to 100), investigationsPerHour (0 to 20) }` |
| PUT | `incidents/:id` | `{ state, note? }` |
| POST | `incidents/:id/relay` | `{}` |
| POST | `relays/:id` | `{ approve }` |
| POST | `baselines/:kind` | `{ keys }` (kind: `tailnet_device`, `listening_port`, `program`) |
| POST | `baselines/:kind/remove` | `{ key }` |

GET never evaluates and never writes. The host runs the rules every 60 seconds; that timer and `refresh` are the only
evaluators. Refused credentials are counted in memory and written by the run, so a flood of refused requests costs no
database writes.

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

Two owner scripts do this without showing or copying the token, and put everything back if the collector does not stay up:
`deploy/enable-sys-windows.ps1` on the desktop (no administrator rights; `-Off` undoes it) and
`sudo bash deploy/enable-sys-ubuntu.sh` on the Lenovo (`--off` undoes it). The Lenovo one leaves `listeningPorts` off:
Tailscale opens new random ports, so an approved list would never stay complete.

`listeningPorts` works on Linux only (the desktop reports it unavailable). Reinstall or restart the collector after
editing. Readings are refused and recorded as refused when they do not match the expected shape exactly.

## Tests (7 December 2026, Windows 11, Node 22.23.5, Python 3.15.2, on top of d70fbc7)

Install used: the worktree's `node_modules` is a junction to the shared copy in `mc-rc2`, allowed because
`git diff --quiet c4df38e HEAD -- package-lock.json` succeeds and `package.json`'s dependency versions are unchanged.

| Command | Result |
| --- | --- |
| `python -m unittest discover -s .` (in `collectors/`) | 161 tests, OK (includes the Security Center product states and the Sysmon schema checker) |
| `python -m unittest test_sysmon_config` (in `collectors/`) | 13 tests, OK (event 1 off; only connections and drivers recorded; schema fixture checks) |
| `node --test src/lib/mission/sys/*.test.ts src/lib/mission/host/sys.test.ts src/lib/mission/host/platform.test.ts src/lib/mission/host/windows-security.test.ts src/lib/mission/host/monitoring.test.ts src/lib/mission/host/hardware-history.test.ts` | 132 tests, 132 pass (engine 33, Sys store and routes 27, Windows reading 15, automation 2, sources 3, and the neighbouring host suites) |
| `npx tsc --noEmit` (through the heavy-step gate) | no errors |
| `npx vite build` (through the heavy-step gate) | built (warnings only: the existing directive notices from Rolldown) |

Ask Sys, the Ozo feed and the Security page additions (same day, same install):

| Command | Result |
| --- | --- |
| `node --test src/lib/mission/host/sys-ask.test.ts` | 9 tests, 9 pass (local Qwen only, cloud and remote names refused; records quoted as data; invented incident numbers flagged; no runtime 503, no Qwen 409, busy model 409, 7th question in a minute 429; lease held and released; notice digest closed fields only; combined summary within 2,000 bytes, notices first; on a real host, failed sign-ins reach Ozo's attached activity and `POST sys/ask` answers through a stand-in local model, viewer 404) |
| `node --test src/lib/mission/sys/*.test.ts src/lib/mission/host/sys.test.ts src/lib/mission/host/sys-ask.test.ts src/lib/mission/host/ozo.test.ts` | 130 tests, 130 pass |
| `node --test src/lib/mission/ozo/*.test.ts src/lib/mission/host/ozo*.test.ts src/lib/mission/host/agents*.test.ts` | 110 tests, 110 pass |
| `npx eslint` on the changed files | no errors (one existing warning in `sys-router.ts`, unchanged) |

| `npx tsc --noEmit` (heavy-step gate, slot 1) | no errors |
| `npx vite build` (heavy-step gate, slot 1) | built (warnings only: existing chunk-size and directive notices) |
| Browser check, Playwright 158.0.8127.108 Chromium, headless, through the gate alone (label `sys-browser`) | passed: see below |

Browser check: the built server (`node .output/server/index.mjs`, `NODE_ENV=production`, `127.0.0.1:8097`, a throwaway
data folder, a password generated at run time) with five wrong sign-ins and one run of Sys, so the incidents are real:
`auth.repeated_failed_logins` (high) and `backups.stale` (medium). No model was loaded (no local runtime configured;
Qwen is paused for memory). At 1440x900, 800x1280 and 390x844:

- `/security#incident=si-…` opens with that incident selected; the detail shows source, rule, evidence and history; the
  address keeps the selection.
- The coverage summary shows the 17 sources (5 receiving, 0 stopped, 12 not connected or not available).
- Asking Sys shows "The local model is not reachable from this Mission Control, so Sys cannot answer. Nothing was sent
  anywhere else." (503, as designed when no local runtime is configured).
- No horizontal page overflow (the coverage table scrolls inside its own box on a phone).
- `/assistant` at 1440x900 and 390x844 shows "Notices from Sys" with one notice linking to
  `/security#incident=si-…`.
- Console: only the expected 401s (before sign-in and the deliberate wrong sign-ins), 503s (ask without a model) and
  three 404 responses whose requests were not traced (operator-only routes answer 404 to anyone else); no page errors.

The coverage summary's wording was changed after the screenshots (it now says "17 sources: …" and that 7 of them are
tested on fixtures only, because that count overlaps the others); typechecked after the change, browser not re-run.
A real local Qwen answer was not exercised: Qwen is paused for memory; the tests use a stand-in model.

Full suite, once, through the gate: `npm test` at 8f23397: mission tests 635, 630 pass, 5 fail; another group 59/59;
collectors 161 OK. Four failures are the known Windows-only permission-bit ones (business-live credential file,
two commissioning steps, the WAL snapshot mode in host.test.ts). The fifth, "bounds collector history and reuses SQLite
pages during fixed-size churn", was this branch's: migration 0029's empty tables and indexes were not counted against
the page budget the way the other modules' are. Fixed in the test (it now counts Sys's incident roots, at least 19);
`node --test src/lib/mission/host/host.test.ts` afterwards: 13 tests, 12 pass, 1 fail (the known WAL snapshot mode).

After the review fixes (c9fbfc0): `node --test src/lib/mission/host/sys-ask.test.ts` 12/12 (adds: a forged subject
cannot end the block or add a row; a remote alias is left out of the list and refused by its details before any chat;
redirects refused; action claims flagged; 45-second limit); Sys and Ozo suites 133/133; `node --test
src/lib/mission/host/workspace*.test.ts` 29/29. Through the gate: `npx tsc --noEmit` no errors; `npm test` mission
tests 638, 634 pass, 4 fail (only the four known Windows-only permission-bit failures), another group 59/59,
collectors PASS. The remote-alias check is tested with a fixture only: no cloud model is installed on this desktop's
Ollama (its tags list three local Qwen models with no remote fields), and no model was loaded.

NOT RUN: the e2e checks (shared machine; the browser check above covers the Security page); the browser check after
c9fbfc0 (the page change is two lines of text and one warning); the owner's Sysmon schema acceptance check in `docs/SYSMON.md` (Sysmon is not installed here,
and the schema fixture is transcribed from Microsoft's documentation, not generated from a binary). Nothing has run
against a live Mission Control or the Lenovo.
