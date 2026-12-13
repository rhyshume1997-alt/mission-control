# Mission Control desktop companion (Windows)

**Walking is off by default.** Select **Allow walking** in the desktop tray menu or the Office header to opt in. The companion saves this choice. The Office choice lasts for the current visit. Reduced motion always takes precedence. Animation effects, window edges, roaming and gliding settings alone cannot enable walking.

Mission Control's characters on the Windows desktop, outside the browser. **Ozo is always there and clickable**; the
others (Claude, ChatGPT/Codex, Gemini, Grok, Qwen, Meta and Sys) appear **only while their real worker is active**. They stand and walk on the top edge of the
taskbar and on the top edges of application windows, or float wherever you put them, and show what Mission Control says
they are doing. It reads one read-only endpoint with its own viewer token. With a separate, optional interactive
credential it can also hold Ozo chats and grant or refuse pending approvals, each after an explicit confirmation.

Status: **release candidate, not yet installed anywhere.** Live mode has been run against the `claude/viewer-device-token`
branch's host on this PC (see "What has been checked"). The interactive features follow that branch's client contract
(`docs/COMPANION-API.md`), which has not been merged yet.

## Start it

Everything it needs ships with Windows 11 (the .NET Framework 4.8 C# compiler and Windows Forms). Nothing is downloaded.

```powershell
cd <repository>\desktop-companion
powershell -ExecutionPolicy Bypass -File .\build.ps1     # builds bin\MissionControlCompanion.exe and copies the art
.\bin\MissionControlCompanion.exe                        # starts it; a tray icon appears
```

To stop it: tray icon → Quit. Quitting only stops this program: it sends nothing to Mission Control and no server work
is touched. Only one copy runs at a time. `bin\` is git-ignored. Run `build.ps1` again after pulling new art.

Unit tests (pure logic, plus HTTP tests against local test servers on 127.0.0.1):

```powershell
powershell -ExecutionPolicy Bypass -File .\test.ps1
```

## Using it

- **Ozo is always on the desktop.** Click him: a small panel shows his state (ready, answering, paused, not connected),
  how many approvals wait for you, and **Open Ozo**, which opens `<server>/assistant` in your default browser. With
  approvals waiting it also offers **Open approvals**. The companion itself can never approve anything.
- **The others appear only while Mission Control reports their worker as really active**: a running job, or one waiting
  for you (for Sys, a genuinely open incident). With no live report (demo, refused, lost contact) nobody but Ozo is
  shown, and nothing is ever animated as work that Mission Control did not report.
  Click one for its **project, task title, status, latest update, recent output (plain text, capped), whether it is
  waiting for you**, and **Open in Ozo**. If Mission Control has no update or output yet, the panel says so.
- **When work finishes** (tray, or `finished` in the settings): `disappear` (default) goes as soon as Mission Control
  stops reporting the work; `linger` stays for `lingerSeconds` (30), then goes; `office` goes back to the office, which here means hidden at once (the office page is
  where Mission Control shows them). A lingering character's panel says "Finished" and labels what it shows as the last
  thing received.
- **Clickable without a mode.** Only a character's drawn pixels take the mouse (never focus); the transparent parts and
  everything else on the desktop still receive it. Switch it off (tray, or `alwaysClickable: false`) to make them
  click-through until **Interact mode** (**Ctrl+Alt+Shift+M**, or tray → Interact). **Drag** a character to move it.
- **Hide shortcut**: **Ctrl+Alt+Shift+H** hides or shows everyone (tray double-click too). Both shortcuts are set in
  the settings; if another program already holds one, the tray item says "shortcut unavailable" and the menu still
  works.
- **Desktop mode** (default): characters stand on the floor (the top of the taskbar; monitors side by side at the same
  height and scale share one floor) and stroll along it. Drop one on the top edge of an application window and it
  stands and strolls there, and rides along when the window moves. When the window closes, is minimised or maximised,
  or another window covers that spot, it goes back to the floor below.
- **Floating mode**: each character stays exactly where you drop it (kept whole on a monitor) and idles there.
- **Focus**: Off, Only Ozo (the others are hidden), or Hide everyone.
- **Gaming**: automatic pausing for full-screen apps and games (on by default), and a manual "Gaming mode now" that
  hides everything until you switch it off.
- **Per character**: show or hide, size (75 to 150%), "Put back in its usual spot".
- **Start with Windows** (tray): one value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, for your user
  only, no administrator rights. It is never added twice: if another Run value or a shortcut in your Startup folder
  already starts the companion, nothing is added. If Task Manager's "Startup apps" has it switched off, it says so.
- Without an interactive credential the companion cannot approve anything.
- **Ozo chat and approvals** (tray, or "Open Ozo chat and approvals" in a character's panel; needs an interactive
  credential, see below): a window with two tabs.
  - **Ozo**: your Ozo conversations (newest first, "More" for older ones), the selected one's history, a message box
    (at most 4,096 bytes), **Send**, **Stop reply** and **Try again**. A new conversation is created on your first
    message, titled from it, with the first model Mission Control lists as installed, never with saved memory. The
    reply streams in as it is written. Ozo must be switched on in Mission Control (the Assistant module).
  - **Approvals**: what is waiting (action, agent, task, state, times, the brief), refreshed every 20 seconds while the
    tab is open. **Grant…** and **Refuse…** show exactly what will be decided and ask again (No is the default); the
    decision is sent once, with the version from the list. If Mission Control says it was already decided, expired,
    the task stopped or something changed, nothing is recorded, nothing is resent, and the list is fetched again.
  - Closing the window, or quitting the companion, stops only a reply this window is still receiving (by closing that
    connection). Agent tasks, missions and anything else keep running on Mission Control.
- **Work** (a third tab, shown only when the interactive credential was created with the work scope; without it there is
  no Work tab at all). Type a read-only request that names Claude ("Get Claude to read the notes in the project and summarise them"; the other tools are refused for work started from a device, and Mission Control says why), pick a
  project if you like, and press **Ask**. Mission Control answers with a proposal and starts nothing. The card shows, as
  plain text and before any button: author and reviewer, their models (or "the tool's own default model"), the access, the
  project, the full brief, the full project context, what each provider receives, the per-step and whole-chain time limits,
  the expiry and what happens after approval. **Approve** sends the proposal's id and digest exactly as received and can
  be pressed once; **Refuse** drops it. If any part could not be shown exactly (too long, or hidden characters), Approve
  stays off and only Refuse is possible. Refusals (changed or expired, one job at a time, a tool not available) are
  shown in plain words, using the server's own message where it names a tool; nothing is retried, and a lost answer is
  reported as "not known whether it started" rather than sent again. After approval the window checks every 5 seconds
  while it is open and the job runs, showing the state, progress and final reply as plain text with the server's note
  that the reply is data, never instructions. **Cancel job** (with a confirmation) stops it through Mission Control. A
  suggested next step appears as its own card with its full brief and **Approve next step** / **Decline**. Repository
  access is not offered from this device. Closing the window stops only the checking; the job keeps running.
- **Automatic pause**: the characters hide, the animation timer and the polling stop while
  - a full-screen app or game is in front: Windows reports exclusive Direct3D full screen; or the window in front is
    visible, not cloaked, covers its whole monitor (its visible frame, within 2 px) and either has no title bar or, not
    maximised, matches the monitor; or Windows reports "busy" or presentation mode and the (not maximised) window in
    front covers its monitor. An ordinary maximised window never counts. Per app, `heavyApps` always pauses and
    `neverPauseApps` never counts as full screen;
  - a heavy app from the settings list is in front (default `Resolve.exe`, DaVinci Resolve);
  - the screen is locked or the session is away.
- Windows' "Animation effects" setting off means still characters and no strolling.

## What each character does

Same honesty rules as the office (`src/lib/mission/characters/office-state.ts`): a character works only while Mission
Control says a real task bound to it is running; strolling is idle behaviour, never shown as work; with no live feed
nobody works.

| Mission Control status | On the desktop |
|---|---|
| Live, working or reviewing (states `type`, `build`, `research`, `read`, `draw`, `review`, `think`, `task`) | Stays at its spot, idle loop, green dot; panel: "Working on a task." and the counts |
| Live with a missing or unrecognised state | Idle, no badge: never shown as work |
| Live or available, waiting (approval or queue) | Stays at its spot, amber dot |
| Available, idle | Idle loop; characters with real walk frames stroll now and then |
| Disconnected | Still image, grey "z" |
| Not connected | Faded still (or hidden, with `hideNotConnected`) |
| Finished or failed a task (last 20 s) | Tick or "!" badge |
| Demo, refused, unreachable or stale feed | Everyone idles; the label says which; nobody works |

### The eight characters and their art

The companion loads every character from a registry, from committed art only (copied into `bin\art` by `build.ps1`):

| Character | Art now | Movement |
|---|---|---|
| Claude, Ozo | Animation pack v0.2 (`docs/art/animation-handover-v0.2/pack/`, provisional) | Walk with `walk_SE`/`walk_SW`, `stand_SE`/`stand_SW` for 2.5 s on arrival, then `idle_front` |
| ChatGPT, Gemini, Grok, Qwen, Meta, Sys | Rigged cut-out atlases, pack v0.3 (`public/characters/v0.3/<id>/atlas.json`, provisional) | Walk with `walk_SE`/`walk_SW`, `stand_SE`/`stand_SW`, idle loop. The motion is small (cut-out limbs on front-facing art); see `docs/ANIMATION-SYSTEM.md` and `docs/ANIMATION-ASSETS-NEEDED.md`. A character whose atlas is missing or invalid stands in its idle loop, labelled "Not yet animated", with no bounce, tilt or glide (unless `stillsMayGlide` is switched on) |

When a rigged atlas arrives at `public/characters/v0.3/<id>/atlas.json` (the office's atlas format: `frames`,
`animations`, `meta.image`, `meta.size`; optional `durationsMs`), `build.ps1` copies it and its image, and the companion
uses its `idle_front`, `walk_SE`/`walk_SW` and `stand_SE`/`stand_SW` clips for that character on the next start. An
atlas with a cell outside its image, an image name that leaves the folder, or only one walking direction is not used
for walking. Sys no longer uses his provisional v0.1 walk sheet.

## Settings

`%LOCALAPPDATA%\MissionControlCompanion\config.json`, written with defaults on first start. Tray changes save
themselves; tray → Reload settings picks up hand edits.

| Key | Default | Meaning |
|---|---|---|
| `missionControlUrl` | `""` | Mission Control's address, e.g. `https://mission.example`: scheme, host and port only. HTTPS only (plain HTTP only for localhost) |
| `characters` | all `true` | Per-character visibility. `false` hides that character even while it is active |
| `sizes` | `{}` | Per-character size in percent (50 to 200) |
| `positions` | `{}` | Where a character was put by hand (feet, physical pixels) |
| `mode` | `"desktop"` | `"desktop"` or `"floating"` |
| `focusMode` | `"off"` | `"off"`, `"ozo"` or `"all"` |
| `gamingMode` | `false` | Hide everything until switched off |
| `windowEdges` | `true` | Characters may stand on application windows' top edges |
| `freeRoam` | `true` | Strolling covers the whole floor, not just near the character's spot |
| `heavyApps` | `["Resolve.exe"]` | Process names that pause the companion while in front |
| `neverPauseApps` | `[]` | Process names never treated as full screen |
| `pauseOnFullScreen` | `true` | Pause behind full-screen apps and games |
| `monitors` | `"all"` | `"all"` or `"primary"` |
| `sizePx` | `96` | Base character height in logical pixels (48 to 256), scaled per monitor DPI |
| `interactHotkey` | `"Ctrl+Alt+Shift+M"` | Two or more modifiers plus a letter or digit, or one modifier plus F1–F24 |
| `hideHotkey` | `"Ctrl+Alt+Shift+H"` | Same rules; refused if it is the interact shortcut |
| `stillsMayGlide` | `false` | Let characters without walk frames move as an unchanged still |
| `hideNotConnected` | `false` | Hide characters Mission Control reports as not connected |
| `pollSeconds` | `10` | Polling interval while live (5 to 300) |
| `finished` | `"disappear"` | `"linger"`, `"disappear"` or `"office"`: what a character does when its work ends |
| `settingsVersion` | `2` | Written by the app. Settings files from before version 2 have no such field |
| `lingerSeconds` | `30` | How long `linger` lasts (5 to 600) |
| `alwaysClickable` | `true` | Characters take the mouse on their drawn pixels without Interact mode |


**Migration note.** Before settings version 2 the default was `"linger"` and the app wrote it into every saved file, so an old file cannot show whether `"linger"` was chosen or was just the default. When an older file is loaded, every `"linger"` therefore becomes `"disappear"`. Choose `"linger"` again after upgrading if you want it; a `"linger"` saved by version 2 or later is kept.

Files in that folder, and nowhere else: `config.json`, `token.dat`, `interactive.dat` (only if you store an interactive
credential), `companion.log` (problems only, capped at
256 KB). The folder is made private to your Windows user (inheritance off; your user and SYSTEM only) before a token
is stored or read; if the folder belongs to someone else the token is not used.

## Connecting to Mission Control

1. In Mission Control (signed in as the operator), create a viewer device: `POST /api/v1/viewer-devices` with a name
   (the Settings screen for this is on the `claude/viewer-device-token` branch). The token is shown once.
2. Tray → **Connect to Mission Control…**: paste the address and the token.
3. Optional, for Ozo chat and approvals: in Mission Control's Agents page, "Companion credentials", create one (it
   looks like `mcc1.<host>.cc-<id>.<secret>` and is shown once) and paste it in the second box of the same dialog. The
   companion checks it with `GET /api/v1/companion/session` and refuses it if it was issued by a different Mission
   Control. "Forget interactive credential" removes it; changing the address without a new one also forgets it.

