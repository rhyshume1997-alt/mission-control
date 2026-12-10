# Mission Control headquarters: transformation plan

Branch: `claude/hq-transformation` (from `d4b4cc5`). Not deployed until the owner approves.
Before screenshots: `C:\Users\rhysh\Projects\mission-control-assets\screenshots\before\` (live site, 6 December 2026, about 14:00).

## 1. Audit: what exists and must be kept

| Area | What is there now | Keep |
|---|---|---|
| Colour | Semantic tokens in `src/styles.css` (`--mc-*` mapped to Tailwind `bg`, `surface`, `fg`, `muted`, `accent`, `ok`, `warn`, `bad`, `sim`). Dark by default, a cool blue-grey light theme. | The token names. Components already use them, so the palette can change in one place. |
| Shell | `shell.tsx`: header with demo/actual switch, sync status, clock, theme; sidebar of 6 groups and about 17 links; phone bottom bar (Overview, Fleet, AI Models, Business, More). | Module visibility per session, demo/actual switch, sync status, all routes. |
| Home | `overview-page.tsx`: a grid of rearrangeable widgets (fleet table, compute, memory, network, storage, models). | All of it, moved under **Systems** as the detailed view. |
| Office | `/office`: CSS diorama, state machine from real records (`office-state.ts`), layout data (`office-layout.ts`), profiles. | The state machine, endpoint, layout data and tests. The drawing is replaced. |
| Characters | Pack v0.1.0, manifest, shared sprite renderer, lab. | Unchanged artwork. Inactive characters stop being greyed out. |
| Agents | Queue, budgets, approvals, global stop, review chains, desktop worker, capability registry. | All of it. New actions call these existing APIs only. |
| Ozo | Read-only chat over the mTLS relay, recommendations, hardware and local AI evidence. | All of it. Ozo presents the briefing; it never invents it. |
| Projects | Business workspaces (`/businesses`) and agent task `params.project`. | Used as the source for project rooms; nothing hard-coded. |

## 2. Principles

1. **Nothing fake.** Every figure, state, briefing line and animation comes from a record. Empty states say so plainly.
2. **Simple first, detail underneath.** Plain words ("comfortable", "busy", "struggling") with the measurements one click away.
3. **Tokens first.** Colours, radii, shadows and motion live in `styles.css`. No scattered hex values in components except character colours from the manifest.
4. **Replaceable art.** Office furniture, rooms and effects are SVG components registered by station id, each anchored at a floor point, so a finished PNG or sprite sheet can replace any one of them without code changes elsewhere.
5. **Light on the machine.** No game engine, no continuous inference, polling only while visible, animation paused off screen.

## 3. Phases (each tested before the next)

1. **Design system.** Warm cream and ivory surfaces, sage navigation, forest primary actions, charcoal text; a warm charcoal and forest dark theme. Contrast checked by a unit test for every text and surface pair (4.5:1 body, 3:1 large text and controls).
2. **Navigation.** Primary destinations: Home, Office, Agents, Approvals, Activity, Projects, Local AI, Systems, Settings. Collapsible sidebar on desktop; a phone bar with Home, Office, Approvals, Agents, More. Breadcrumb title on every page.
3. **Home.** Greeting and Ozo's briefing built from records (runs, failures, approvals, reviews, hardware freshness); an attention list (pending approvals, failed tasks, chains waiting for the owner, stale hosts); the office as the centrepiece with a full-screen button; recent activity; projects; a plain-words health summary.
4. **Office art.** A warm 3/4-view room: oak floor, cream walls, windows, plants, lamps; seven distinct workstations; a collaboration table, approvals station and lounge; depth ordering by floor point; characters at full colour.
5. **Profiles and actions.** A drawer with portrait, personality (presentation only), presence, assignment, projects, route and tools, capabilities, permissions, approvals, history, resources. Actions only where a real API exists: assign a task, approve or reject, accept or reject a review, cancel, pause or resume an agent, open Ozo. Anything else is shown as not available yet, with the reason.
6. **Full-screen office** for a second monitor: `/office?view=full`, no chrome, same live data.
7. **Review and report.** Suites, screenshots at desktop, tablet and phone, before and after; ChatGPT architecture review; the final report.

## 4. Not in this pass (named, not hidden)

- Finished environment artwork: provisional SVG furniture is drawn in code and listed as replaceable.
- Dedicated walk and run frame animations: the pack does not contain them; walking stays a procedural step.
- Cosmetic progression: only a design note, after the core works (brief section 14 says core first).
- Command palette: only if it can search real records; otherwise left out.
