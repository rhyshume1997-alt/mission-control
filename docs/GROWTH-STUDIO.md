# Digital Growth Studio

Branch `claude/growth-studio` (from `c4df38e`). Migration `0032_growth_studio.sql`. Page: `/growth` ("Growth Studio" under Team).
It extends the existing business workspaces (`business_workspaces`, the `business` module and its gate) rather than adding a
second notion of a business. Each of the six workspaces is one business, and everything below is kept per workspace.

**Status.** Parts (a) enquiries and (b) site audits are **Implemented** and covered by automated tests (see Tests). Nothing
has been run against a real n8n, a real client or production. Parts (c) uptime link, (d) monthly report and (e) prospect
research are **not built yet**; the `kuma_monitor` column on a site is stored but not yet read.

## (a) Enquiries

| What | How |
|---|---|
| Inbox | `/growth`, Enquiries: status (new, contacted, qualified, proposal, won, lost, not a fit), follow-up date, link to a client, notes, filter, "follow-ups due". |
| Intake | `POST /api/v1/growth/intake` with `Authorization: Bearer gc-<id>.<secret>`. One lead, or `{ "leads": [...] }` up to 20. |
| Credential | Created on the Connections tab, **one per business and kind**, shown once, stored as a salted SHA-256 hash (the worker-credential pattern). Revocable. A credential cannot sign in; a session cookie does nothing on intake. Rate limited (60 a minute). |
| Payload | Exactly what `deploy/homelab/n8n/workflows/enquiry-logic.cjs` (branch `claude/n8n-demo-workflow`) emits for a result whose `status` is `new`: `leadId`, `ref`, `name`, `email`, `business`, `website`, `websiteHost`, `message`, `budgetBand`, `serviceInterest`, `serviceMatches`, `urgency`, `warnings`, `fitScore`, `fitBand`, `fitReasons`. The host re-validates every field, refuses unknown ones, and ignores duplicates (same `leadId` in the same business). |
| Synthetic data | An enquiry from an `example.*` or `.invalid` address is labelled "Synthetic test enquiry". |

**Not done yet:** the n8n workflow on `claude/n8n-demo-workflow` still has no outbound node, and its tests forbid one. To feed
this inbox the workflow needs one HTTP Request node posting each `status: new` result to
`https://<mission control>/api/v1/growth/intake` with the credential held in n8n's credential store. That is a change on that
branch with its own tests, and it needs n8n installed. Until then, test with the sample in "Try it".

**Client data rules, and where they are enforced**

- Per business: every query filters on `workspace_id`; a row from another business is "not found" (tested).
- Not in model prompts: `growth-store.ts` and `growth-router.ts` import no AI, agent, workspace or Ozo module and make no
  network call (a test reads the source to keep it so). Nothing sends an enquiry to a model; if that is ever wanted it must be an
  explicit owner action that names the enquiry.
- Not in logs: audit-log details carry ids and counts only (tested with a unique marker word in the name, email, message and notes).
- Owner can delete an enquiry outright (two clicks); deletion is audited by id.

## (b) Site audits

- The owner adds a site (name and public address). The address is checked (`src/lib/mission/growth/audit-url.ts`): http or https
  only, no user name or password, standard ports only, no IP addresses, nothing that is `localhost`, `.local`, `.internal`,
  `.lan`, `.home.arpa` or `.ts.net`. Query strings and fragments are dropped.
- **Run audit** queues one audit for the site. Nothing runs on the server.
- The **audit runner** (`tools/growth-audit/`) runs on the desktop and pulls queued audits with its own credential. It takes **one at a time**
  (the host also refuses a second claim while one is running), looks the name up and refuses any address that resolves to a private
  range (loopback, RFC 1918, link-local, CGNAT which includes Tailscale), then runs Lighthouse in a child process with a
  wall-clock timeout, a 1 GB JavaScript heap limit and a 512 KB output cap, and kills the whole process tree on timeout. The child
  gets a trimmed environment (no credential). An audit left "running" past six minutes is failed by the host.
- Lighthouse (Apache-2.0) and `chrome-launcher` (Apache-2.0) are pinned exactly in `tools/growth-audit/package.json`, **not** in the main
  package, so the production image does not carry a browser tool. Accessibility uses Lighthouse's own audits; axe-core (MPL-2.0) is not used.
- Stored: a short summary only (four scores, five timings, up to 25 failing audits with titles, warnings, final address, tool
  version), validated again by the host. The full report is never stored. History is kept per site (60 runs).
- Limit: a redirect the browser follows after the address check is not controlled; the summary records the final address reached.

### Setting up the runner (owner steps, on the desktop)

1. In Growth Studio, Connections, create a credential of kind "Audit runner" for the business. Copy it once into a file only your
   account can read, for example `C:\Users\<you>\mc-growth-runner.token` (do not paste it into any chat).
2. `cd tools/growth-audit && npm ci` (installs Lighthouse; about 100 MB, so do it when memory is free).
3. Run one audit at a time through the shared lock:
   `MC_URL=https://homelab.tail2152e0.ts.net MC_GROWTH_RUNNER_TOKEN_FILE=C:/Users/<you>/mc-growth-runner.token bash heavy.sh growth-audit node tools/growth-audit/runner.mjs --once`
   Without `--once` it polls every 30 seconds. Chrome or Edge must be installed; `MC_GROWTH_CHROME` names one explicitly.

### Try it (synthetic data, local development server)

```
curl -X POST -H "authorization: Bearer $TOKEN" -H "content-type: application/json" http://127.0.0.1:8080/api/v1/growth/intake \
  -d '{"status":"new","leadId":"lead-0123456789abcdef","name":"Sam Synthetic","email":"sam@placeholder.example.com","message":"A synthetic enquiry about a new website.","budgetBand":"500-1500","serviceInterest":"new-website","urgency":"low","fitScore":50,"fitBand":"possible","fitReasons":["+10 has a website"]}'
```

## Tests

- `node --test src/lib/mission/growth/growth.test.ts`: address safety, Lighthouse summary on a labelled synthetic report, intake schema.
- `node --test src/lib/mission/host/growth-host.test.ts`: through the real host: operator-only, request header and same origin,
  credential separation (session, wrong kind, revoked, unknown), strict validation, isolation between businesses, rate limit,
  no enquiry text in the audit log, queue and claim rules, stale-run recovery, migration order.
- `node --test tools/growth-audit/runner.test.mjs`: the runner's timeout, output cap, memory limit, trimmed environment and private-address refusal, with stand-in child scripts (no browser).
- A real Lighthouse run against a public address is recorded in `docs/GROWTH-STUDIO-EVIDENCE.md` if and when it was run.

## Limits

- Fixture and stand-in tests only for the runner's browser step until the real run is recorded.
- No message is ever sent to an enquirer or client. There is no email, no n8n call out, no webhook out.
- The enquiry inbox is read and written only by the owner (operator) and by the intake credential; viewers see nothing.
