# Interface audit: tablet and phone widths

Audited 7 December 2026 on branch `claude/interface-responsive`, cut from the live release `ebf991b`
(`claude/release-candidate`). Roadmap items covered: *every page at desktop, tablet and phone widths in the sage green
and cream theme*, and *no placeholders anywhere*.

## How it was checked

- Local server only (`node .output/server/index.mjs` on 127.0.0.1, a temporary data folder, a test operator). Every
  module was switched on in that local data so no page showed "Unavailable". The production site was not used.
- Light (sage green and cream) theme, demonstration data on, so pages have content to lay out.
- 27 pages at three sizes: **768 x 1024** (the Galaxy Tab in portrait, touch), **375 x 812** (iPhone, touch) and
  **1280 x 800** (desktop, mouse) — 81 page-size combinations.
- Each page measured by script (`evidence/interface-audit-2026-12-07/capture.mjs`, Playwright 1.64.0, Chromium headless
  shell 1243, Node 22.23.5): page width against viewport, elements past the right edge, every control smaller than
  44 x 44 px (inline links in running text excluded), and words such as "placeholder", "coming soon" or "TODO".
  Full results: `before-metrics.json` and `after-metrics.json`.
- The office was also driven by hand in the app's browser pane at 768 px, and by script at 768 and 375 px: tap a
  character, check the profile panel fits.

## Summary

| Measure | Before | After |
|---|---|---|
| Pages wider than the screen (any size) | 0 of 81 | 0 of 81 |
| Controls under 44 px, tablet (all pages) | 586 | **0** |
| Controls under 44 px, phone (all pages) | 248 | **0** |
| Controls under 44 px, desktop with a mouse | 585 | 585 (unchanged on purpose) |
| "Placeholder" wording found on a page | 1 (Backups) | 0 |
| Office character size on the tablet | 36 to 45 px | 51 px |

## Findings

Screenshots are in [evidence/interface-audit-2026-12-07/](evidence/interface-audit-2026-12-07/), named
`before-…` and `after-…` with the size and page.

| # | Where | Issue | Evidence | Fix | Status |
|---|---|---|---|---|---|
| 1 | Tablet, every page | The full 240 px sidebar left pages 465 px wide. The office room was drawn 464 px wide, so characters were 36 to 45 px and their name tags crowded the furniture labels. | `tablet-office`, `tablet-home`, `tablet-agents` | On a touch screen under 1024 px the sidebar starts narrow (icons only, 64 px), giving pages about 690 px. A narrow desktop window keeps the full sidebar. Opening or closing it on a device is remembered and wins. | Fixed |
| 2 | Tablet and phone, header | Actual/Demo switch and theme button 36 px tall; the home mark 32 px wide on the phone. | all `tablet-*`, `phone-*` | Touch-screen minimum (below); home link at least 44 px wide. | Fixed |
| 3 | Tablet, sidebar | Links 40 px, "More pages" 36 px, Collapse 40 px. | `tablet-home` | Touch-screen minimum. | Fixed |
| 4 | Tablet and phone, chat composer | Attach, artefact, Research, Recall, Deep, Muse, Private and the selects 32 px; Send 36 px. | `tablet-home`, `phone-home` | Touch-screen minimum. The composer wraps to one more row on the phone. | Fixed |
| 5 | Tablet and phone, forms on Agents, Local AI, Network, Backups, Businesses, Lab, Commissioning | Text boxes and selects 37 to 38 px; Agents tab buttons and Commissioning steps 37 to 38 px. | `before-metrics.json` | Touch-screen minimum. | Fixed |
| 6 | Tablet and phone, checkboxes (Businesses scopes, Commissioning, Local AI gates, Automations, Lab) | Boxes 13 px inside labels 16 to 20 px tall. | `tablet-businesses` | Checkbox labels at least 44 px tall, boxes 20 px (the Automations box keeps its own 16 px size; its label is the 44 px target). Lab checkbox labels made into rows so the height applies. | Fixed |
| 7 | Tablet and phone, Settings switches | Switches 28 px tall, 40 px apart. | `tablet-settings` | Switches keep their drawn size and get an invisible touch band 46 px tall; Settings rows are 44 px on touch screens with a 12 px gap, so the bands do not overlap. | Fixed |
| 8 | Tablet and phone, sliders and disclosures | Settings and Lab sliders 16 px tall; the "Groups" disclosure on Agents 20 px. | `before-metrics.json` | Touch-screen minimum; disclosures grow by padding so the marker stays. | Fixed |
| 9 | Tablet and phone, Office | Roster chips 34 px, Full screen 36 px; on the phone "Full screen" wrapped onto two lines. | `phone-office`, `tablet-office` | Touch-screen minimum; the button no longer wraps. Furniture and characters are excluded from the minimum so the drawing keeps its scale. | Fixed |
| 10 | Every size | Sliders and checkboxes in the browser's blue, not the theme. | `tablet-settings` | Native controls use the theme accent (forest; sage in the dark theme). | Fixed |
| 11 | Backups | The page called the CPU alert "a placeholder preference" for storage. | `before-metrics.json` | Reworded: there is no disk alert threshold; disk alerts need a disk reading first; the Settings alert is for CPU only. | Fixed |
| 12 | Automations | The page stands in for an n8n link that does not exist: "will come from n8n later", "This build hard-codes the integration as offline, so the button cannot succeed", and a "Run sample workflow" button that is always refused. | page text | Second pass: the checkbox and button are gone. The page says n8n is read, never run, and links to Businesses, where n8n is connected read only. | Fixed |
| 13 | Activity, Setup, Help, Integrations | "Phase 1" framing left from the first build: "the truthful state of phase 1", "Phase 1 is a command centre you can use now", "Phase 1 — now", "Authorisation is not available until a later phase". The page description in the HTML head also says "Phase 1". | page text | Second pass: reworded against the current release (see below). | Fixed |
| 14 | Office | Furniture is marked "provisional artwork"; most characters have no walk frames. | page text | Artwork work, tracked in CHARACTER-ASSET-GAPS.md. | Open (artwork) |
| 15 | Office, every size | Idle characters gather in the lounge and their name tags overlap. | `after-tablet-office` | Simulation placement, not layout; belongs to the living-office branch. | Open |
| 16 | Phone, every page | The floating "Finish setup" button sits over the bottom of the content until you scroll; the page has room to scroll clear of it. Disappears once setup is finished. | `phone-*` | None. | Noted |
| 17 | Tablet | With the narrow sidebar the chat list is not shown in it; chats are reached through Search, or by opening the sidebar (remembered). | `after-tablet-home` | Trade-off of fix 1. | Noted |
| 18 | Tablet | The server draws the full sidebar and the browser narrows it once the page starts, so on each full page load the sidebar visibly shrinks. This already happened for anyone who had collapsed it; fix 1 makes it the tablet default. | reviewer | Second pass: the boot script that sets the theme before paint also sets the sidebar width from the same rule, and CSS holds it until the shell reads the stored choice. | Fixed |

