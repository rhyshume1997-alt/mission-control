# Growth Studio: what was run (7 December 2026, Windows 11, Node 22.23.5)

| Check | Command | Result |
|---|---|---|
| Growth unit and host tests | `node --test src/lib/mission/growth/growth.test.ts src/lib/mission/host/growth-host.test.ts` | 15 of 15 pass |
| Runner safeguards (stand-in children, no browser) | `node --test tools/growth-audit/runner.test.mjs` | 7 of 7 pass |
| Typecheck | `npx tsc --noEmit` through heavy.sh | exit 0 |
| Build | `npx vite build` through heavy.sh | exit 0 |
| Real Lighthouse run, one public address (`https://example.com`, no client data) | `node --max-old-space-size=1024 tools/growth-audit/run-audit.mjs https://example.com` through heavy.sh | Lighthouse 13.7.0, mobile: performance 100, accessibility 96, SEO 80, best practice 100; three audits flagged (main landmark, meta description, link text). The summary passes the host's own schema. |

Not run: the runner against a running Mission Control (claim, run, complete end to end), a browser check of the `/growth` page, the full `npm test` suite, the n8n side (no outbound node exists), parts (c) to (e).
