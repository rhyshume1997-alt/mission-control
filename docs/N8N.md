# n8n automation centre

Mission Control reads n8n. It never starts, stops, edits or activates a workflow. The centre lists workflows, recent runs, failures and whether anything needs a person, and feeds n8n's health into the Integrations overview.

**Status: built and tested against fixtures only.** The fixtures in `src/lib/mission/integrations/fixtures/` follow n8n's documented public API shape (`GET /api/v1/workflows`, `GET /api/v1/executions`); they are not recordings of a live instance. No test needs n8n. The client has not been run against a real n8n by this work. The homelab branch records a one-off real run against a test n8n 3.4.5 on a Windows PC (`/api/v1/executions?limit=100` and `/api/v1/workflows?limit=250` answered 200 with the key and 401 without it). Run the checks at the end of this page once you have a key.

## Setup

1. Run n8n as in `deploy/homelab/n8n` (homelab branch): loopback only, reached over Tailscale.
2. In n8n, create an API key with **only** the scopes to read workflows and executions (Settings, n8n API). Do not use an owner-wide key.
3. Put the key in a file readable only by the Mission Control service account, for example `/etc/mission-control/n8n-api-key` (mode 0600, the key alone on one line).
4. Set, in the service environment:

```
MC_N8N_URL=https://<lenovo>.<tailnet>.ts.net:5443
MC_N8N_API_KEY_FILE=/etc/mission-control/n8n-api-key
```

`MC_N8N_API_KEY` (the key itself in the environment) also works but is less private: use the file. The file wins if both are set. Unset `MC_N8N_URL` and the centre says "not configured". Preview and simulation hosts ignore both.

The address must be `https`, or `http` to a loopback, private or Tailscale address literal (for example `http://127.0.0.1:5678` when n8n runs on the same machine). The address is checked again on every request; link-local, multicast and unspecified addresses are always refused, and redirects are refused.

## The API key path, and what is done with it

* Read on the server only, from the file (or the environment). Mode and size are checked on Linux.
* Sent in the `x-n8n-api-key` header to the configured address and nowhere else.
* Never logged, never stored in the database, never returned by any route, and never put in an error message. Failures use fixed wording ("n8n refused the API key").
* The browser has no way to read, set or test it.

## A missing key is unverified, not degraded

If the key file is missing, empty or unreadable, no request is sent. n8n then shows as "Configured but unverified" with the reason, and no attempt is recorded. Degraded is reserved for a request that was really sent and failed.

## Read-only is enforced in code, not trusted from the key

The client allows only:

* `GET` on `/api/v1/workflows` and `/api/v1/executions`, with `limit` (1 to 250), `status` (a known execution status) and `includeData=false`. Run data (inputs and outputs) is never requested.
* Nothing else. There are no scope probes: every other n8n list endpoint (users, variables, tags, projects) returns data this app does not need, and no endpoint checks a key's scope without doing so. The centre therefore reports the key's scope as **Unknown** and asks you to confirm it in n8n.

Everything else is refused before a connection is made: any other method, any other path (so no retry, activate, deactivate or run endpoints), any other host or port, credentials in the address, and any other query parameter. Tests: `n8n.test.ts` ("n8n request allowlist") and `integrations-host.test.ts`.

**Mission Control cannot tell what the key can do.** An HTTP 404 would not prove a restriction either. Confirm the key's real scope yourself:

1. In n8n, open Settings, n8n API, and read the key's scopes. Only the workflow-read and execution-read scopes should be ticked.
2. Prefer a key you made for this alone, so it can be revoked without touching anything else.
3. Optionally, from a shell on the Lenovo, confirm a write is refused (this changes nothing if the key is correct, and creating a workflow if it is wrong is the point of the test, so use a throwaway n8n): `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "X-N8N-API-KEY: $(cat /etc/mission-control/n8n-api-key)" -H 'content-type: application/json' -d '{}' http://127.0.0.1:5678/api/v1/workflows` should print `401` or `403`, never `200`.

## What is read, and what counts as needing intervention

Up to 250 workflows and the newest 100 runs, once per page view at most every 30 seconds, with a 5 second timeout and 1 MB limit. A workflow needs intervention when it is active and its latest run failed (a later success clears it), or a run has waited over a day, or a run has been running over six hours. An inactive workflow's old failure stays in the history but asks for nothing. Failing workflows do not make the *integration* degraded: the integration is Operational when n8n answers and both lists read correctly. Unreachable, refused (401 or 403), timed-out and malformed answers are Degraded, and no figures from before are shown as current.

## Private access only

n8n is not on the public internet. It listens on loopback and is published to the tailnet with Tailscale Serve (port 5443 in the homelab plan). Mission Control reaches it from the same machine or over the tailnet. Do not open it with Funnel or a port forward.

## Backups

n8n's workflows, execution history and encrypted credentials live in its data volume (`n8n_n8n-data` in the homelab plan). Back that volume up with the same schedule as other volumes, and keep n8n's encryption key (`/etc/homelab-n8n/n8n.env`) with the backup but separate from the data: a backup without the key cannot decrypt credentials. Mission Control's own backup does not include n8n.

## Example workflows (fixture only)

`deploy/n8n/workflows/` holds import-ready JSON. Each is inactive, starts only by hand, uses fixture values, contains no credentials or web addresses, and ends in a "Nothing is sent" node. A test (`workflows.test.ts`) fails if one gains a node that can reach outside n8n, a credential, an address or an active flag.

* `hardware-alerts-dry-run.json`, `backup-verification-dry-run.json`, `scheduled-report-dry-run.json`, `ozo-notifications-dry-run.json`: show the wording and logic of the real versions.
* `business/`: RDH Coaching, Tolra, Build AI Here and other projects. **Not authorised for live use.** They draft text only: no email, publishing, record changes or customer contact. Authorising one for live use is a separate decision by you, with its own review.

Import with n8n's "Import from file", press "Test workflow", and read the result in the "What it would do" node.

## Checks once you have a key

1. Open Integrations. n8n should read Operational, with the time of last verification.
2. Open Automations. Workflows and recent runs should match n8n's own list.
3. Stop n8n. Within about 35 seconds a refresh should show Degraded with "n8n could not be reached" and the last verified time. Start it and it should recover.
4. Replace the key file with a wrong key. Degraded, "n8n refused the API key".
