import assert from "node:assert/strict";
import { it } from "node:test";
import { checkAuditUrl, isPrivateAddress } from "./audit-url.ts";
import { auditSummary, summariseLighthouse } from "./audit-summary.ts";
import { enquiryUpdate, intakeBody, isSyntheticEmail, validFollowUpDate } from "./enquiry.ts";

it("audit addresses: public sites pass and are normalised, anything inside a private network is refused", () => {
  assert.deepEqual(checkAuditUrl("Example.COM"), { ok: true, url: "https://example.com", host: "example.com" });
  assert.deepEqual(checkAuditUrl("http://shop.example.co.uk/about/?utm=1#x"), { ok: true, url: "http://shop.example.co.uk/about", host: "shop.example.co.uk" });
  for (const bad of ["localhost", "http://127.0.0.1", "https://[::1]", "https://2130706433", "http://0x7f.0.0.1", "https://nas.local", "https://box.home.arpa", "https://x.ts.net", "javascript:alert(1)", "file:///etc/passwd", "https://a@b.example.com", "https://example.com:22", "", "ab", "https://single", "x".repeat(300)]) {
    assert.equal(checkAuditUrl(bad).ok, false, bad);
  }
});
it("private address ranges include loopback, RFC 1918, CGNAT (Tailscale), link-local and IPv6 equivalents", () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "100.64.0.1", "100.78.237.15", "169.254.169.254", "0.0.0.0", "224.0.0.1", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "999.1.1.1"]) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:2800:220:1:248:1893:25c8:1946"]) assert.equal(isPrivateAddress(a), false, a);
});

it("IPv6 forms that carry an IPv4 address, and reserved ranges, are judged by what they carry", () => {
  const refused = ["::ffff:7f00:1", "::ffff:a00:1", "::ffff:100.78.237.15", "::127.0.0.1", "::10.0.0.1", "::7f00:1", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "64:ff9b::10.1.2.3", "64:ff9b:1:0:0:7f:0:1", "2002:7f00:1::", "2002:a9fe:a9fe::1", "2002:c0a8:101::", "fec0::1", "feff::1", "2001::1", "2001:1::1", "2001:1ff::1", "::", "::1", "0:0:0:0:0:0:0:1", "fe80::1%eth0", "not:an:address::::x", "1:2:3:4:5:6:7:8:9"];
  for (const a of refused) assert.equal(isPrivateAddress(a), true, a);
  const allowed = ["64:ff9b::808:808", "2002:808:808::", "::ffff:8.8.8.8", "::808:808", "2001:200::1", "2606:4700::1111", "2a00:1450:4009:81f::200e"];
  for (const a of allowed) assert.equal(isPrivateAddress(a), false, a);
});