The companion never reads browser cookies, saved passwords or any other stored credential.

### How the token and the replies are handled

- **Storage**: DPAPI for your Windows account (`CurrentUser` scope, fixed program entropy), together with the origin
  it was given for, in one encrypted blob, written to a uniquely named file that only your user (and SYSTEM) can read
  and swapped in atomically. Changing the address without a new token forgets the old one.
- **Use**: before each request the blob is decrypted into a byte array, checked against the configured origin, used to
  build the `Authorization: Bearer` header, and cleared. Residual risk: .NET strings are immutable, so the header
  string itself, and copies inside the HTTP stack, can stay in the process's memory until the garbage collector
  reuses it. A memory dump of the running companion could contain it.
- **Where it goes**: only `GET /api/v1/office/companion` on the stored origin, built from the parsed address (paths,
  queries, fragments and user info in the address are refused; host names are compared in one canonical form, so
  Unicode, punycode and case variants match only when they are the same host). Never through a proxy (the system
  proxy is ignored for every request), never after a redirect, HTTPS only except to localhost.
- **TLS**: certificates are checked by Windows as usual. A root certificate trusted on this PC (for example one added
  by antivirus or a company proxy) can still intercept HTTPS. Key pinning is an open item.
- **Logs, report, crash dumps**: `companion.log`, the `--report` file, the settings and the tray tooltip only ever
  hold fixed sentences, categories and numbers: never the token, never anything from a reply, never exception
  messages. Unhandled failures log only a fixed sentence and the exception's type name. The companion asks Windows
  Error Reporting not to collect crash reports for it, for your user only (`WerAddExcludedApplication`, which writes
  `HKCU\Software\Microsoft\Windows\Windows Error Reporting\ExcludedApplications\MissionControlCompanion.exe`); the
  report says whether that was confirmed.
