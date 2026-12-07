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
    if (enquiry.email.includes("@")) assert.match(enquiry.email.toLowerCase(), /@([a-z0-9-]+\.)*(example\.(com|org|net)|[a-z0-9-]+\.invalid)$/, enquiry.id);
    assert.ok(!enquiry.website || /^(https?:\/\/)?([a-z0-9-]+\.)*(example\.(com|org|net))(\/|$)|^not a website$/i.test(enquiry.website), enquiry.id);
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
  assert.deepEqual(expected.summary, { received: 20, new: 13, duplicate: 3, rejected: 3, spam: 1, not_stored_cap_reached: 0 });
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
  assert.deepEqual(logic.normaliseWebsite("HTTP://www.Example.com/a/B/?q=1#x"), { website: "https://example.com/a/B", host: "example.com", unreadable: false });
  assert.deepEqual(logic.normaliseWebsite(""), { website: "", host: "", unreadable: false });
  assert.equal(logic.normaliseWebsite("javascript:alert(1)").unreadable, true);
  const budgets = { "£500-£1,500": "500-1500", "under 500": "under-500", "up to 1000": "500-1500", "over 1500": "1500-5000", "5k+": "5000-plus", "£10,000": "5000-plus", "": "unspecified", "no idea": "not-sure", "lots": "unspecified", "1500-5000": "1500-5000", "-5000": "unspecified", "£-5,000": "unspecified", "under-5000": "unspecified" };
  for (const [input, band] of Object.entries(budgets)) assert.equal(logic.normaliseBudget(input).band, band, input);
});

