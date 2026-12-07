# Mission Control desktop companion (Windows prototype)

Mission Control's characters on the Windows desktop, outside the browser: they stand and walk along the bottom of each
monitor's work area, just above the taskbar, and show what Mission Control says they are doing. It is a prototype: no
installer, no Windows service, no startup entry and no registry changes. You start it by hand.

Status: **prototype, demo mode only until the server follow-up below exists.** Mission Control has no read-only token
for a device like this yet, so today the companion always runs in "Demo — not connected" mode, with characters idling
and never shown as working.

## Start it

Everything it needs ships with Windows 11 (the .NET Framework 4.8 C# compiler and Windows Forms). Nothing is downloaded.

```powershell
cd <repository>\desktop-companion
powershell -ExecutionPolicy Bypass -File .\build.ps1     # builds bin\MissionControlCompanion.exe and copies the art
.\bin\MissionControlCompanion.exe                        # starts it; a tray icon appears
```

To stop it: tray icon → Quit. Only one copy runs at a time. `bin\` is git-ignored: the program and the copied art are
never committed. Run `build.ps1` again after pulling new art.

Unit tests (pure logic, no window, no network):

```powershell
powershell -ExecutionPolicy Bypass -File .\test.ps1
```

## Using it

- **Click-through by default.** The characters never take focus and clicks pass through them to whatever is underneath.
- **Interact mode**: press **Ctrl+Alt+Shift+M** (or tray → Interact). Click a character to open a small panel with its
  current activity from Mission Control, a note on what art it has, and a link that opens Mission Control in your
  browser (Ozo's link goes to Approvals). Press the hotkey again to go back to click-through. Clicking the orange
  "Demo — not connected" label explains the connection state.
- **Tray icon**: show or hide the characters (double-click also toggles), interact mode, per-character visibility,
  full-screen pausing, Connect, Open Mission Control, open the settings folder, Quit.
- **Ozo appears only when approvals are waiting** (live mode). He walks in, and his panel links to Approvals. The
  companion cannot approve anything.
- **Automatic pause**: the characters hide, the animation timer stops and polling stops while
  - a full-screen app or game is in front, on any monitor: Windows reports exclusive Direct3D full screen; or the
    window in front covers its whole monitor (its visible frame, not its invisible borders) and either has no title bar
    or, not maximised, exactly matches the monitor; or Windows reports "busy" or presentation mode and the window in
    front covers its monitor. An ordinary maximised window never counts, even with an auto-hiding taskbar;
  - a heavy app from the settings list is in front (default `Resolve.exe`, DaVinci Resolve);
  - the screen is locked or the session is away.
  They come back on their own when that ends. While paused the only work is a foreground-change hook plus a check every
  3 seconds.
- **Monitors**: one strip window per monitor, on the bottom of its work area, sized for that monitor's DPI. Characters
  are shared between monitors in proportion to their width (or kept on the primary monitor, see settings). Plugging in
  or removing a monitor, changing scaling, or moving the taskbar rebuilds the layout.
- Windows' "Animation effects" setting off means still characters and no strolling.

## What each character does

Same honesty rules as the office (`src/lib/mission/characters/office-state.ts` and `office-sim.ts`): a character works
only while Mission Control says a real task bound to it is running; strolling is idle behaviour, never shown as work;
with no live feed nobody works.

| Mission Control status | On the desktop |
|---|---|
| Live, working or reviewing (states `type`, `build`, `research`, `read`, `draw`, `review`, `think`) | Stays at its spot, idle loop, green dot; panel shows the real reason, e.g. "Working: …" |
| Live with a missing or unrecognised state | Idle, no badge: never shown as work |
| Live or available, waiting (approval or queue) | Stays at its spot, amber dot |
| Available, idle | Idle loop; characters with real walk frames stroll now and then |
| Disconnected | Still image, grey "z" |
| Not connected | Faded still (or hidden, with `hideNotConnected`) |
| Finished or failed a task (last 20 s) | Tick or "!" badge |
| Demo, refused, unreachable or stale feed | Everyone idles; the label says which; nobody works |

Art, from the committed files only (copied into `bin\art` by `build.ps1`):

| Character | Source | Movement |
|---|---|---|
| Claude, Ozo | Animation handover v0.2 (`docs/art/animation-handover-v0.2/pack/`, provisional) | Walk with `walk_SE` (screen right) and `walk_SW` (screen left, the pack's mirrored clip), `stand_SE`/`stand_SW` for 2.5 s on arrival, then `idle_front` |
| Sys | Character pack v0.1 (`public/characters/v0.1/sys/`, provisional) | Walks with his v0.1 walk frames, mirrored by the companion for walking left; stands on his still, facing the way he last walked |
| ChatGPT, Gemini, Grok, Qwen, Meta | v0.2 `idle_front` (the legacy v0.1 idle loops) | **No walk frames: they idle in place.** The panel says so. `stillsMayGlide: true` lets them move as an unchanged still, which the office allows; it is off by default and never a bounce or tilt |

`build.ps1` copies only the files the companion uses (manifests, stills, and the `idle_front`, `walk_SE`, `walk_SW`,
`stand_SE` and `stand_SW` strips) from those committed folders into `bin\art\v0.1` and `bin\art\v0.2`. The web app's
own runtime copy of the v0.2 atlases is planned under `public/characters/v0.2/` on the office branch; once that is
merged, `build.ps1` can read from there instead (the strip and manifest layout must match).

Not used on the desktop: the v0.2 `sit`, `seated`, `type` and `standup` clips face a desk (NE/NW) and there is no desk
on a taskbar; working is shown by the badge instead.

## Settings

`%LOCALAPPDATA%\MissionControlCompanion\config.json`, written with defaults on first start. Restart after editing by
hand (the tray changes save themselves).

| Key | Default | Meaning |
|---|---|---|
| `missionControlUrl` | `""` | Mission Control's address, e.g. `https://mission.example`. HTTPS only (plain HTTP only for localhost) |
| `characters` | all `true` | Per-character visibility. `ozo: true` means "appear when approvals wait" |
| `heavyApps` | `["Resolve.exe"]` | Process names that pause the companion while in front (`.exe` optional, any case) |
| `pauseOnFullScreen` | `true` | Pause behind full-screen apps and games |
| `monitors` | `"all"` | `"all"` or `"primary"` |
| `sizePx` | `96` | Character height in logical pixels (48 to 256), scaled per monitor DPI |
| `interactHotkey` | `"Ctrl+Alt+Shift+M"` | Two or more modifiers plus a letter or digit, or one modifier plus F1–F24 |
| `stillsMayGlide` | `false` | Let characters without walk frames move as an unchanged still |
| `hideNotConnected` | `false` | Hide characters Mission Control reports as not connected |
| `pollSeconds` | `5` | Polling interval while live (5 to 300) |

Files in that folder, and nowhere else: `config.json`, `token.dat` (the token and the address it belongs to,
DPAPI-encrypted), `companion.log` (problems only, capped at 256 KB; fixed wording and status codes only, never the
token and never anything from a reply).

## Connecting to Mission Control

The companion never reads browser cookies, saved passwords or any other stored credential. It uses its own read-only
token, which you paste once into tray → **Connect to Mission Control…**. The token is encrypted with Windows DPAPI for
your Windows account (`CurrentUser` scope, plus fixed program entropy) and stored as
`%LOCALAPPDATA%\MissionControlCompanion\token.dat`, **together with the origin (scheme, host and port) it was given
for**, inside the same encrypted blob. It is released only when the configured address has that same origin, checked
again just before each request, and sent only as `Authorization: Bearer …` over HTTPS (plain HTTP only to
localhost); redirects are not followed. Changing the address without entering a new token forgets the old one, and a
token stored for another origin is never used. "Forget token" in the same dialog deletes it.

Until a matching token and address are both stored, it runs in **Demo — not connected** mode. A refused token
(401/403), a missing endpoint (404), a redirect or an unreachable host shows "Not connected" with the reason in the
label's panel. Replies are trusted only while current:

- Each request has a 10-second deadline for the whole exchange (connection and full body), and is cancelled when the
  companion is hidden, paused or reconfigured. A reply to a request started under an older configuration (token
  forgotten, address changed, hidden) is thrown away.
- Freshness comes from Mission Control's own `at` timestamp: a report more than 2 minutes old or more than 2 minutes
  ahead of this PC's clock, one that goes backwards, or one whose `at` has not moved for 30 seconds is not shown as
  live. A live feed with no current report for 30 seconds becomes "Lost contact" and stops driving anyone.

## Server follow-up (owner): the endpoint and token the companion needs

Mission Control has nothing suitable today. The office's data, `GET /api/v1/office/state` in
`src/lib/mission/host/router.ts`, accepts only the operator's browser session cookie (`mc_session`); the only bearer
credentials are collectors (which write telemetry) and desktop workers (which run tasks). Reusing either for a display
would give it more than it needs, so no server code was added. What is needed:

1. **A "viewer device" credential**: created by the operator in Settings, shown once, stored as `sha256` like collector
   tokens (`token_hash`, `newToken()` gives 43 base64url characters, which the companion accepts), named, revocable,
   with `created_at`, `last_used_at` and an audit entry on creation, use and revocation. It grants read access to the
   one endpoint below and nothing else: no session, no writes, no other routes.
2. **`GET /api/v1/office/companion`**, authenticated only by `Authorization: Bearer <viewer token>`, 401 for an
   unknown or revoked token, 404 when the AI Agents module is off (as the office), GET only. It returns the statuses the
   office already computes, so the state logic stays in one place:

   ```json
   {
     "at": 1765100000000,
     "approvalsPending": 2,
     "statuses": [
       { "id": "claude", "presence": "live", "state": "build", "reason": "Working: …", "place": "station",
         "taskId": "…", "partner": null, "oneShot": null, "counts": { "running": 1, "waiting": 0, "queued": 2 } }
     ]
   }
   ```

   `statuses` is `officeState(snapshot)` from `src/lib/mission/characters/office-state.ts`, built from the same snapshot
   `/api/v1/office/state` assembles; `approvalsPending` is the number of approvals in state `pending` (as the office
   counts them). Nothing else from the snapshot (no costs, runs, workers or prompts) is needed. The companion shows
   `reason` (which can contain a task title) only in its panel on your own desktop.
3. Consider rate limiting per token (the companion polls every 5 seconds while showing, and not at all while paused).

Once that exists: create a viewer token in Mission Control, then tray → Connect, paste the address and the token.

## Design notes

- **Technology**: C# 5 on .NET Framework 4.8, compiled by Windows' own `csc.exe`; no `dotnet` SDK is installed on this
  machine and none is needed. Windows Forms for the tray, panel and dialog; raw Win32 for the overlay.
- **Overlay**: per monitor, a `WS_POPUP` window with `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW |
  WS_EX_NOACTIVATE | WS_EX_TOPMOST`, drawn with `UpdateLayeredWindowIndirect` from a premultiplied 32-bit DIB.
  Interact mode removes only `WS_EX_TRANSPARENT`; fully transparent pixels still pass clicks through. Only changed
  rectangles are repainted and sent to the compositor. Frames are scaled once per size, so drawing never rescales.
- **Timing**: one timer whose interval is the time to the next frame change (each frame's own duration from the
  manifests), 66 ms steps (15 Hz) while someone walks, up to 1 s when nothing changes. Idle loops share one clock so most frame
  changes land together.
- **DPI**: the process asks for per-monitor DPI awareness v2, falling back to v1, the Windows 8.1 call, then system
  awareness; the mode it got is in the report (and in the log if it is not per-monitor). Monitor rectangles are then
  physical pixels and each monitor's scale comes from `GetDpiForMonitor`.
- **Compositor failures**: if `UpdateLayeredWindowIndirect` and the `UpdateLayeredWindow` fallback both fail, the
  strip is marked not presented and repainted whole on the next check (within 2 s).
- **Pause detection**: `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)` plus a 2 s check (3 s while paused):
  `GetForegroundWindow`, the process image name (`QueryFullProcessImageName`, limited access), window and monitor
  rectangles, the DWM visible frame (`DWMWA_EXTENDED_FRAME_BOUNDS`), the title-bar and maximised styles, and
  `SHQueryUserNotificationState`.
- **Code**: `src/Core/` is the logic `test.ps1` tests: state mapping, layout, motion, pause rules, settings, token
  binding, the feed state machine (`FeedMachine`), feed and manifest parsing, and the HTTP transport (tested against
  local test servers on 127.0.0.1). `src/App/` is the Windows part.

Test-only switches: `--demo` (ignore any token), `--exit-after <s>`, `--hide-after <s>`, `--report <file>` (writes
monitors, strips, art, pause decisions, CPU and memory), `--config <file>`, `--art <folder>`.

## What has been checked (7 December 2026)

On the development desktop: Windows 11 Home 10.0.26300, .NET Framework 4.8 (`csc` 4.8.x, C# 5), two 3840 × 2160
monitors at 150% scaling (the second to the left of the primary), taskbar at the bottom.

| Check | Result |
|---|---|
| `test.ps1` | 48 tests, 20,405 assertions, 0 failed (includes the loopback server tests: good reply, drip-fed reply cut off by the deadline, cancellation, redirect not followed, token never sent to another origin, reply text never logged) |
| `build.ps1` | Builds with no warnings; 9.3 MB of art copied |
| Start, demo mode, 95 s (`--demo --hide-after 70 --exit-after 95`, `pauseOnFullScreen: false`) | Both monitors found with the right scale; one strip window per monitor at the bottom of each work area (3840 × 177 at y = 1911, physical pixels); extended style `0x080900A8` (layered, transparent, tool window, topmost, no-activate); all eight art sets loaded; hotkey registered; foreground hook installed; quit by itself with exit code 0 and no process left |
| CPU while showing (7 characters, Claude and Sys strolling) | 0.58% of one core over 70 s (process CPU time, measured inside and outside the process) |
| CPU while hidden | 0 ms over 25 s |
| Memory | 66 MB working set, 50 MB private |
| After the review fixes, 50 s (`--demo --hide-after 35 --exit-after 50`, `pauseOnFullScreen: false`) | DPI awareness per-monitor v2; 0.67% of one core while showing over 35 s; 0 ms while hidden over 15 s; 67 MB working set, 48 MB private; 729 redraw passes, 0 failed compositor updates; exit code 0, no process left |
| Full-screen rule after the review fixes (default settings, 8 s) | Paused after 2 s: the app in front had no caption and its frame (from the compositor) exactly covered the second monitor, with Windows reporting "busy" (state 2) |
| Pausing behind a full-screen app | Seen for real: with the Claude desktop app covering a whole monitor (Windows reported "busy", state 2), the companion paused after 2 s |
| Visual check | A one-off capture of the primary strip showed the characters drawn with transparency over the app behind, feet on the work area's edge, and the "Demo — not connected" label (capture deleted afterwards) |

Not run yet: live mode (no server endpoint exists), interact mode and the panel by hand, the tray menu by hand,
monitors being added or removed while running, DPI changes while running, a heavy app such as DaVinci Resolve in
front (the rule is unit-tested only), and anything on a machine other than this one. The CPU figures do not include the
Desktop Window Manager's own work in composing the windows.

## Known limits

- Not signed. Windows SmartScreen may ask before the first run of a locally built program.
- Pausing is all-or-nothing across monitors (a full-screen game on one monitor hides the characters on all).
- Full-screen detection does not cover a window that is full-screen on a monitor while another app has focus.
- Characters stay on their own monitor; they do not walk between monitors.
- The text in the panel uses Windows Forms at the monitor's scale; on mixed-DPI setups it is sized for the monitor the
  character is on.
- All animation art is provisional (see the pack's README and `docs/CHARACTER-ASSET-GAPS.md`).