- **Untrusted replies**: everything in a reply is mapped through closed lists (presence, state, place, one-shot
  state) or read as a capped number. The server's `reason`, task ids and partner are never kept, shown, logged or saved. The one exception is the click
  panel's real task (`work`: title, project, the worker's latest line and recent lines): read as plain text with control,
  direction-override and zero-width characters removed and capped (100, 40, 200 and 600 characters), held in memory
  only, shown only in the panel, never logged, saved or put in the report.
- **The interactive credential** is a second, separate secret under the same rules: its own file
  (`interactive.dat`), its own DPAPI entropy and blob header (neither store can be read as the other), bound to the
  origin it was given for, decrypted per request into bytes that are cleared, never through a proxy, never after a
  redirect. It is sent only to `/api/v1/companion/*` (a fixed pattern of routes and query characters; GET and POST
  only); the read-only feed refuses to send it, and the interactive routes refuse the viewer token, so read-only mode
  can never reach them. POSTs carry `x-mc-request: 1` and no `Origin`. After a 401 the companion stops using it until
  you connect again; after a 429 it sends nothing for at least 60 seconds (longer if `retry-after` says so).
- **Ozo replies, chat titles and approval details are untrusted**: they are shown only as plain text in the window,
  after control, direction-override and zero-width characters are removed, and capped (titles 160 characters,
  briefs 700, a reply 32,000). They are kept in memory only while the window shows them: never written to the log,
  the report, the settings or any other file. Mission Control's error words are matched against a fixed list and
  shown as the companion's own sentences.
