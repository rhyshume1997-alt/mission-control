# Testing strategy

v0.1.0 already separates template tests, Mission Control tests, collector tests, typecheck, audit, and build. Keep that split. Do not delete an assertion to go green. The handover's evidence is the baseline. This planning branch does not re-run that suite against new product code, because there is no new product code.

## For every later release

- Unit tests for pure policy: retention, tariff selection, double-counting, approval hash, privacy class.
- Adapter tests against fixtures recorded from official examples, plus timeout, 401, and garbage JSON.
- Permission tests: viewer, expired session, revoked collector, approval expiry, hash mismatch.
- Disconnect and stale tests that still expect null, not zero.
- Duplicate execution and idempotency tests for any job runner.
- A disk-budget test that stops optional ingest.
- Backup `check` versus a restore rehearsal, asserted as different states.
- Browser checks at 3840×2160, 1920×1200, and 390×844, including keyboard access to the new pages.
- A note of container RSS during the test, not a pass/fail pretending to be the laptop.

## What does not count

A fixture that says `gpu: null` does not prove the RTX 5080. A speed-test fixture does not prove the office Wi-Fi. A solar fixture does not prove the inverter. The UI concepts in this branch are not acceptance tests.

## Commissioning evidence, separate from CI

When hardware exists, record the command, the time, and the raw result outside the git history if it contains a serial number or a token. The repository gets the conclusion ("collector enrolled, GPU name matched, temperature sensor null") and not the secret.
