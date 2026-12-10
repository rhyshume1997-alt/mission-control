# Reliability evidence, 10 December 2026

FIXTURES, NOT LIVE DATA. Captured on Windows from a scratch Mission Control server (build of commit e0500c5) with
an empty data directory and a "FIXTURE Lenovo" collector posting hand-written samples every 20 seconds:

- the main disk is 94% full;
- `jellyfin-jellyfin-1` is unhealthy and `searxng` is restarting;
- `uptime-kuma-uptime-kuma-1`, `umami-app` and `umami-db` are up.

Headless Chromium (Playwright) at 768 x 1024 (tablet, touch), 375 x 812 (phone, touch) and 1280 x 800 (desktop),
light theme, time zone Pacific/Auckland.

- `*-storage.png`: the Backups page. The maintenance report reads "Needs action" (no backup yet, data directory
  readable by others, rotations never recorded, live health problems).
- `*-kiosk-services.png`: the kiosk Services panel. Each tile's state comes from the container list, matched by
  exact Compose names: Jellyfin is Unhealthy, SearXNG is Restarting, Umami is Running, Uptime Kuma is Healthy, and
  n8n, AdGuard Home and Stirling PDF are Not running.