- **Freshness**: each request has a 10-second deadline for the whole exchange and is cancelled when the companion is
  hidden, paused, reconfigured or closed; only one request is ever in flight. Replies from an older configuration, or
  that arrive out of order, are discarded. A report whose `at` is more than 2 minutes old or ahead, goes backwards, or
  has not moved for 30 seconds is not shown as live; with no current report for 30 seconds the feed becomes "Lost
  contact".

## Design notes

- **Technology**: C# 5 on .NET Framework 4.8, compiled by Windows' own `csc.exe`. Windows Forms for the tray, panel
  and dialog; raw Win32 for the character windows.
- **Windows**: one small window per character plus one for the status label: `WS_POPUP` with `WS_EX_LAYERED |
  WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST`, drawn with `UpdateLayeredWindowIndirect`
  from a premultiplied DIB. A window is repainted only when its frame or badge changes, and only moved otherwise.
  Interact mode removes `WS_EX_TRANSPARENT`; transparent pixels still pass clicks through.
- **Window edges**: `EnumWindows` (top-most first), each window's DWM visible frame (`DWMWA_EXTENDED_FRAME_BOUNDS`),
  cloaking (`DWMWA_CLOAKED`), minimised, maximised, tool-window, always-on-top and title-bar styles, owner, and shell
  window classes. A window is an edge only if it is a visible, uncloaked, restored application window at least two
  characters wide and 80 px tall, not ours, with room above it on its monitor; the parts of the edge covered by
  windows above it are cut out. At most the 40 topmost candidates are looked at. Windows are read only while someone
  stands on an edge or is being dragged (every 300 ms, and on every foreground change).
