# Briefings and devices

Four read-only surfaces. Each one reports what Mission Control has already recorded. A missing source stays unavailable. A line older than 36 hours is labelled stale and left out of the counts. A demonstration line is labelled demo.

The briefing functions themselves do not send a message, queue work, call a service or write a file. Two host jobs store a briefing after it is built. Those jobs are named below, separately from the builders.

## Shared shape

`src/lib/mission/agents/briefing.ts`

- `BriefingItem.origin` is `"evidence"` or `"fixture"`.
- `staleAfterMs` is 36 hours. `composeBriefing` puts an older line, or a line dated in the future, into `section.stale`. An undefined section is `"unavailable"`. An empty array is `"empty"` (nothing recorded).
- The headline and `ownerAttention` count current items, including demonstration items. That count is what the agents fixture test locks. The rendered text is where a demonstration line has to say demo.
- `briefingFixture` is demonstration data only. Every item has `origin: "fixture"` and a source ending in `(fixture)`.

## Morning briefing

Built from stored jobs, hop proposals, approvals, reviews, Sys incidents and the Uptime Kuma report.

| Piece | File |
| --- | --- |
| Records in, sections out | `ozoBriefingInput` in `src/lib/mission/ozo/updates.ts` |
| Plain text | `briefingText`, `briefingClosing`, `currentBriefingLead`, `staleBriefingLead` in the same file |
| Read the tables, store one briefing a day | `src/lib/mission/host/ozo-updates.ts` (`collect`, `generate`) |
| On-screen list | `src/components/mission/ozo-briefing.tsx` |

`ozoBriefingInput` sets `origin: "evidence"` on every item. A source left `null` is not connected, so its section is unavailable. An empty list is "Nothing recorded." Opportunities and deadlines have no store, so they stay unavailable.

Stale text: `Older than 36 hours, not counted`. Demonstration text, used when a fixture is rendered: `Demo, not a record`. The closing sentence says every line is a recorded job, proposal, incident or service report only when no line is a demonstration.

The screen uses those same three functions. A stored morning briefing is built by `ozoBriefingInput`, so its lines are evidence. The demo wording is there so a fixture cannot be shown as a record.

`generate` writes the briefing row and posts one inbox notice, "Your morning briefing is ready". That notice does not approve, send or start a job.

## Business daily briefing

| Piece | File |
| --- | --- |
| Facts from feeds and agent rows | `briefingInput` in `src/lib/mission/workflows/briefing.ts` |
| Markdown | `renderBriefing` in the same file |
| Operator route | `POST` under the agents briefing route in `src/lib/mission/host/agents-router.ts` |

`briefingInput` sets `origin: "evidence"`. A feed that was not passed in leaves that section unavailable. The markdown says `Not connected: no data source supplies this, so it is unknown (not clear).` A stale evidence line is prefixed `[stale, not counted]`. A fixture line is prefixed `[demo, not a record]`, and the markdown says demonstration items are labelled demo and are not records. The route returns the briefing. It does not run the items.

## Sys daily briefing and incidents

These are a different type from the shared briefing above.

| Piece | File |
| --- | --- |
| Detection, pure | `evaluate` in `src/lib/mission/sys/engine.ts` |
| Daily summary | `buildBriefing` in `src/lib/mission/sys/briefing.ts` |
| Standing automation | `src/lib/mission/sys/automation.ts` (`worthNotifying`, `PLAYBOOK`) |
| Store | `src/lib/mission/host/sys-store.ts` (`saveBriefing`, then `automate` inside `run`) |

`buildBriefing` lists the incidents and the rule gaps it was given. A quiet day says what Sys could check and ends with "not a clean bill of health". The summary does not say the systems are secure, healthy or all clear. Collector text stays out of the headline; the engine keeps that text in evidence only (`src/lib/mission/sys/engine.test.ts`).

`saveBriefing` stores the summary. It does not notify. `run` calls `automate` after the summary is saved. `worthNotifying` decides which recorded incidents get an inbox notice, an Ozo notice of closed fields, and a local read-only investigation. Remediation still needs the owner's approval. That path is the automation, not the briefing.

