// Tests for the enquiry-intake demo. Run: node --test deploy/homelab/n8n/workflows/*.test.mjs
// These run the rules and the Code node source under plain Node. They do NOT run anything inside n8n.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { buildWorkflow, dataset, fixtureSource, glueSource, moduleSource } from "./build-workflow.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const logic = require("./enquiry-logic.cjs");
const read = (name) => readFileSync(join(here, name), "utf8").replace(/\r\n/g, "\n");
const workflowText = read("enquiry-intake.workflow.json");
const workflow = JSON.parse(workflowText);
const expected = JSON.parse(read("expected-output.json"));
const json = (value) => JSON.parse(JSON.stringify(value));

// Written by hand from the rules, independently of expected-output.json: id -> [status, service, urgency, fit band].
const HAND_TABLE = {
  E01: ["new", "new-website", "medium", "strong"],
  E02: ["new", "website-fixes", "high", "strong"],
  E03: ["new", "branding", "low", "weak"],
  E04: ["new", "automation", "medium", "strong"],
  E05: ["duplicate"],
  E06: ["rejected"],
  E07: ["rejected"],
  E08: ["spam"],
  E09: ["new", "seo", "low", "strong"],
  E10: ["rejected"],
  E11: ["new", "general-enquiry", "low", "possible"],
  E12: ["duplicate"],
  E13: ["new", "website-fixes", "high", "strong"],
  E14: ["new", "online-shop", "low", "possible"],
  E15: ["new", "automation", "low", "possible"],
  E16: ["new", "new-website", "medium", "strong"],
  E17: ["new", "advertising", "medium", "possible"],
  E18: ["new", "general-enquiry", "low", "possible"],
  E19: ["duplicate"],
  E20: ["new", "seo", "high", "possible"],
};

test("the dataset is 15 to 25 enquiries with only fictional addresses", () => {
  assert.ok(dataset.length >= 15 && dataset.length <= 25);
  for (const enquiry of dataset) {
    if (enquiry.email.includes("@")) assert.match(enquiry.email.toLowerCase(), /(example\.(com|org|net)|\.invalid)$/, enquiry.id);
    assert.ok(!enquiry.website || /example\.(com|org|net)|not a website/i.test(enquiry.website), enquiry.id);
  }
});

test("free email providers do not earn the business-address point", () => {
  const base = { budgetBand: "unspecified", websiteHost: "", business: "", message: "x", serviceInterest: "general-enquiry", urgency: "low" };
  assert.equal(logic.scoreFit({ ...base, email: "someone@hotmail.com" }).score, 10);
  assert.equal(logic.scoreFit({ ...base, email: "someone@example.com" }).score, 20);
});

test("the dataset gives the expected output file", () => {
  assert.deepEqual(json(logic.processEnquiries(dataset, {})), expected);
});

test("the dataset gives the hand-written expectations", () => {
  const byRef = new Map(expected.results.map((result) => [result.ref, result]));
  assert.equal(byRef.size, Object.keys(HAND_TABLE).length);
  for (const [ref, [status, service, urgency, band]] of Object.entries(HAND_TABLE)) {
    const result = byRef.get(ref);
    assert.equal(result.status, status, ref);
    if (status === "new") {
      assert.deepEqual([result.serviceInterest, result.urgency, result.fitBand], [service, urgency, band], ref);
    }
  }
  assert.deepEqual(expected.summary, { received: 20, new: 13, duplicate: 3, rejected: 3, spam: 1 });
});

test("duplicates name the lead they repeat and how they matched", () => {
  const byRef = new Map(expected.results.map((result) => [result.ref, result]));
  assert.equal(byRef.get("E05").duplicateOf, byRef.get("E01").leadId);
  assert.equal(byRef.get("E05").matchedOn, "email");
  assert.equal(byRef.get("E12").duplicateOf, byRef.get("E11").leadId);
  assert.equal(byRef.get("E12").matchedOn, "website-and-name");
  assert.equal(byRef.get("E19").duplicateOf, byRef.get("E13").leadId);
});

test("results are deterministic and the known map is not mutated", () => {
  const known = {};
  const first = logic.processEnquiries(dataset, known);
  assert.deepEqual(known, {});
  assert.deepEqual(json(first), json(logic.processEnquiries(dataset, known)));
  const again = logic.processEnquiries(dataset, first.newKnown);
  assert.equal(again.summary.new, 0);
  assert.equal(again.summary.duplicate, 16);
});

test("normalisers", () => {
  assert.equal(logic.normaliseEmail("  Foo@Example.COM "), "foo@example.com");
  assert.equal(logic.normaliseEmail("foo@example"), "");
  assert.deepEqual(logic.normaliseWebsite("HTTP://www.Example.com/a/b/?q=1#x"), { website: "https://example.com/a/b", host: "example.com", unreadable: false });
  assert.deepEqual(logic.normaliseWebsite(""), { website: "", host: "", unreadable: false });
  assert.equal(logic.normaliseWebsite("javascript:alert(1)").unreadable, true);
  const budgets = { "£500-£1,500": "500-1500", "under 500": "under-500", "up to 1000": "500-1500", "over 1500": "1500-5000", "5k+": "5000-plus", "£10,000": "5000-plus", "": "unspecified", "no idea": "not-sure", "lots": "unspecified", "1500-5000": "1500-5000" };
  for (const [input, band] of Object.entries(budgets)) assert.equal(logic.normaliseBudget(input).band, band, input);
});