- **Timing**: one timer whose interval is the time to the next frame change, 66 ms steps (15 Hz) while someone walks,
  up to 1 s when nothing changes.
- **DPI**: per-monitor DPI awareness v2 (with fallbacks, reported). Monitor rectangles and window frames are physical
  pixels; frames are compared with monitors only when per-monitor aware.
- **Code**: `src/Core/` is the tested logic (state mapping, world geometry, layout, motion, pause rules, settings,
  start-up plan, address parsing, token binding, the feed state machine and request loop, parsing, transport, and the
  interactive client in `Interactive.cs`: credential shape, untrusted text, route parsing, the companion transport and
  stream reader, and the approval and chat state machines).
  `src/App/` is the Windows part.

Enrolment without the dialog: `MissionControlCompanion.exe --store-token https://host` with the read-only token on standard
input does what Tray → Connect does (same checks, same DPAPI store, address saved to the settings) and prints nothing; exit
code 0 is stored, 10 address refused, 11 not a token, 12 could not be stored.

Test-only switches: `--demo`, `--exit-after <s>`, `--hide-after <s>`, `--report <file>`, `--config <file>`,
`--art <folder>`, `--data <folder>` (use a scratch folder instead of `%LOCALAPPDATA%\MissionControlCompanion`),
`--place <id> <x> <y>` (drop a character at a screen point after start-up, as a drag would).

`CompanionTests.exe <repo> [--only=<regex>] [--skip=<regex>] [--timeout=<ms>]`: every test runs on its own thread. If one
takes longer than the timeout (90 s by default; the whole suite normally takes about 10 seconds) the run prints
`FAIL <name> (HUNG ...)` and exits at once with code 2; it never carries on beside an abandoned thread.
`COMPANION_TESTS_VERBOSE=1` prints each test's name before it starts.

`test.ps1` also runs the suite under an external watchdog: if the whole run has not finished within 180 s (override with
`COMPANION_TESTS_LIMIT_S`) it kills the process and exits 124. That catches a stall no in-process timer can: on 11
December 2026 the suite sometimes stopped with every thread in the Windows wait state "Suspended" and no CPU use, at
a different test each time. It was not caused by the feed loop (the same build ran all 103 tests in about 7 seconds when it
was not suspended, and the loop's teardown tests pass on their own). The watchdog never resumes the process and no power
or efficiency setting is changed; a run killed this way is a failed run, so run it again.
On the owner's PC the stalls came in the first runs after `test.ps1` compiled a new `CompanionTests.exe` (seven of seven
watchdog-killed runs on 11 December), while the same, unchanged binary then ran all 103 tests in 6 seconds, many times;
the cause (something holding a freshly built unsigned executable) is not verified. `COMPANION_TESTS_NO_BUILD=1` reruns the
existing binary through the watchdog without compiling.

## What has been checked

Anything not listed here was not run. All on the owner's PC (Windows 11 Home 10.0.26300, two 3840×2160 monitors at
150%, .NET Framework 4.8 csc), 7 December 2026.

