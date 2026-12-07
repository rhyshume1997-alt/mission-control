# Tablet acceptance: the permanent headquarters screen (`/kiosk`)

For the Samsung tablet only. Nothing here has been run on the real tablet yet, so every row starts as **NOT RUN**.
Record what you see in the last column. The tablet signs in the normal way; the kiosk has no separate or anonymous access.

Address: `https://<your Mission Control address>/kiosk`. Use the HTTPS address, because the wake lock needs it.

## 1. Set up

| # | You do | You should see | Result |
|---|---|---|---|
| 1 | Open the address above in Chrome or Samsung Internet and sign in as the operator. | The kiosk page: "Mission Control" title, a green "Connected" mark, the clock, an Approvals count, the monitoring summary, and tabs Office, Monitoring, Services. | NOT RUN |
| 2 | Chrome menu, **Add to Home screen** (or **Install app**). Open it from the new icon. | It opens without the address bar. | NOT RUN |
| 3 | If the bars are still showing, tap **Settings**, then **Go full screen**. | The browser bars disappear. Tap again to leave. | NOT RUN |
| 4 | Turn the tablet to landscape, then portrait. | Both fit with no sideways scrolling. The office is fully visible in each. | NOT RUN |

## 2. The panels

| # | You do | You should see | Result |
|---|---|---|---|
| 5 | Tap **Office**. | The living office with the team list under it. Tap a character: their profile opens. | NOT RUN |
| 6 | Tap **Monitoring**. | Sys's summary from Uptime Kuma, such as "All online" or "1 offline", then each monitor with its state. If Kuma is not connected it says so. It never says "healthy" without a current reading. | NOT RUN |
| 7 | Tap **Services**. | Four tiles. Mission Control and Uptime Kuma show their state. Jellyfin shows its real Kuma state, or "Paused / not monitored" while it is not on the status page. n8n shows "Not installed". | NOT RUN |
| 8 | Tap the Uptime Kuma tile, then go back to the kiosk. | Uptime Kuma opens in the browser (port 3443). Jellyfin (port 8920) opens the same way. n8n has no link while it is not installed. | NOT RUN |
| 9 | Create a pending approval (or note how many are waiting). Look at **Approvals** at the top. | The number matches the Approvals page. Tapping it opens that page. | NOT RUN |

## 3. Rotation

| # | You do | You should see | Result |
|---|---|---|---|
| 10 | Settings: rotation on, 10 seconds. Tap **Done** and leave the tablet alone. | The panel changes about every 10 seconds, in order. | NOT RUN |
| 11 | Tap anywhere. | Rotation pauses. It resumes about 60 seconds after your last touch (adjustable). | NOT RUN |
| 12 | Settings: untick Monitoring. | Only the other two panels show and rotate. At least one panel always stays on. | NOT RUN |

## 4. Stay awake

| # | You do | You should see | Result |
|---|---|---|---|
| 13 | Settings: "Keep the screen awake" on. Leave the tablet alone for longer than its normal screen timeout, on power. | The screen stays on. The settings text says "Screen kept awake." | NOT RUN |
| 14 | Open the page by a plain `http://` address. | The setting explains it needs HTTPS, and tells you to set the tablet's own screen timeout to Never. The kiosk still works. | NOT RUN |

## 5. Night dimming

| # | You do | You should see | Result |
|---|---|---|---|
| 15 | Settings: set "Dim from" to two minutes from now and "until" to ten minutes from now. | Within a minute the screen goes dark, with "Touch to wake". | NOT RUN |
| 16 | Touch the screen. | It brightens for about 20 seconds (adjustable) and then dims again. The first touch does not press anything underneath. | NOT RUN |
| 17 | After the "until" time passes. | The screen returns to normal brightness by itself. Put the real hours back (default 22:00 to 07:00). | NOT RUN |

## 6. Reconnection

| # | You do | You should see | Result |
|---|---|---|---|
| 18 | Turn the tablet's Wi-Fi off. | At once (no waiting for a poll): "No network" at the top, a banner saying so, and the office shows nobody working. Monitoring and services say unknown, not healthy. | NOT RUN |
| 19 | Turn Wi-Fi back on. | It says "Reconnecting" (never "Connected" straight away), then reconnects by itself within a few seconds once Mission Control answers, with no reload. The banner goes away and "Connected" returns. | NOT RUN |
| 20 | With Wi-Fi on, stop Mission Control on the server for a minute, then start it. | "Reconnecting" and a banner with a countdown ("Next try in 8 s (attempt 4)"). Waits grow 2, 4, 8, 16, 32, then 60 seconds. When the server returns it recovers by itself. | NOT RUN |
| 21 | Sign out in another browser (or let the session expire). | "Signed out", the monitoring and approvals figures disappear (unknown), the Services panel hides the service addresses, and there is a button to open Mission Control and sign in. After you sign in on the tablet, the kiosk recovers by itself. | NOT RUN |

## 7. Settings stay on this tablet

| # | You do | You should see | Result |
|---|---|---|---|
| 22 | Change a setting, close the browser fully, reopen the kiosk. | The setting is still there. Another device is unaffected. | NOT RUN |

If anything differs, note the row number and what you saw instead.

Note on the keyboard: if the tablet has a keyboard, Tab and the arrow keys move between the panel tabs, Escape closes Settings, and Enter wakes a dimmed screen.