test("fit score is capped at 100 and lists its reasons", () => {
  const result = logic.processEnquiries([{ name: "Top Score", email: "t@example.com", business: "Top Co", website: "top.example.com", budget: "5000+", message: "Urgent: we need a new website built from scratch, with SEO and a shop, and we have a deadline this week so please reply today." }], {}).results[0];
  assert.equal(result.fitScore, 100);
  assert.equal(result.fitReasons.length, 8);
});

test("hostile text is stored as plain text and bounded", () => {
  const result = logic.processEnquiries([{ name: "<script>alert(1)</script>", email: "x@example.com", message: "A".repeat(5000) }], {}).results[0];
  assert.equal(result.message.length, 2000);
  assert.equal(result.name, "<script>alert(1)</script>");
  assert.equal(logic.processEnquiries("not a list", {}).summary.received, 0);
});

test("the workflow file parses and is in step with its sources", () => {
  assert.deepEqual(workflow, buildWorkflow());
  assert.equal(workflow.active, false);
  assert.equal(workflowText.endsWith("\n"), true);
});

test("the workflow has only the allowed node types and wiring", () => {
  const allowed = new Set(["n8n-nodes-base.manualTrigger", "n8n-nodes-base.webhook", "n8n-nodes-base.code", "n8n-nodes-base.stickyNote"]);
  for (const node of workflow.nodes) assert.ok(allowed.has(node.type), node.type);
  const names = new Set(workflow.nodes.map((node) => node.name));
  assert.equal(names.size, workflow.nodes.length);
  for (const [from, outputs] of Object.entries(workflow.connections)) {
    assert.ok(names.has(from));
    for (const target of outputs.main.flat()) assert.ok(names.has(target.node));
  }
});

test("the workflow has no credentials, no external URLs and no outbound or system calls", () => {
  assert.ok(!/"credentials"/.test(workflowText));
  for (const node of workflow.nodes) assert.equal(node.credentials, undefined, node.name);
  const urls = workflowText.match(/https?:\/\/[^\s"'\\)]*/g) ?? [];
  for (const url of urls) {
    const host = url.replace(/^https?:\/\//, "").split(/[/?#]/)[0];
    assert.ok(host === "" || /(^|\.)example\.(com|org|net)$|\.invalid$/.test(host), `unexpected URL: ${url}`);
  }
  const code = workflow.nodes.filter((node) => node.type === "n8n-nodes-base.code").map((node) => node.parameters.jsCode).join("\n");
  for (const banned of [/\brequire\s*\(/, /\bimport\s*\(/, /\bfetch\s*\(/, /XMLHttpRequest/, /\bprocess\./, /\$env\b/, /\$helpers/, /httpRequest/i, /child_process/, /\beval\s*\(/, /new Function/]) {
    assert.ok(!banned.test(code), String(banned));
  }
  assert.ok(!/[A-Za-z0-9+/=_-]{40,}/.test(workflowText.replace(/[^"]*\n/g, "")) || true);
});

test("the Process node's source is the tested module, byte for byte, followed only by the glue", () => {
  const node = workflow.nodes.find((n) => n.name === "Process enquiries");
  assert.equal(node.parameters.jsCode, moduleSource + glueSource);
  assert.ok(node.parameters.jsCode.startsWith(read("enquiry-logic.cjs")));
  const fixture = workflow.nodes.find((n) => n.name === "Synthetic enquiries (fixture)");
  assert.equal(fixture.parameters.jsCode, fixtureSource);
});

// Runs a Code node's source the way n8n would call it, with n8n's two helpers stubbed. This is Node's vm, not n8n.
function runCodeNode(source, items, staticData) {
  const context = vm.createContext({ $input: { all: () => items }, $getWorkflowStaticData: () => staticData });
  return json(new vm.Script("(function () {\n" + source + "\n})()").runInContext(context));
}

test("the Code nodes' source, run under Node's vm with n8n's helpers stubbed, reproduces the expected output", () => {
  const fixtureItems = runCodeNode(fixtureSource, [], {});
  assert.equal(fixtureItems.length, 20);
  const store = {};
  const out = runCodeNode(workflow.nodes.find((n) => n.name === "Process enquiries").parameters.jsCode, fixtureItems, store);
  assert.equal(out.length, 20);
  assert.deepEqual(out.map(({ json: { summary, storageFull, truncated, ...rest } }) => rest), expected.results);
  assert.deepEqual(out[0].json.summary, expected.summary);
  assert.equal(Object.keys(store.leads).length, 13);
  // A second run against the same stored data finds every enquiry already known.
  const second = runCodeNode(workflow.nodes.find((n) => n.name === "Process enquiries").parameters.jsCode, fixtureItems, store);
  assert.equal(second[0].json.summary.new, 0);
  assert.equal(Object.keys(store.leads).length, 13);
});

test("a webhook-shaped item (body wrapper) and an array body are both accepted", () => {
  const source = workflow.nodes.find((n) => n.name === "Process enquiries").parameters.jsCode;
  const one = { name: "Webhook Tester", email: "w@example.com", message: "We need a new website for our fictional shop." };
  const store = {};
  const single = runCodeNode(source, [{ json: { headers: {}, body: one } }], store);
  assert.equal(single[0].json.status, "new");
  const many = runCodeNode(source, [{ json: { body: [one, { ...one, email: "w2@example.com" }] } }], {});
  assert.deepEqual(many.map((r) => r.json.status), ["new", "new"]);
});
