# Digital Growth Studio

Branch `claude/growth-studio` (from `c4df38e`). Migration `0032_growth_studio.sql`. Page: `/growth` ("Growth Studio" under Team).
It extends the existing business workspaces (`business_workspaces`, the `business` module and its gate) rather than adding a
second notion of a business. Each of the six workspaces is one business, and everything below is kept per workspace.

**Status.** Parts (a) enquiries, (b) site audits, (c) uptime link, (d) monthly report and (e) research are **Implemented** and covered
by automated tests (see Tests). The redirect and DNS risk in audits is closed (see Audit safety). Nothing has been run against a real
n8n, a real client, a live Kuma or production.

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

### Audit safety: redirects and DNS

An audit must not reach a private address through a redirect or through DNS. Four layers, all tested:

1. **Before launch** the runner resolves the host and refuses it if any answer is private: loopback, RFC 1918, link-local,
   CGNAT 100.64.0.0/10 (the tailnet), IPv6 unique-local and link-local, multicast and IPv4-mapped forms. The host also refuses such
   addresses when a site is added.
2. **Chrome is pinned.** It is started with `--host-resolver-rules="MAP <host> <checked ip>, MAP * ~NOTFOUND"`, so the page can only
   reach the one checked address, and every other name (a redirect target, an image, a script) fails to resolve. In the real-Chrome test a redirect to `127.0.0.1` and one to a `100.x` address were both refused, and so was a redirect to another name.
3. **After the run** the final address is checked: it must be http or https, on the same host as the one checked, and that host must
   still resolve publicly. Otherwise the result is thrown away and the audit fails with the reason. This catches DNS rebinding (a name that
   answered publicly for the check and privately afterwards).
4. Chrome also runs with `--no-proxy-server`, `--proxy-bypass-list=*` and `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`, so neither a proxy nor WebRTC is a way round the rule. A test serves a hostile page that requests `127.0.0.1`, `169.254.169.254` and a `100.x` address as images, scripts, frames, stylesheets, fetches, a beacon and a form, and shows a local server sees nothing (with a control that shows it would without the rule).
5. IPv6 is parsed to 16 bytes. Mapped (including `::ffff:7f00:1`), compatible, NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`) and 6to4 (`2002::/16`) forms are judged by the IPv4 address they carry; `fec0::/10` and `2001::/23` are refused outright; anything malformed is refused.
6. The child process has a trimmed environment, so even a mistaken request has no credential to leak.

Tests: stand-in tests for each rule, and one that starts a real Chrome against local servers (a hostile redirect to `127.0.0.1`, to
`100.78.237.15`, and to another name) and shows the secret page is never reached, with a control that shows it is reachable without the rule.

## (c) Uptime

Each site can name an Uptime Kuma monitor (its name, any case, or its number). Growth Studio never calls Kuma. It reads the reading Sys
already holds (the Lenovo collector's status-page report) and matches the monitor in it. The site shows one of: not linked, source
unavailable (no report for over three minutes, or Kuma could not be read), monitor not found, or the monitor's state with its 24-hour
uptime. Nothing is shown as online without a current reading that names the monitor. Stored history of uptime is Sys's, not Growth's.

## (d) Monthly report draft

`GET /api/v1/growth/w/<business>/report?month=YYYY-MM` (owner only) returns one standalone HTML page as a download. It is built from
the month's finished audits (scores, first against latest), counts of enquiries by status and fit, follow-ups due, and the current Uptime
Kuma reading per site. Enquirer names, emails, messages and notes never enter it. Every value is HTML-escaped and the page carries a
strict content security policy. It says it is a draft that has not been sent. There is no sending code: no email, no webhook.

## (e) Research tasks

On the Research tab the owner picks prospects or competitors, types a short sector or business-name subject, and picks an agent registered
from the matching template ("Website prospect researcher" or "Competitor research analyst"). Mission Control queues an ordinary agent task
(`queueBrief`) with the agent's own route and budget, the same gates and global stop. The brief is fixed text (see `growth/research.ts`);
research queuing is refused (409) while the agents module is off, refusals for a closed gate or the global stop are written to the audit log like the Agents page's own, and each owner may queue at most ten requests an hour (429 after that); only the subject is inserted, after refusing email addresses, phone numbers and links with sign-in details. No enquiry, client or site
data is in it. The brief says it is synthetic, public business-level information only, no private individuals, sources dated, uncertainty
stated. Output appears on the tab labelled agent-written, unchecked, and as a fixture run when the route is the fixture provider.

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
- `node --test src/lib/mission/host/growth-extras.test.ts`: uptime matching and staleness, the report (operator only, escaped, no enquiry text, download headers), research briefs and queueing (gates, template, global stop, no subject text in the audit log).
- `node --test tools/growth-audit/runner.test.mjs`: the runner's timeout, output cap, memory limit, trimmed environment, private-address refusal, pinned address, post-run discard of a redirect to 127.0.0.1, 100.x, IPv6, another host or a non-http address, DNS rebinding, and a real Chrome against hostile local servers (skipped where no Chrome is installed).
- A real Lighthouse run against a public address is recorded in `docs/GROWTH-STUDIO-EVIDENCE.md` if and when it was run.

## Limits

- The real-Chrome redirect test uses local servers; a real Lighthouse run through the pinned rule is recorded in the evidence file only if it was run.
- No message is ever sent to an enquirer or client. There is no email, no n8n call out, no webhook out.
- The enquiry inbox is read and written only by the owner (operator) and by the intake credential; viewers see nothing.

## Known limits

7. **Prompt injection through the research subject.** The subject is put into the brief as written. It is typed by the owner, limited to 300 characters on one line, and the output is labelled as an unchecked agent draft. Hostile web pages the agent reads are a bigger source of injection, and the same label covers them.
8. **Agent scope.** Any active agent built from the two research templates can be chosen, not only one tied to this business, so another business's agent memory could show up in the output. Subjects may include URLs with query strings (only `user:password@` is refused), so do not paste URLs that carry private tokens.
