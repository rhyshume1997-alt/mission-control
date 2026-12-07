// Builds enquiry-intake.workflow.json from enquiry-logic.cjs and synthetic-enquiries.json, so the Code node can never
// drift from the tested module. Run: node deploy/homelab/n8n/workflows/build-workflow.mjs
// With --write-expected it also rewrites expected-output.json from the module (review the diff by hand before committing).
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const lf = (text) => text.replace(/\r\n/g, "\n");
export const moduleSource = lf(readFileSync(join(here, "enquiry-logic.cjs"), "utf8"));
export const dataset = JSON.parse(readFileSync(join(here, "synthetic-enquiries.json"), "utf8"));

// Appended after the module source. n8n gives Code nodes $input and $getWorkflowStaticData. Nothing here calls out.
export const glueSource = `
// ---- n8n glue (not part of the tested module) ----
// Reads the incoming enquiries (a webhook POST body, or the fixture node's items), classifies them, and keeps a
// small list of leads and their de-duplication keys in this workflow's own stored data (inside n8n's data volume).
// Stored data is saved only when the workflow runs from its active (production) webhook, not from "Execute workflow".
const MAX_PER_CALL = 100;
const MAX_STORED_LEADS = 5000;
const stored = $getWorkflowStaticData('global');
stored.known = stored.known || {};
stored.leads = stored.leads || {};
const incoming = [];
for (const item of $input.all()) {
  const body = item.json && typeof item.json.body === 'object' && item.json.body !== null ? item.json.body : item.json;
  if (Array.isArray(body)) incoming.push(...body);
  else incoming.push(body);
}
const outcome = processEnquiries(incoming.slice(0, MAX_PER_CALL), stored.known);
const storedAt = new Date().toISOString();
let storageFull = false;
for (const result of outcome.results) {
  if (result.status !== 'new') continue;
  if (Object.keys(stored.leads).length >= MAX_STORED_LEADS) { storageFull = true; break; }
  stored.leads[result.leadId] = Object.assign({}, result, { storedAt: storedAt });
}
if (!storageFull) Object.assign(stored.known, outcome.newKnown);
return outcome.results.map((result) => ({
  json: Object.assign({}, result, { summary: outcome.summary, storageFull: storageFull, truncated: incoming.length > MAX_PER_CALL }),
}));
`;

export const fixtureSource =
  "// Fixture: 20 obviously fictional enquiries (example.com / example.org / example.net / .invalid only).\n" +
  "const enquiries = " + JSON.stringify(dataset, null, 2) + ";\n" +
  "return enquiries.map((enquiry) => ({ json: enquiry }));\n";

export function buildWorkflow() {
  return {
    name: "Digital Growth Studio: enquiry intake (synthetic demo)",
    nodes: [
      {
        parameters: {
          content:
            "## Enquiry intake (synthetic demo)\nValidates, tidies, classifies (service, urgency, fit score by fixed rules, no AI) and de-duplicates website enquiries.\n\n- Run it with **Execute workflow**: it uses 20 fictional enquiries.\n- The webhook accepts a POST with name, email, business, website, message, budget. Test URL first; activate for the production URL.\n- Sends nothing, calls nothing outside n8n, needs no credentials.\n- Leads are kept in this workflow's stored data only when run from the active webhook.",
          height: 260,
          width: 420,
        },
        id: "6d1f0c2e-0f64-4c0e-9a51-1b0d5c0a1001",
        name: "About this workflow",
        type: "n8n-nodes-base.stickyNote",
        typeVersion: 1,
        position: [0, -300],
      },
      {
        parameters: {},
        id: "6d1f0c2e-0f64-4c0e-9a51-1b0d5c0a1002",
        name: "Run the demo",
        type: "n8n-nodes-base.manualTrigger",
        typeVersion: 1,
        position: [0, 0],
      },
      {
        parameters: { mode: "runOnceForAllItems", language: "javaScript", jsCode: fixtureSource },
        id: "6d1f0c2e-0f64-4c0e-9a51-1b0d5c0a1003",
        name: "Synthetic enquiries (fixture)",
        type: "n8n-nodes-base.code",
        typeVersion: 2,
        position: [240, 0],
      },
      {
        parameters: { httpMethod: "POST", path: "dgs-enquiry-demo", responseMode: "lastNode", options: {} },
        id: "6d1f0c2e-0f64-4c0e-9a51-1b0d5c0a1004",
        name: "Enquiry webhook",
        type: "n8n-nodes-base.webhook",
        typeVersion: 2,
        position: [0, 220],
        webhookId: "6d1f0c2e-0f64-4c0e-9a51-1b0d5c0a1005",
      },
      {
        parameters: { mode: "runOnceForAllItems", language: "javaScript", jsCode: moduleSource + glueSource },
        id: "6d1f0c2e-0f64-4c0e-9a51-1b0d5c0a1006",
        name: "Process enquiries",
        type: "n8n-nodes-base.code",
        typeVersion: 2,
        position: [520, 100],
      },
    ],
    connections: {
      "Run the demo": { main: [[{ node: "Synthetic enquiries (fixture)", type: "main", index: 0 }]] },
      "Synthetic enquiries (fixture)": { main: [[{ node: "Process enquiries", type: "main", index: 0 }]] },
      "Enquiry webhook": { main: [[{ node: "Process enquiries", type: "main", index: 0 }]] },
    },
    active: false,
    settings: { executionOrder: "v1" },
    pinData: {},
    meta: { templateCredsSetupCompleted: true },
    tags: [],
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(join(here, "enquiry-intake.workflow.json"), JSON.stringify(buildWorkflow(), null, 2) + "\n");
  console.log("wrote enquiry-intake.workflow.json");
  if (process.argv.includes("--write-expected")) {
    const { processEnquiries } = createRequire(import.meta.url)("./enquiry-logic.cjs");
    writeFileSync(join(here, "expected-output.json"), JSON.stringify(processEnquiries(dataset, {}), null, 2) + "\n");
    console.log("wrote expected-output.json");
  }
}
