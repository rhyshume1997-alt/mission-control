# Roadmap

The brief's sequence is a good sketch. It is reordered where the laptop, the missing inverter identity, or the security floor demands it. Private cloud moves behind storage. Solar moves behind identification, not behind a version number. Agent collaboration is not a 0.8 promise.

Each release is a later implementation branch. This planning branch does not contain that code.

## 0.1.0 — done

Scope: dashboard, SQLite host, collectors, backup and restore, Docker, private access documentation. Hardware: none connected. Acceptance: the six checks on pull request #1 and the handover's SAFE WITH CONDITIONS. Rollback: the tag. Limitation: not commissioned on the metal.

## 0.2 — flags, events, notifications

Depends on 0.1.0. No new hardware. Tasks: module flag table, event envelope, in-app notifications, retention job, integration page that can only show `not_configured`. Complexity: medium. Security: no new secrets, viewer cannot edit flags. Tests: flags hide polling, retention does not delete audit without a policy, stale rules still pass. Rollback: migration is additive and the flag default is off. Limitation: nothing external is live.

## 0.3 — network and Tailscale, read only

Depends on 0.2 and on the Lenovo being on the tailnet. Tasks: availability checks, six-hour speed test with a skip flag, Tailscale device read. Complexity: medium. Security: API key in a file, not SQLite. Tests: WAN versus DNS versus tailnet fixtures, expired key warning, no Funnel settings in the client. Rollback: disable the flags. Limitation: Wi-Fi results are not the 500/500 package.

## 0.4 — backup centre

Depends on an external disk or another repository you name. Tasks: Restic schedule for the SQLite snapshot and host config, UI for last success and last `check`, a written restore rehearsal. Complexity: medium. Security: encryption and an off-host key. Tests: `check` does not count as a restore; a rehearsal is recorded separately. Rollback: stop the timer; do not `forget`. Limitation: desktop documents are a later job.

## 0.5 — Ozo, local chat, no tools

Depends on the desktop being available for a test, not for uptime. Tasks: Ollama reachability, model list, streaming chat, display name defaulting to Ozo, `local_only` default, explicit offline state. Complexity: medium. Security: no tool runner yet, no cloud fallback. Tests: desktop off, bad TLS, huge prompt rejected, a renamed label does not rename the platform. Rollback: disable the flag. Limitation: no memory across a cloud provider, no speech.

## 0.6 — Home Assistant and house energy

Depends on Home Assistant running somewhere RAM allows, and on at least one real sensor. Tasks: read pinned entities, tariff table, kWh versus W. Complexity: high. Security: read token. Tests: stale entity, missing unit, double-count fixture. Rollback: disable the flag. Limitation: no solar until the inverter is named. No automatic switching.

## 0.7 — solar

Depends on the questionnaire in [14-commissioning.md](14-commissioning.md). Tasks: one read-only adapter for the identified product, flow diagram, forecast only if you approve a forecast provider. Complexity: high and unknown until the brand is known. Security: no writes. Tests: gap, reset, stale, battery hidden. Rollback: disable. Limitation: no orchestration beyond advice.

## 0.8 — automations and briefing

Depends on n8n only if 0.6 did not already exhaust RAM. If it did, n8n waits or moves. Tasks: list executions, failure notifications, daily briefing from local events. Complexity: medium. Security: n8n credentials stay in n8n. Tests: duplicate execution id, timeout, no retry of a send. Rollback: disable. Limitation: the suggested business automations are not created for you.

## 0.9 — files and knowledge

Depends on the external SSD. Syncthing may ship earlier for a single folder if you want it before Nextcloud. Nextcloud itself waits for a measured memory plan. Tasks: one knowledge space, explicit ingest, citations, delete removes chunks. Complexity: high. Security: workspace isolation. Tests: cross-workspace query returns nothing. Rollback: disable ingest. Limitation: not a complete office suite.

## 0.10 — streaming and richer fleet

Depends on monitors and a LAN or tailnet path you trust. Tasks: Sunshine status, history alerts, SMART if the disk exposes it. Complexity: medium. Security: no WAN ports. Tests: host off, sensor null. Rollback: disable. Limitation: Tab A8 frame rate is unproven.

## 0.11 — business read only

Depends on you creating fine-grained tokens per project. Tasks: deploy and certificate status for sites you name. Complexity: medium. Security: read only, no customer data store. Tests: 401, expired token, wrong workspace. Rollback: revoke the token. Limitation: still no customer system of record inside Mission Control.

## 1.0 — commissioned subset

1.0 is the set above that you actually run, with a restore rehearsal and a week of resource notes. It is not every idea in the brief. Items that miss their hardware stay flags.

## Challenged items

- Do not schedule Nextcloud before the disk and the RAM week.
- Do not schedule multi-agent collaboration in 0.8.
- Do not turn the energy scheduler into control in 0.5 or 0.7.
- Do not add a vector database in 0.2.
