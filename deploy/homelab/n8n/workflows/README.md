# Enquiry intake: the first Digital Growth Studio automation (synthetic demo)

**Status: written and unit-tested under plain Node; NOT yet run inside n8n.** n8n is not installed yet. The workflow
file has never been imported into n8n 3.4.5, so node parameters, the webhook behaviour and the stored-data behaviour
described below are from n8n's documented behaviour, not seen. Expect to fix small things on first import.

## What it does

It takes a website enquiry (name, email, business, website, message, budget band) and, with fixed rules and no AI:

1. **Validates**: rejects a missing name, an invalid email or a message under 10 characters.
2. **Tidies**: trims and collapses whitespace, lower-cases the email, turns the website into a plain `https://host/path`
   (query strings dropped; never fetched), maps budgets such as "£500-£1,500", "under 500" or "5k+" to a band
   (`under-500`, `500-1500`, `1500-5000`, `5000-plus`, `not-sure`, `unspecified`).
3. **Classifies**: service interest (new website, website fixes, online shop, SEO, advertising, automation, branding,
   or general enquiry) by keyword rules; urgency (high, medium, low) by keyword rules; a 0-100 **fit score** from
   listed points (budget, has a website, gave a business name, business-style email address, message length, a named
   service, urgency). Every lead carries `fitReasons`, so you can see why. Obvious spam wording or two or more links
   gives `spam`, which is kept out of the leads.
4. **De-duplicates** on the email address, or on the same website host plus the same name.
5. **Stores** each new lead in the workflow's own stored data (inside n8n's data volume) and returns one result per enquiry.

The rules live in one file, [`enquiry-logic.cjs`](enquiry-logic.cjs). `build-workflow.mjs` copies it unchanged into the
"Process enquiries" Code node of [`enquiry-intake.workflow.json`](enquiry-intake.workflow.json), and the tests check the
two have not drifted. Edit the rules in the `.cjs` file, then run `node deploy/homelab/n8n/workflows/build-workflow.mjs`.
Rule changes alter the expected output and the hand table in the test: change them on purpose, not to make a test pass.

| File | What |
|---|---|
| `enquiry-logic.cjs` | the rules (pure JavaScript, no imports, no network) |
| `synthetic-enquiries.json` | 20 fictional enquiries (`example.com`/`.org`/`.net`/`.invalid` only), including duplicates, invalid, spam and untidy ones |
| `expected-output.json` | the classified output for that dataset, produced by the module and then checked against a hand-written table in the test |
| `enquiry-intake.workflow.json` | the importable n8n workflow |
| `build-workflow.mjs` | builds the workflow file from the two above |
| `enquiry-intake.test.mjs` | the tests |

## Tests (run here, on Windows, under Node 22)

`npm run test:n8n-demo` (or `node --test deploy/homelab/n8n/workflows/enquiry-intake.test.mjs`). They check: the
dataset is fictional; the module's output equals `expected-output.json` and the hand-written table; normalisers and
edge cases; the workflow parses, is exactly what `build-workflow.mjs` makes, has only the node types Manual Trigger,
Webhook, Code and Sticky Note, has no `credentials`, no URL outside `example.*`/`.invalid`, no `require`, `fetch`,
`process`, `$env` or similar; the Code node source is the module byte for byte plus the glue; and both Code nodes'
source, run in Node's `vm` with n8n's two helpers stubbed, reproduces the expected output (and finds every enquiry a
duplicate on a second run). That last test is a stand-in: it is **not** n8n's Code node runner.

## Import it (after n8n is installed)

1. Open n8n (`https://<lenovo>:5443` from a tailnet device, or the install tunnel) and sign in.
2. Create a new workflow (**Overview > Create workflow**), open the **...** menu at the top right and choose
   **Import from File...** (wording may differ slightly in 3.4.5), then pick `enquiry-intake.workflow.json`. Read the two
   Code nodes first: that is the point of importing a file rather than a template.
3. It arrives inactive. Do not activate it until you have run the demo.

## Run the demo

1. Click **Execute workflow** (it starts from "Run the demo"). The fixture node produces the 20 fictional enquiries and
   "Process enquiries" classifies them. Compare the output with `expected-output.json`: 13 new, 3 duplicates, 3 rejected,
   1 spam. Nothing is saved from this run, so it can be repeated.
2. To try the webhook, use the **test URL** shown on the "Enquiry webhook" node (it is `.../webhook-test/dgs-enquiry-demo`),
   click **Listen for test event**, then from a tailnet device:
   `curl -X POST -H 'Content-Type: application/json' -d '{"name":"Test Person","email":"test@example.com","message":"A synthetic test enquiry about a new website."}' <test URL>`
3. Activating the workflow gives the **production URL** (`.../webhook/dgs-enquiry-demo`). Only runs through that URL save
   leads to the workflow's stored data (n8n does not save stored data from manual runs). Posting the same enquiry twice then
   returns `duplicate`.

## What it deliberately does not do

- No email or any message sending; no replies to the enquirer.
- No external services, credentials, or HTTP requests out of n8n. The website address is tidied as text, never visited.
- No AI or LLM: every decision is a rule you can read, and each score lists its reasons.
- No real people, clients, prices or data: the dataset is fictional.
- No authentication on the webhook. It is reachable only on the tailnet (the installer's design); anyone on the tailnet can post to it.
- No file written to the host: n8n has no host folder mounted. Leads are kept in the workflow's stored data (see below).
- It is not a CRM. There is no way yet to view or export the stored leads other than from an execution's output.

## Known limits and things not verified

- **Not run in n8n.** The Code nodes use `$input.all()` and `$getWorkflowStaticData('global')`; whether 3.4.5's Code node
  (task runner) behaves as assumed is unverified, as is the webhook node's `lastNode` response.
- **Stored data** holds up to 5000 leads plus their duplicate keys, in the n8n database. It is meant for the demo.
  Reading it back is not built. A better store (n8n's Data table node, which needs a table created by hand in the UI, or a
  small file in the data volume via the Read/Write Files node, whose allowed folder must be checked first because the
  installer sets `N8N_USER_FOLDER=/home/node`) should be chosen after seeing what 3.4.5 offers.
- Fit scoring weights and keywords are a first guess, not tuned on real enquiries. Budgets are assumed to be in pounds.
- A webhook call handles at most 100 enquiries; extra ones are ignored and `truncated` is set.

## Connecting it to real enquiries later (needs the owner's approval first)

Nothing here touches a real site. Before any real enquiry goes in, the owner should decide and approve each step:

1. Which website form posts to it. The tailnet-only webhook cannot be called from the public internet, so a form on a
   public site cannot reach it directly. Options are a small relay the owner approves, or polling a mailbox or form tool
   with an n8n node and a credential (a credential is stored in n8n, encrypted, and is a separate approval).
2. A privacy check: enquiries are personal data. Decide retention, who sees the stored leads, and update the site's privacy notice.
3. Replace stored data with a proper store, and add a notification route (for example to Mission Control) as a separate,
   reviewed change. Sending email or replying to enquirers stays out until explicitly approved.
4. Re-tune the rules on a sample of real enquiries, kept out of this repository.
