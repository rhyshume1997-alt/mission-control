# Share-card tooling reference

## Brand-asset pass: sandbox contract

The /workspace/.grok/og-pending marker expires after 10 minutes.
Never wait_tasks or get_task_output for the brand task.

## Validate and hand over

`node scripts/brand-check.mjs --placeholder-ok`

`node scripts/write-atomic.mjs .grok/site.json.tmp src/lib/og/site.json`
