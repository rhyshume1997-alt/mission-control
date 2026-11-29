import assert from "node:assert/strict";
import { it } from "node:test";
import { competitorReport, prospectReport, siteAuditReport, type PageResult } from "./analysis.ts";
import { extractFacts } from "./html.ts";
import { docReport, repoMonitorReport } from "./repo.ts";
import { cell, clean, renderMarkdown } from "./report.ts";
import { auditPage, type Fetched } from "./site-audit.ts";

const NOW = Date.UTC(2026, 5, 1, 12);
const good = `<!doctype html><html lang="en"><head><title>Harbour Plumbing | Emergency plumbers in Leeds</title><meta name="description" content="Family-run plumbers covering Leeds with 24 hour call-outs, boiler repair and bathroom fitting. Free quotes."><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="canonical" href="https://harbour.example.test/"><meta property="og:title" content="Harbour"><meta name="generator" content="WordPress 6.4"></head><body><h1>Leeds plumbers</h1><h2>Boilers</h2><h2>Bathrooms</h2><img src="a.jpg" alt="A boiler"><a href="/contact">Contact</a><a href="/pricing">Pricing</a><a href="https://other.example.test/">partner</a><p>${"We repair boilers and fit bathrooms across Leeds. ".repeat(20)}</p><footer>© 2026 Harbour</footer></body></html>`;
const bad = `<html><head><script>var x = "<h1>not a heading</h1>";</script></head><body><img src=a.jpg><img src=b.jpg alt=""><p>Hi</p><footer>Copyright 2019 Old Co</footer></body></html>`;
const fetched = (url: string, over: Partial<Fetched> = {}): Fetched => ({ url, finalUrl: url, status: 200, ms: 300, sslDaysLeft: 90, headers: { "strict-transport-security": "max-age=1", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'self'" }, redirects: [], fetchedAt: NOW, ...over });

it("HTML facts are extracted with one linear scan, ignoring script contents and bounding hostile input", () => {
  const f = extractFacts(good, "https://harbour.example.test/");
  assert.deepEqual([f.title, f.lang, f.viewport, f.canonical, f.generator, f.ogTitle], ["Harbour Plumbing | Emergency plumbers in Leeds", "en", true, "https://harbour.example.test/", "WordPress 6.4", "Harbour"]);
  assert.deepEqual([f.h1, f.h2], [["Leeds plumbers"], ["Boilers", "Bathrooms"]]);
  assert.deepEqual([f.images, f.links, f.contactHint, f.pricingHint, f.copyrightYear], [{ total: 1, missingAlt: 0 }, { internal: 2, external: 1 }, true, true, 2026]);
  assert.ok(f.textChars > 800);
  const b = extractFacts(bad, "http://old.example.test/");
  assert.deepEqual([b.h1, b.title, b.viewport, b.scripts, b.images, b.copyrightYear, b.contactHint], [[], "", false, 1, { total: 2, missingAlt: 2 }, 2019, false], "markup inside a script is not a heading");
  const started = Date.now();
  const hostile = extractFacts("<a ".repeat(200_000) + "<" .repeat(50_000) + `<title>${"x".repeat(900_000)}`, "https://x.test/");
  assert.ok(Date.now() - started < 2000, "hostile input is handled in bounded time");
  assert.equal(hostile.truncated, true);
  assert.ok(extractFacts('<meta name="description" content="a"><meta name="description"', "https://x.test").metaDescription.length <= 300);
  assert.equal(extractFacts("", "not a url").title, "");
});

it("the audit reports each observed problem with evidence and an action, ranks by severity, and scores transparently", () => {
  const clean1 = auditPage(fetched("https://harbour.example.test/"), extractFacts(good, "https://harbour.example.test/"), NOW);
  assert.deepEqual(clean1.findings.map((x) => x.id), [], "a well-formed page has no findings");
  assert.equal(clean1.score, 100);
  const slow = auditPage(fetched("http://old.example.test/", { status: 503, ms: 4200, sslDaysLeft: 5, headers: { server: "Apache/2.4.1" }, redirects: ["a", "b", "c"] }), extractFacts(bad, "http://old.example.test/"), NOW);
  const ids = slow.findings.map((x) => x.id);
  for (const id of ["status", "https", "cert", "slow", "hsts", "server", "redirects", "title", "description", "h1-missing", "viewport", "alt", "thin", "contact", "copyright"]) assert.ok(ids.includes(id), id);
  assert.deepEqual(slow.findings.slice(0, 4).map((x) => x.severity), ["high", "high", "high", "high"]);
  assert.ok(slow.findings.every((x) => x.evidence && x.action && x.finding));
  const expected = Math.max(0, 100 - slow.findings.reduce((n, x) => n + { high: 15, medium: 7, low: 3 }[x.severity], 0));
  assert.equal(slow.score, expected);
  assert.ok(auditPage(fetched("https://x.test/", { sslDaysLeft: 20 }), null, NOW).findings.some((x) => x.id === "cert" && x.severity === "medium"));
  assert.ok(auditPage(fetched("https://x.test/"), extractFacts('<html lang="en"><head><meta name="robots" content="noindex"><title>Some title here</title></head><body></body></html>', "https://x.test/"), NOW).findings.some((x) => x.id === "noindex" && x.severity === "high"));
});

it("a site audit report is actionable: ranked actions, a findings table, sources with times, and stated limits", () => {
  const pages: PageResult[] = [
    { fetched: fetched("https://harbour.example.test/"), facts: extractFacts(good, "https://harbour.example.test/") },
    { fetched: fetched("https://old.example.test/", { ms: 3500, headers: {} }), facts: extractFacts(bad, "https://old.example.test/") },
  ];
  const r = siteAuditReport(pages, NOW);
  assert.ok(r.actions.length >= 5 && r.actions[0]!.title.length > 10);
  assert.ok(r.actions.every((a) => [1, 2, 3].includes(a.priority) && a.evidence));
  assert.equal(r.sources.length, 2);
  assert.ok(r.limitations.some((l) => /without running scripts/.test(l)));
  const md = renderMarkdown(r);
  assert.match(md, /^# Website audit: harbour\.example\.test, old\.example\.test/);
  assert.match(md, /## Recommended actions\n1\. \*\*Do first:/);
  assert.match(md, /\| high \| availability|\| high \| performance|\| medium \|/);
  assert.match(md, /## What this report could not verify/);
  assert.ok(md.length < 40_000);
});

it("untrusted page text cannot break tables or inject control characters, and reports are bounded", () => {
  const evil = `<html lang="en"><head><title>x | y\u0007 | z</title></head><body><h1>Head | line\nbreak</h1></body></html>`;
  const f = extractFacts(evil, "https://x.test/");
  const r = siteAuditReport([{ fetched: fetched("https://x.test/"), facts: f }], NOW);
  const md = renderMarkdown(r);
  assert.equal([...md].some((c) => c.charCodeAt(0) < 32 && c !== "\n"), false);
  assert.equal(cell("a|b\nc\u0001", 20), "a/b c");
  assert.equal(clean("a".repeat(500), 50).length, 50);
  const huge = { ...r, sections: [{ heading: "h", body: "y".repeat(500_000) }] };
  assert.ok(renderMarkdown(huge).length <= 40_000);
});

it("prospect research states weakness only where the evidence shows it and invents nothing about the business", () => {
  const r = prospectReport([
    { fetched: fetched("https://old.example.test/", { ms: 3500, headers: {} }), facts: extractFacts(bad, "https://old.example.test/") },
    { fetched: fetched("https://harbour.example.test/"), facts: extractFacts(good, "https://harbour.example.test/") },
  ], NOW);
  const md = renderMarkdown(r);
  assert.match(md, /\| old\.example\.test \| .*first response took 3500 ms.* \| .*better hosting/i);
  assert.match(md, /\| harbour\.example\.test \| No clear weakness found/);
  assert.equal(r.actions.filter((a) => a.priority < 3).length, 1);
  assert.ok(r.limitations.some((l) => /Nothing about the business itself/.test(l)));
  assert.ok(r.limitations.some((l) => /not drafted or sent/.test(l)), "no outreach is generated");
  assert.equal(/revenue|employees|CEO|founder/i.test(md.replace(/Nothing about the business itself \(size, revenue, decision makers, contact details\)/, "")), false);
});

it("competitor research compares like for like and reports only differences found in the pages", () => {
  const a = fetched("https://a.example.test/");
  const b = fetched("https://b.example.test/", { ms: 900 });
  const r = competitorReport([{ fetched: a, facts: extractFacts(good, a.url) }, { fetched: b, facts: extractFacts(bad, b.url) }], NOW);
  const md = renderMarkdown(r);
  assert.match(md, /\| a\.example\.test \| Harbour Plumbing .*\| Leeds plumbers \| yes \| yes \| yes \|/);
  assert.match(md, /\| b\.example\.test \| none \| none \| no \| no \| no \|/);
  assert.ok(r.summary.some((s) => /Only a\.example\.test links to a pricing page/.test(s)));
  assert.ok(r.limitations.some((l) => /Prices, features and customer numbers are not read/.test(l)));
  const failed = competitorReport([{ fetched: fetched("https://c.example.test/", { status: 0 }), facts: null }], NOW);
  assert.ok(failed.limitations.some((l) => /could not be fetched/.test(l)));
});

it("repository monitoring uses only live, fresh snapshots, ranks failures first, and never reports health from missing evidence", () => {
  const live = (rows: any[], age = 600_000) => ({ asOf: NOW - age, source: "live" as const, rows });
  const r = repoMonitorReport({
    repositories: live([{ repository: "octo/app", openPullRequests: 7, defaultBranchChecks: "failing", lastPushDaysAgo: 90 }]),
    ci: live([{ repository: "octo/app", workflow: "CI", status: "completed", conclusion: "failure", branch: "main", minutesAgo: 12 }]),
    deployments: live([{ project: "site", state: "error", target: "production", minutesAgo: 30 }]),
  }, NOW);
  assert.deepEqual(r.actions.map((a) => a.priority), [1, 2, 3, 1, 1]);
  assert.ok(r.actions[0]!.title.includes("failing checks on octo/app"));
  assert.ok(r.sources.length === 3 && r.sources.every((s) => /minutes old/.test(s.status)));
  const none = repoMonitorReport({}, NOW);
  assert.match(none.summary[0]!, /health is unknown \(not good\)/);
  assert.equal(none.actions[0]!.title.startsWith("Connect GitHub"), true);
  const fixture = repoMonitorReport({ repositories: { asOf: NOW, source: "fixture", rows: [{ repository: "x/y", defaultBranchChecks: "passing" }] } }, NOW);
  assert.ok(fixture.limitations.some((l) => /only fixture data exists/.test(l)));
  assert.equal(fixture.sections.length, 0, "fixture data is not used for monitoring");
  const stale = repoMonitorReport({ repositories: live([{ repository: "x/y" }], 40 * 3_600_000) }, NOW);
  assert.ok(stale.limitations.some((l) => /older than 36 hours and was not used/.test(l)));
});

it("documentation review finds concrete gaps and builds a skeleton from the real package scripts without inventing behaviour", () => {
  const r = docReport({ repository: "octo/app", readme: "# App\nA tool.", packageJson: JSON.stringify({ name: "app", scripts: { build: "x", test: "y", lint: "z" } }), rootFiles: ["README.md", "package.json", "src"], fetchedAt: NOW }, NOW);
  const titles = r.actions.map((a) => a.title);
  assert.ok(titles.some((t) => t.startsWith("Add README sections: Installation or setup, Usage, Testing, Configuration, Contributing, License")));
  assert.ok(titles.some((t) => /Document the npm scripts: build, test, lint/.test(t)));
  assert.ok(titles.includes("Add a LICENSE file"));
  assert.ok(titles.some((t) => /package\.json "description"/.test(t)));
  const skeleton = r.sections.find((s) => /skeleton/.test(s.heading))!.body;
  assert.match(skeleton, /^# app/);
  assert.match(skeleton, /- `npm run build`: describe what it does/);
  assert.match(r.limitations.join(" "), /every description is left for you to write/);
  const none = docReport({ repository: "octo/new", readme: null, packageJson: null, rootFiles: [], fetchedAt: NOW }, NOW);
  assert.equal(none.actions[0]!.title, "Add a README");
  assert.equal(none.actions[0]!.priority, 1);
  const badJson = docReport({ repository: "o/r", readme: "x".repeat(3000) + " install usage test config contribut license", packageJson: "{not json", rootFiles: ["LICENSE", "docs"], fetchedAt: NOW }, NOW);
  assert.deepEqual(badJson.actions.map((a) => a.priority).filter((p) => p < 3), []);
});

it("the daily briefing separates unavailable sources from clear ones, counts only fresh evidence and ranks urgent items", async () => {
  const { buildBriefing, renderBriefing } = await import("./briefing.ts");
  const facts = { now: NOW, feeds: {}, completedRuns: [], pendingApprovals: [], runsAwaitingReview: [], topActions: [], prospectActions: [], incidentsOpen: [] };
  const empty = buildBriefing(facts);
  const byId = Object.fromEntries(empty.sections.map((s) => [s.id, s.state]));
  assert.deepEqual([byId.failedAutomations, byId.infrastructure, byId.deadlines, byId.completed, byId.decisions], ["unavailable", "unavailable", "unavailable", "empty", "empty"], "no connected source is never shown as all clear");
  assert.match(renderBriefing(empty, "rdh"), /Not connected: no data source supplies this, so it is unknown \(not clear\)/);
  const full = buildBriefing({
    ...facts,
    feeds: {
      automations: { asOf: NOW - 3_600_000, rows: [{ workflow: "Invoice sync", status: "failed", hoursAgo: 5 }, { workflow: "Old", status: "failed", hoursAgo: 900 }, { workflow: "Fine", status: "succeeded", hoursAgo: 1 }] },
      deployments: { asOf: NOW - 3_600_000, rows: [{ project: "site", state: "error" }] },
      deadlines: { asOf: NOW - 3_600_000, rows: [{ project: "Launch", due: NOW + 86_400_000 }, { project: "Later", due: NOW + 30 * 86_400_000 }] },
    },
    pendingApprovals: [{ id: "a1", action: "send_message", at: NOW }], runsAwaitingReview: [{ id: "r1", title: "Audit", at: NOW }], topActions: [{ id: "x1", title: "Fix checks", at: NOW }], incidentsOpen: [{ id: "i1", title: "Backup failed", severity: "high", at: NOW }],
  });
  const md = renderBriefing(full, "rdh");
  assert.match(md, /Workflow failed: Invoice sync/);
  assert.equal(md.includes("Workflow failed: Old"), false, "only the last 7 days");
  assert.match(md, /Vercel deployments: site/);
  assert.match(md, /Incident: Backup failed/);
  assert.match(md, /Launch/);
  assert.equal(md.includes("Later"), false);
  assert.match(md, /Approval needed: send message/);
  assert.ok(full.ownerAttention >= 3);
  const stale = buildBriefing({ ...facts, feeds: { automations: { asOf: NOW - 50 * 3_600_000, rows: [{ workflow: "X", status: "failed", hoursAgo: 2 }] } } });
  assert.match(renderBriefing(stale, "rdh"), /\[stale, not counted\]/);
});