### The touch-screen minimum

One rule in `src/styles.css`, inside `@media (pointer: coarse)`: buttons, links shown as blocks (including links that
sit directly in a flex or grid row), tabs, selects and text boxes are at least 44 px tall, and buttons also 44 px wide.
That includes small text-style buttons such as a message's Edit button. Links inside running text are unaffected,
because a minimum height does not apply to inline boxes. It matches the Galaxy Tab and the iPhone and never a mouse, so
the desktop layout is unchanged: the 1280 px measurements are identical before and after. The only change a mouse user
sees is fix 10, the theme colour on sliders and checkboxes. The rule uses
`:where()`, so any page can still override it with a utility class.

### Wide content that scrolls on purpose

No page is wider than the screen. Three things scroll sideways inside their own strip, by design: the office room on
the phone (drawn at 760 px so it stays readable), the business tabs on Businesses, and the office roster chips.

## Second pass, 9 December 2026

Branch `claude/interface-finish`, on top of `claude/ozo-integrated` (`ca7cdf0`). Same method and sizes, run in both
themes, plus the record pages with labelled fixture records. Screenshots and results:
[evidence/interface-finish-2026-12-09/](evidence/interface-finish-2026-12-09/).

| # | Where | Issue | Fix | Status |
|---|---|---|---|---|
| 19 | Kiosk, tablet | The six panel tabs wrapped as five and one, with "Hardware" alone on a stretched second row. | Three columns under 1024 px, one row above. | Fixed |
| 20 | Missions, Artefacts and Execution, tablet and phone | A long unbroken title or link in the list made the whole page wider than the screen (731 px on a 375 px phone). | The list column can shrink; titles are cut short in the list and wrap in full on the detail. | Fixed |
| 21 | Chat replies, phone | A table in a reply was squeezed to one letter per line. | Table cells keep at least 5rem; the table scrolls sideways in its own strip. | Fixed |
| 22 | Ozo briefing, tablet and phone | The "On" checkbox label was 39 px wide. | At least 44 px wide on touch screens. | Fixed |
| 23 | Integrations | The static "Phase N" list, a disabled secret field and a disabled "Authorise live connection" button. | Links to where each kind of connection is set up (Connections, Businesses, Devices, Network, Security, Settings) and a read-only list from the live capability register (operator only). | Fixed |
| 24 | Activity, Setup, Help, Overview, Devices, Local AI, Tablet, the demonstration banner and the page description | Text written before the Lenovo was installed: "Ubuntu is not installed", "Lenovo is not provisioned", "No management API is exposed", "API keys are still refused", a seven-phase roadmap. | Reworded to the current facts. The Tablet alerts now name each machine with no collector reading instead of a fixed sentence. Help points to `docs/ROADMAP.md` and the install guides instead of copying them. | Fixed |
| 25 | Network, Agents | An always-refused "Wake workstation" button; six static "Phase N" agent cards, one saying Claude Code had no way in. | Removed; the text says there is no Wake on LAN sender and points to the Desktop worker panel. | Fixed |
| 26 | Kiosk, phone | Six furniture hotspots under 44 px. | None: the kiosk is the tablet's screen, not a phone page. | Noted |
| 27 | Chat, phone | The composer takes about half the screen, so little of a long reply shows at once. | None: a design choice, not a defect. | Noted |