## Tablet viewer

`GET /api/v1/tablet/feed` in `src/lib/mission/host/router.ts`.

Who may read it: the operator, or a viewer whose email is in `MC_TABLET_VIEWERS` (`tabletViewers` in `src/lib/mission/host/config.ts`). An ordinary viewer gets 403. No session gets 401. A collector token, a worker token, an interactive companion credential and a viewer-device token get 401. Any method other than GET gets 405 with `Allow: GET`. The response is `cache-control: no-store`.

| Piece | File |
| --- | --- |
| Gather, read-only | `src/lib/mission/host/tablet-feed-host.ts` |
| Feed | `buildTabletFeed` in `src/lib/mission/tablet/feed.ts` |
| Ranked lines | `briefing` in `src/lib/mission/tablet/briefing.ts` |
| Scope and honesty notes | `docs/COMMAND-CENTRE.md` |
| Physical tablet | `docs/TABLET-ACCEPTANCE.md` |

A machine status is `current`, `stale`, `offline` or `not_connected`. Stale and offline status text says the readings are not shown as current, and the number is left off. The briefing says "I am not showing its readings as current" when a machine is not current. Missing security is a gap ("I cannot say anything about Defender or the firewall."). The headline says things are fine only when something current supports it.

The feed is an allowlist of readings and counts. It does not carry task titles, addresses, paths, email addresses or tokens. A named tablet viewer still cannot open the office snapshot, viewer devices, collectors or integrations.

## Desktop companion

Two credentials. They do not stand in for each other. The contract is `docs/COMPANION-API.md`.

| Credential | Route | May do |
| --- | --- | --- |
| Viewer device (`vd-…`) | `GET /api/v1/office/companion` only | Read presence, fixed status phrases, capped work text, Sys counts |
| Interactive companion (`mcc1.…`) | `/api/v1/companion/*` | Chat and decide approvals. Optional work scope is a separate grant |

The viewer-device route is in `src/lib/mission/host/router.ts`. A session cookie is not accepted there. Tokens are created and revoked by the operator at `/api/v1/viewer-devices` (`src/lib/mission/host/viewer-devices.ts`). The scope column is `office_companion`.

`src/lib/mission/characters/companion-view.ts` builds the body:

- `companionStatus` replaces the office reason with a fixed phrase and sets `taskId` to null. One-shot reasons are the two fixed phrases.
- `companionWork` keeps a cleaned title, project and the worker's own last log lines, capped by `workLimits`. The task id is not copied. A fixture provider belongs to no character, so that task is left out.
- `companionSys` is a count, a closed severity word and a boolean. Incident text is not copied.

`GET /api/v1/office/state` is the operator snapshot. It adds `taskProjects`. The companion body is built from the shared snapshot and does not include that map.

The Windows client lives in `desktop-companion/`. It calls only `GET /api/v1/office/companion` with the viewer-device token.

## Tests

`src/lib/mission/briefings-and-devices.test.ts` locks the labels, the "builders do not act" boundary, and the three device credentials against each other's routes.

These already cover the same surfaces and are left as they are:

- `src/lib/mission/agents/agents.test.ts` (fixture counts and the 36-hour split)
- `src/lib/mission/ozo/updates.test.ts`
- `src/lib/mission/workflows/workflows.test.ts`
- `src/lib/mission/sys/engine.test.ts`
- `src/lib/mission/tablet/tablet.test.ts` and `src/lib/mission/host/tablet-feed.test.ts`
- `src/lib/mission/characters/companion-view.test.ts`, `companion-work.test.ts`
- `src/lib/mission/host/viewer-devices.test.ts`

## Not run

The physical tablet has not been exercised. `docs/TABLET-ACCEPTANCE.md` records that. No live viewer device and no live Mission Control host were used. The checks here use temporary data directories and the pure functions. The morning-briefing screen was not walked in a browser; the screen calls the same label functions the unit tests call.
