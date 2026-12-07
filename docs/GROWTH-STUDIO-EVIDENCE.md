# Growth Studio: what was run (7 December 2026, Windows 11, Node 22.23.5)

| Check | Command | Result |
|---|---|---|
| Growth tests | `node --test src/lib/mission/growth/growth.test.ts src/lib/mission/host/growth-host.test.ts src/lib/mission/host/growth-extras.test.ts` | 19 of 19 pass |
| Runner safeguards incl. redirect and DNS tests, and a real Chrome against hostile local servers | `node --test tools/growth-audit/runner.test.mjs` | 11 of 11 pass (run directly, not through heavy.sh) |
| Typecheck | `npx tsc --noEmit` | exit 0 |
| Earlier: build | `npx vite build` through heavy.sh | exit 0 (before the (c) to (e) changes; not re-run) |
| Earlier: real Lighthouse run, `https://example.com`, before the address pinning | `run-audit.mjs` through heavy.sh | Lighthouse 13.7.0, mobile: performance 100, accessibility 96, SEO 80, best practice 100. Not re-run with the pinned rule. |
| Browser check of `/growth`, local dev server, synthetic data, system Chrome, via heavy.sh | Playwright script at 1440x900, 800x1280, 390x844 | All four tabs rendered at all three sizes, no horizontal overflow; uptime line, report download (no enquirer text, says not sent), research task queued. One console 404 for an unidentified resource on each page. |
| Full mission suite through heavy.sh | `npm run test:mission` | 572 tests, 567 pass, 5 fail: all known Windows-only (integration credential file mode, two commissioning tests, deployment safeguards, WAL snapshot file mode). One Growth-caused failure (SQLite page budget) was fixed afterwards and that test re-run alone: pass. |

Not run: the runner against a running Mission Control end to end; a real Lighthouse run through the pinned host-resolver rule; a live Kuma; the n8n side; a real agent run for research (the queue was checked, not an agent's output); `npm test` beyond `test:mission`.