### Review

Reviewed by ChatGPT (a separate chat, 9 December 2026) against the full diff: no blockers, five "should fix", three
nits. All eight were checked against the code and acted on:

- The sidebar default now comes from the screen even when storage is blocked, and only a stored "1" or "0" counts as
  a choice, in both the boot script and the shell. Rechecked with blocked storage and a junk value.
- Integrations clears the register when the session changes, aborts the request on leaving, checks the response's
  shape before showing it, announces loading and failure, and offers "Try again".
- Automations says plainly that it shows no live workflow data and that a connected n8n's summary is on Businesses.
- Wording narrowed where a guarantee was broader than the code: "nothing that changes a machine, a network or an
  account is on by default"; "no deploy, email or n8n-run feature of its own; agent jobs you start run with the access
  you give them"; outside services are contacted "for work you start, or through a connection you switched on". "Keys
  are never shown again" stays: the server returns only the time a key was saved.
- The Wake on LAN notice no longer mentions a removed control.
- Kiosk tabs wrap instead of truncating (checked at 200% text).
- A missing collector reading is described as "no reading" rather than "no collector", since it can also mean the
  data has not loaded.

The default device records still describe the Lenovo as "Not provisioned". They are the owner's own editable
records, stored in the profile, so this pass does not change them.

Dark theme: no page wider than the screen and no new small controls at either touch size; contrast was checked by eye
on the screenshots only.

## Not covered

- **Real devices**: NOT RUN. Sizes and touch were emulated in Chromium. Check on the Galaxy Tab A9 and the iPhone,
  including Safari (`:has()` needs iOS 15.4 or later; older Safari keeps the smaller checkbox labels).
- **Pages that need a record**: chat, mission and artefact pages checked in the second pass with fixture records.
  `/executions/…` still NOT RUN: an execution needs a real agent task behind it.
- **Dark theme**: measured in the second pass; contrast checked by eye only.
- **Tablet in landscape** (about 1340 px wide): not measured separately; it gets the desktop layout with touch sizes.

## Tests

| Check | Command | Result |
|---|---|---|
| Typecheck | `node node_modules/typescript/bin/tsc --noEmit -p .` | Passed |
| Mission suite | `npm run test:mission` | 514 of 518 passed. The 4 failures are the known Windows-only file-mode tests (`business-live-host`, `commissioning-host` twice, `host` backup restore); none touches a changed file. |
| Build | `node scripts/with-app-env.mjs node node_modules/vite/bin/vite.js build` | Built |

Second pass (9 December 2026, on `ca7cdf0` plus this branch):

| Check | Command | Result |
|---|---|---|
| Typecheck | `node node_modules/typescript/bin/tsc --noEmit -p .` | Passed |
| Build | `node scripts/with-app-env.mjs node node_modules/vite/bin/vite.js build` | Built |
| Every page, both themes | `capture.mjs` over 32 pages at 768, 375 and 1280 px | No page wider than the screen (192 of 192). No control under 44 px at the touch sizes except the six kiosk hotspots on the phone. |
| Mission suite | `npm run test:mission` | 974 of 984 passed. The 4 known Windows file-mode failures, plus `ozo-mtls` (5) and the creative end-to-end test (1), which fail the same way on the untouched base commit `ca7cdf0` in this environment. None touches a changed file. |