test("fit score is capped at 100 and lists its reasons", () => {
  const result = logic.processEnquiries([{ name: "Top Score", email: "t@example.com", business: "Top Co", website: "top.example.com", budget: "5000+", message: "Urgent: we need a new website built from scratch, with SEO and a shop, and we have a deadline this week so please reply today." }], {}).results[0];
  // Every reason is listed, so the weights themselves must add up to no more than 100.
  const listed = result.fitReasons.reduce((sum, reason) => sum + Number(/^\+(\d+)/.exec(reason)[1]), 0);
  assert.equal(result.fitReasons.length, 8);
  assert.equal(listed, result.fitScore);
  assert.equal(result.fitScore, 100);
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
  // A secret-shaped value must not be in the file: no long unbroken token outside the Code nodes' own source text.
  const withoutCode = JSON.stringify(workflow.nodes.map((node) => ({ ...node, parameters: { ...node.parameters, jsCode: undefined } })));
  assert.ok(!/[A-Za-z0-9+/=_-]{40,}/.test(withoutCode));
  const urls = workflowText.match(/https?:\/\/[^\s"'\\)]*/g) ?? [];
  for (const url of urls) {
    const host = url.replace(/^https?:\/\//, "").split(/[/?#]/)[0];
    assert.ok(host === "" || /(^|\.)example\.(com|org|net)$|\.invalid$/.test(host), `unexpected URL: ${url}`);
  }
  const code = workflow.nodes.filter((node) => node.type === "n8n-nodes-base.code").map((node) => node.parameters.jsCode).join("\n");
  for (const banned of [/\brequire\s*\(/, /\bimport\s*\(/, /\bfetch\s*\(/, /XMLHttpRequest/, /\bprocess\./, /\$env\b/, /\$helpers/, /httpRequest/i, /child_process/, /\beval\s*\(/, /new Function/]) {
    assert.ok(!banned.test(code), String(banned));
  }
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

const processSource = () => workflow.nodes.find((n) => n.name === "Process enquiries").parameters.jsCode;
const enquiry = (n) => ({ name: "Cap Tester " + n, email: "cap" + n + "@example.com", message: "A synthetic enquiry about a new website, number " + n + "." });

test("the webhook returns every result, not only the first", () => {
  const webhook = workflow.nodes.find((n) => n.type === "n8n-nodes-base.webhook");
  assert.equal(webhook.parameters.responseMode, "lastNode");
  assert.equal(webhook.parameters.responseData, "allEntries");
  // With allEntries n8n answers with the last node's items as an array of their json.
  const response = runCodeNode(processSource(), [{ json: { headers: {}, body: [enquiry(1), enquiry(2)] } }], {}).map((item) => item.json);
  assert.equal(response.length, 2);
  assert.deepEqual(response.map((r) => r.status), ["new", "new"]);
});

test("a batch that crosses the 5000-lead cap stays consistent: 4,999 stored plus 2 new", () => {
  const store = { known: {}, leads: {} };
  for (let i = 0; i < 4999; i += 1) store.leads["lead-fake" + i] = { fake: true };
  const body = [enquiry(1), enquiry(2)];
  const first = runCodeNode(processSource(), [{ json: { body } }], store).map((item) => item.json);
  assert.deepEqual(first.map((r) => r.status), ["new", "not_stored_cap_reached"]);
  assert.equal(first[0].summary.not_stored_cap_reached, 1);
  assert.equal(Object.keys(store.leads).length, 5000);
  assert.ok(store.known["e:cap1@example.com"]);
  assert.equal(store.known["e:cap2@example.com"], undefined);
  const second = runCodeNode(processSource(), [{ json: { body } }], store).map((item) => item.json);
  assert.deepEqual(second.map((r) => r.status), ["duplicate", "not_stored_cap_reached"]);
  assert.equal(Object.keys(store.leads).length, 5000);
  const pure = logic.processEnquiries([enquiry(1), enquiry(2)], {}, 1);
  assert.deepEqual(pure.results.map((r) => r.status), ["new", "not_stored_cap_reached"]);
  assert.deepEqual(Object.keys(pure.newKnown), ["e:cap1@example.com"]);
});

test("the optional shared token: off by default, enforced once the owner sets it", () => {
  const token = ["demo", "token", String(process.pid)].join("-"); // assembled at run time, never in the repository
  assert.match(processSource(), /const REQUIRED_TOKEN = '';/);
  const secured = processSource().replace("const REQUIRED_TOKEN = '';", "const REQUIRED_TOKEN = '" + token + "';");
  const body = enquiry(7);
  const bad = runCodeNode(secured, [{ json: { headers: {}, body } }], {});
  assert.equal(bad[0].json.status, "unauthorised");
  const wrong = runCodeNode(secured, [{ json: { headers: { "x-dgs-intake-token": "wrong" }, body } }], {});
  assert.equal(wrong[0].json.status, "unauthorised");
  const good = runCodeNode(secured, [{ json: { headers: { "x-dgs-intake-token": token }, body } }], {});
  assert.equal(good[0].json.status, "new");
  // Without a token set, a call with no header is accepted (the demo default); a manual run has no headers at all.
  assert.equal(runCodeNode(processSource(), [{ json: { headers: {}, body } }], {})[0].json.status, "new");
  assert.equal(runCodeNode(secured, [{ json: body }], {})[0].json.status, "new");
});

test("stricter email validation", () => {
  for (const bad of ["a..b@example.com", ".a@example.com", "a.@example.com", "a@-example.com", "a@example-.com", "a@exa..mple.com", "a@example", "a b@example.com", "a@@example.com"]) {
    assert.equal(logic.normaliseEmail(bad), "", bad);
  }
  for (const good of ["a.b+tag@example.com", "a@sub-domain.example.org"]) assert.equal(logic.normaliseEmail(good), good);
});

test("a malformed negative budget does not raise the score", () => {
  const result = logic.processEnquiries([{ name: "Neg Budget", email: "neg@example.com", message: "short message here", budget: "-5000" }], {}).results[0];
  assert.equal(result.budgetBand, "unspecified");
  assert.deepEqual(result.warnings, ["budget-unreadable"]);
});

test("an alternate address that matched by website and name is remembered by email", () => {
  const first = logic.processEnquiries([
    { name: "Alt Person", email: "one@example.com", website: "alt.example.com", message: "A synthetic enquiry about a new website." },
    { name: "Alt Person", email: "two@example.com", website: "https://alt.example.com/", message: "Same person, work address, same enquiry." },
  ], {});
  assert.equal(first.results[1].matchedOn, "website-and-name");
  const later = logic.processEnquiries([{ name: "Alt Person", email: "two@example.com", message: "Writing again with no website this time." }], first.newKnown);
  assert.equal(later.results[0].status, "duplicate");
  assert.equal(later.results[0].duplicateOf, first.results[0].leadId);
});

test("lead ids are 64-bit and a collision never overwrites another lead", () => {
  assert.match(logic.leadIdFor("e:a@example.com"), /^lead-[0-9a-f]{16}$/);
  // Force a clash: pretend another key already owns the id this email would get.
  const clash = logic.leadIdFor("e:clash@example.com");
  const out = logic.processEnquiries([{ name: "Clash Test", email: "clash@example.com", message: "A synthetic enquiry about a new website." }], { "e:other@example.com": clash });
  assert.notEqual(out.results[0].leadId, clash);
  assert.ok(out.results[0].leadId.startsWith(clash));
});
