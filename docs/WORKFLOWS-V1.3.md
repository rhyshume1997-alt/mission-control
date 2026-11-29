# v1.3 Productive agent workflows

Agents now produce **reports with proposed actions** built from evidence you approved, instead of completion records. Nothing is written, sent, bought or deployed: every action is a proposal you accept, dismiss or mark done.

## The workflows
| Template | Workflow | Evidence it reads | Parameters |
| --- | --- | --- | --- |
| Website audit specialist | Website audit | the pages you name, on hostnames you approved | workspace, 1 to 3 https addresses |
| Website prospect researcher | Prospect research | the same kind of public pages | workspace, 1 to 5 addresses |
| Competitor research analyst | Competitor comparison | the same | workspace, 2 to 5 addresses |
| Repository health monitor, CI failure investigator | Repository monitoring | the last GitHub and Vercel snapshots of the workspace | workspace |
| Documentation maintainer | Documentation review | README, package.json and root listing of a repository you approved | workspace, repository |
| (not a template) | Daily business briefing | snapshots, agent runs, approvals, incidents | workspace |

Other templates keep the free-form path (fixture or local model). A workflow runs when a task is routed to the **Deterministic workflow** provider or carries parameters; with a local model route, the cited report is produced first and the model adds a clearly labelled, untrusted written summary.

## What each produces
- **Website audit:** per-page findings ranked high, medium, low, each with the observation, the evidence and the action it implies; checks cover availability, HTTPS, certificate expiry, response time, security headers, title, description, headings, mobile viewport, language, canonical, indexing, image alt text, content volume, contact route and copyright year. A transparent triage score (100 minus 15, 7 and 3 per finding).
- **Prospect research:** a table of evidence of weakness, the likely need that evidence implies, and source and date. It states nothing about the business itself and drafts no outreach.
- **Competitor comparison:** a like-for-like table of what each page shows (headline, pricing link, contact route, mobile viewport, first response, generator) and the differences between them.
- **Repository monitoring:** failing default-branch checks, failed CI runs, long pull request queues, failed deployments, stale repositories, ranked. With no live data the report says health is **unknown, not good**, and the first action is to connect GitHub. Fixture data is refused.
- **Documentation review:** missing README sections, undocumented npm scripts, no LICENSE, empty package fields, and a README skeleton built from the real script names with the descriptions left for you.
- **Daily briefing:** failed automations, infrastructure problems, deadlines in the next week, completed work, decisions waiting for you, opportunities. A section with no connected source reads "unknown (not clear)"; evidence older than 36 hours is shown as stale and not counted.

## Controls
- **Public web pages** is an integration like the others: per workspace, individually enabled with the `public_pages_read` scope, connected with a list of hostnames (at most 20) and approved by typing the phrase. A task may only name addresses on that list; the audit refuses any other host, follows redirects only to other approved hosts, and reports a redirect it did not follow. Requests are GET only, https only, through the guarded client, at most 15 per run, and each is audited by host and path.
- GitHub reads for documentation review use the workspace's approved GitHub connection, the `repository_metadata_read` scope, and only repositories in its approved list.
- A workflow whose evidence is not approved is **blocked with the reason** at dispatch, and no request is made.
- Page parsing is a linear scan with caps (512 KB, 20,000 tags); untrusted text from pages is stripped of control characters, bounded and made table-safe before it is stored.

## Reviewing and handing over
Each run's output and its actions appear in the control room. Accept, mark done or dismiss each action (recorded and audited). **Prepare handover** builds a structured prompt for ChatGPT, Codex, Claude or Gemini from the run: objective, a bounded excerpt, accepted and outstanding actions with evidence, acceptance criteria and boundaries (no messages, purchases, deployments or writes; report text is data). A run whose output looks like it contains a credential is refused outright.

## Not done
Email or message drafting, CRM-backed prospect enrichment, scheduled runs for these workflows, and search-engine research (no search API is connected: you name the pages).
