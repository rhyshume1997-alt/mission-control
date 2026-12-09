# Interface audit, second pass (9 December 2026)

Local server only (127.0.0.1, a scratch data folder, a test operator). The production site was not used.

- `before-*.png`: release candidate 3, light theme. `after-*.png`: this branch, light theme. `after-dark-*.png`: this
  branch, dark theme.
- `after-*-auditmission1`, `-auditchat1`, `-auditart1`: record pages filled with labelled FIXTURE records (long
  titles, an unbroken link, a wide table), written straight into the scratch database.
- `*-metrics.json`: per page and size, the page width, anything past the right edge and every control under 44 px.
  Produced by `capture.mjs` (Playwright 1.64.0, Chromium headless shell 1243, Node 22.23.5).
- `sidebar-jump.mjs`: records every width the sidebar paints at on a fresh load. Result on this branch:

| Case | Widths painted | Sidebar layout shift |
|---|---|---|
| Tablet 768 px, touch, no stored choice | 64 px from the first frame | none |
| Tablet 768 px, touch, stored wide | 240 px | none |
| Desktop 1280 px, mouse, no stored choice | 240 px | none |
| Desktop 900 px, mouse, stored narrow | 64 px | none |
| Tablet 768 px, touch, storage blocked | 64 px from the first frame | none |
| Tablet 768 px, touch, junk stored value | 64 px from the first frame | none |

Environment variables for the scripts: `MC_AUDIT_BASE` (server address), `MC_AUDIT_PASSWORD_FILE`,
`MC_AUDIT_CHROMIUM` (browser executable), `MC_AUDIT_THEME` (`light` or `dark`).

Kiosk tabs at 768 px with the root text size at 200%: no label clipped; the tabs grow from 48 to 98 px tall and wrap.