**Unit tests**: `powershell -ExecutionPolicy Bypass -File .\test.ps1` at 467b36b: 84 tests, 21,388 assertions passed,
0 failed, in 8 seconds (at 6574a09, twice: 84 tests, 21,382 assertions, 0 failed). The interactive client's tests run
against a local fixture server on 127.0.0.1 whose replies
are FIXTURES shaped like `docs/COMPANION-API.md`: credential shape, untrusted text, parsing, the host id check, the
decision body (exactly `{grant, version}`, `x-mc-request`, no `Origin`), a 409 leading to a fresh list with nothing
resent, 401 stopping and 429 waiting with no requests, conversations, the NDJSON stream (split lines and a split
character), cancelling (the connection closes and no other route is called), a dropped stream retried with the same
key and answered as a duplicate, no proxy, and server text never reaching anything written.

**Live run, read-only mode and desktop behaviour** (host: `claude/viewer-device-token` at 0e07668 on scratch data,
viewer token created through the operator route and stored with DPAPI; companion built from the RC4 working tree):
- Demo at 1.1 s, Live at 1.8 s (one task running, one waiting, one approval), Refused at 57.2 s after the viewer
  device was revoked at 62.8 s host time; 12 requests served, 11 answered 200 before the revocation.
- Per-monitor DPI v2; Windows Error Reporting exclusion confirmed in HKCU; both shortcuts registered.
- Two monitors joined into one floor at y 2088 from x −3840 to 3840; all eight characters placed from the registry
  (Ozo and Claude animated from v0.2; the other six stand and are labelled not yet animated).
- `--place claude 1600 795` landed on our own test window's top edge (feet 800); Claude went back to the floor at
  3.6 s when that edge went away. **Riding along with a moving window was not observed** (0 rides).
- 72 seconds with 8 windows: 1.13% of one core, working set 73.9 MB, private 50.2 MB; 1,677 repaints, 0 failed
  compositor updates; exit code 0; no processes left.
- The token secret, the device id and the private office text were absent from `companion.log`, `config.json` and
  the report.

**Live run, interactive routes** (host: `claude/viewer-device-token` at 69884b9 on scratch data, with a FIXTURE Ozo
model provider that streams 30 numbered pieces; the viewer token and two interactive credentials created through the
operator routes and stored with DPAPI; companion at 467b36b). The companion app connected its interactive credential
("connected (chat and approvals)", one request) while its feed went live. A scratch driver then used the same client
library and DPAPI store; 27 of 27 checks passed:
- the viewer token was refused by the interactive transport and the interactive credential by the read-only feed,
  both before sending; the session's host id matched the credential;
- a decision with an old version got 409 stale and nothing was recorded; the grant with the listed version got 200;
  the same decision again got 409 already decided; the list was then empty;
- conversations listed, models listed, a conversation created; a reply streamed (1 accepted, 30 deltas, 1 completed)
  and the history showed it completed; the same request key and body again was answered as a duplicate and the
  model was not called again;
- stopping after 3 deltas returned in 233 ms; the host saw the connection close, aborted the model call after 3
  pieces and stored the turn as cancelled; nothing else was called;
- a second credential, revoked on the host while connected, got 401, and the client sent nothing more;
- the per-credential budget answered 429 after 106 quick requests; the client then waited 60 s and sent nothing.
The three secrets, the private office text and the reply text were absent from every file the companion and the
driver wrote. The first two attempts found two problems: the harness had Ozo switched off, and the client created
conversations with no model, which Mission Control refuses to answer. The client now picks an installed model
(467b36b).

**Installer**: `install.ps1` and `uninstall.ps1` with `-Target`, `-StartMenu` and `-SettingsFolder` pointed at a
scratch folder: 82 manifest lines, unchanged after a second install; uninstall removed 42 files and the shortcut and
kept a file added by hand.

**Not run** (needs the owner, by hand): the tray menu, dragging with the mouse, the interactive window's buttons and
confirmation dialogs, Start with Windows against the real Run key, the hide shortcut held by another program, gaming
mode with a real game, and the installer into the real `%LOCALAPPDATA%Programs`. Windows support is not verified
until the owner has tried these.

## Known limits

- Not signed. Windows SmartScreen may ask before the first run of a locally built or installed program ("More info" →
  "Run anyway").
- Pausing is all-or-nothing across monitors.
- Full-screen detection does not cover a window that is full-screen on a monitor while another app has focus.
- Characters do not walk between floors that are not joined (different heights or scales); drag them instead.
- A character standing on a window edge is drawn above every window (it is always on top), so a window brought in
  front of that spot sends it back to the floor within 300 ms rather than hiding it.
- All animation art is provisional; six characters are not yet animated.
- The interactive window is plain Windows Forms. Replies are shown as plain text (no formatting).
- The interactive features target an unmerged host branch; if the contract changes before it merges, the client must
  follow.