// A SYNTHETIC Lighthouse-shaped object, not from any real site.
const fixtureLhr = {
  lighthouseVersion: "13.0.0-fixture", finalDisplayedUrl: "https://fixture.example.com/", fetchTime: "2026-12-07T12:00:00.000Z", configSettings: { formFactor: "desktop" },
  categories: {
    performance: { score: 0.82, auditRefs: [{ id: "largest-contentful-paint", weight: 25 }, { id: "unused-css-rules", weight: 0 }] },
    accessibility: { score: 0.71, auditRefs: [{ id: "color-contrast", weight: 7 }, { id: "image-alt", weight: 10 }, { id: "tabindex", weight: 7 }] },
    seo: { score: 0.92, auditRefs: [{ id: "meta-description", weight: 1 }] },
    "best-practices": { score: 1, auditRefs: [] },
  },
  audits: {
    "largest-contentful-paint": { score: 0.6, title: "Largest Contentful Paint", numericValue: 3100.456, displayValue: "3.1 s" },
    "unused-css-rules": { score: 0.2, title: "Reduce unused CSS" },
    "color-contrast": { score: 0, title: "Background and foreground colours have a sufficient contrast ratio", scoreDisplayMode: "binary" },
    "image-alt": { score: 1, title: "Images have alt attributes" },
    tabindex: { score: null, title: "No element has a tabindex greater than 0", scoreDisplayMode: "notApplicable" },
    "meta-description": { score: 0, title: "Document does not have a meta description", scoreDisplayMode: "binary" },
    "cumulative-layout-shift": { numericValue: 0.0312 },
  },
  runWarnings: ["The page loaded slowly.", 7],
};
it("a Lighthouse result is reduced to scores, metrics and the audits that failed, and passes its own schema", () => {
  const s = summariseLighthouse(fixtureLhr);
  assert.deepEqual(s.scores, { performance: 82, accessibility: 71, seo: 92, bestPractices: 100 });
  assert.equal(s.formFactor, "desktop");
  assert.equal(s.metrics.largestContentfulPaintMs, 3100.456);
  assert.equal(s.metrics.cumulativeLayoutShift, 0.0312);
  assert.equal(s.metrics.speedIndexMs, null, "a missing metric stays null, not zero");
  assert.deepEqual(s.failing.map((f) => f.id), ["color-contrast", "meta-description", "largest-contentful-paint"]);
  assert.deepEqual(s.warnings, ["The page loaded slowly."]);
  assert.doesNotThrow(() => auditSummary.parse(s));
});
it("a summary with unknown fields, out-of-range scores or oversize lists is refused", () => {
  const s = summariseLighthouse(fixtureLhr);
  assert.throws(() => auditSummary.parse({ ...s, html: "<script>" }));
  assert.throws(() => auditSummary.parse({ ...s, scores: { ...s.scores, seo: 101 } }));
  assert.throws(() => auditSummary.parse({ ...s, failing: Array.from({ length: 26 }, () => s.failing[0]) }));
  assert.throws(() => auditSummary.parse({ ...s, tool: "other" }));
});

const lead = { status: "new", leadId: "lead-0123456789abcdef", name: "Sam Synthetic", email: "SAM@Placeholder.Example.com", message: "A synthetic message of enough length.", budgetBand: "unspecified", serviceInterest: "seo", urgency: "low", fitScore: 40, fitBand: "possible", fitReasons: [] };
it("intake accepts one lead or a list, tidies text and lower-cases the email, and refuses everything else", () => {
  const one = intakeBody.parse({ ...lead, name: "  Sam\u0007 Synthetic  " });
  assert.equal(one.length, 1);
  assert.equal(one[0]!.name, "Sam  Synthetic", "control characters become spaces and the ends are trimmed");
  assert.equal(one[0]!.email, "sam@placeholder.example.com");
  assert.equal(intakeBody.parse({ leads: [lead, { ...lead, leadId: "lead-0123456789abcdee" }] }).length, 2);
  for (const bad of [{ ...lead, status: "spam" }, { ...lead, leadId: "x" }, { ...lead, urgency: "now" }, { ...lead, fitScore: 101 }, { ...lead, extra: 1 }, { leads: [] }, { leads: Array.from({ length: 21 }, () => lead) }, "text", null]) {
    assert.throws(() => intakeBody.parse(bad));
  }
});
it("synthetic addresses are recognised, and follow-up dates must be real days", () => {
  assert.equal(isSyntheticEmail("a@b.example.com"), true);
  assert.equal(isSyntheticEmail("a@example.org"), true);
  assert.equal(isSyntheticEmail("a@thing.invalid"), true);
  assert.equal(isSyntheticEmail("a@realbusiness.co.uk"), false);
  assert.equal(isSyntheticEmail("a@notexample.com"), false);
  assert.equal(validFollowUpDate("2026-12-31"), true);
  assert.equal(validFollowUpDate("2026-02-30"), false);
  assert.throws(() => enquiryUpdate.parse({ status: "won", other: 1 }));
  assert.throws(() => enquiryUpdate.parse({ clientId: "client-1" }));
});
