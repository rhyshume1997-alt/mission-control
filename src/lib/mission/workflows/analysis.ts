import type { PageFacts } from "./html.ts";
import { auditPage, actionFor, summariseHost, type Fetched } from "./site-audit.ts";
import { cell, clean, type Action, type Report, type Source } from "./report.ts";

export type PageResult = { fetched: Fetched; facts: PageFacts | null };
const srcOf = (p: PageResult): Source => ({ label: summariseHost(p.fetched.finalUrl), url: p.fetched.finalUrl, fetchedAt: p.fetched.fetchedAt, status: `HTTP ${p.fetched.status}, ${p.fetched.ms} ms` });
const failedSources = (pages: PageResult[]) => pages.filter((p) => p.fetched.status === 0).map((p) => `${summariseHost(p.fetched.url)} could not be fetched.`);

/** Website audit: findings per page, ranked, with one action per finding and a plain score. */
export function siteAuditReport(pages: PageResult[], now: number): Report {
  const actions: Action[] = [];
  const sections = pages.map((p) => {
    const { findings, score } = auditPage(p.fetched, p.facts, now);
    const where = summariseHost(p.fetched.finalUrl);
    for (const f of findings.filter((x) => x.severity !== "low").slice(0, 8)) actions.push(actionFor(f, where));
    const table = findings.length ? ["| Severity | Area | Finding | Evidence |", "| --- | --- | --- | --- |", ...findings.map((f) => `| ${f.severity} | ${f.area} | ${cell(f.finding, 120)} | ${cell(f.evidence, 80)} |`)].join("\n") : "No findings from the checks run.";
    return { heading: `${where} (triage score ${score}/100)`, body: `${table}\n\nChecks run: availability, HTTPS, certificate, response time, security headers, title, description, headings, mobile viewport, language, canonical, indexing, image alt text, content volume, contact route, copyright year.` };
  });
  const worst = pages.map((p) => ({ host: summariseHost(p.fetched.finalUrl), n: auditPage(p.fetched, p.facts, now).findings.filter((f) => f.severity === "high").length }));
  return {
    workflow: "site_audit", title: `Website audit: ${pages.map((p) => summariseHost(p.fetched.finalUrl)).join(", ")}`, generatedAt: now,
    summary: [`${pages.length} page(s) examined.`, ...worst.map((w) => `${w.host}: ${w.n} high-severity finding(s).`)],
    sections, actions: actions.slice(0, 15), sources: pages.map(srcOf),
    limitations: ["Pages are fetched once, without running scripts, so content drawn by JavaScript is not seen.", "Response time is a single measurement from this host.", "Only the pages given were examined; the rest of each site was not crawled.", ...failedSources(pages)],
  };
}

const needFor: Record<string, string> = {
  viewport: "A mobile-friendly rebuild or responsive update.", https: "Secure hosting and an HTTPS migration.", cert: "Certificate management and renewal monitoring.", slow: "Performance work or better hosting.",
  title: "Basic search-visibility setup.", description: "Basic search-visibility setup.", "h1-missing": "Content structure and on-page SEO.", thin: "Content creation or a rebuild so the site says something.", contact: "A clearer enquiry route.", copyright: "Content refresh and maintenance.", status: "Urgent availability repair.", noindex: "An indexing review.",
};
/** Prospect research. Observations only: no business facts are inferred beyond what the site itself shows. */
export function prospectReport(pages: PageResult[], now: number): Report {
  const rows: string[] = [];
  const actions: Action[] = [];
  for (const p of pages) {
    const host = summariseHost(p.fetched.finalUrl);
    const { findings } = auditPage(p.fetched, p.facts, now);
    const weak = findings.filter((f) => f.severity !== "low" && needFor[f.id]).slice(0, 4);
    const needs = [...new Set(weak.map((f) => needFor[f.id]!))];
    rows.push(`| ${cell(host, 40)} | ${weak.length ? weak.map((f) => cell(f.finding, 70)).join("; ") : "No clear weakness found in the checks run"} | ${needs.length ? needs.map((n) => cell(n, 70)).join(" ") : "None indicated by the evidence"} | ${cell(p.fetched.finalUrl, 60)} · ${new Date(p.fetched.fetchedAt).toISOString().slice(0, 10)} |`);
    if (weak.length) actions.push({ priority: weak.some((f) => f.severity === "high") ? 1 : 2, title: `Review ${host} as a prospect: ${needs[0]!.replace(/\.$/, "")}`, detail: `Evidence of weakness: ${weak.map((f) => f.finding).join(" ")}`, evidence: `Fetched ${new Date(p.fetched.fetchedAt).toISOString()} from ${p.fetched.finalUrl}`, effort: "minutes" });
    else actions.push({ priority: 3, title: `${host}: no weakness evidenced; skip unless you have another reason`, detail: "The checks run found nothing material.", evidence: `Fetched ${new Date(p.fetched.fetchedAt).toISOString()}`, effort: "minutes" });
  }
  const ctx = pages.map((p) => `- ${summariseHost(p.fetched.finalUrl)}: “${cell(p.facts?.title ?? "", 80) || "no title"}”. ${cell(p.facts?.metaDescription ?? "", 140) || "No description."}`).join("\n");
  return {
    workflow: "prospect_research", title: `Prospect research: ${pages.map((p) => summariseHost(p.fetched.finalUrl)).join(", ")}`, generatedAt: now,
    summary: [`${pages.length} site(s) reviewed from public pages you named.`, `${actions.filter((a) => a.priority < 3).length} with evidence of weakness worth a conversation.`],
    sections: [{ heading: "Prospects", body: ["| Prospect | Evidence of weakness | Likely need | Source and date |", "| --- | --- | --- | --- |", ...rows].join("\n") }, { heading: "What each site says about itself", body: ctx }],
    actions, sources: pages.map(srcOf),
    limitations: ["Nothing about the business itself (size, revenue, decision makers, contact details) was looked up or inferred.", "Weakness is judged only from the public page fetched, without running scripts.", "Outreach is not drafted or sent. Contacting a prospect is your decision.", ...failedSources(pages)],
  };
}

/** Competitor research: a like-for-like comparison of what each public page shows, and what they have that others lack. */
export function competitorReport(pages: PageResult[], now: number): Report {
  const yes = (b: boolean) => (b ? "yes" : "no");
  const head = ["| Site | Title | Headline | Pricing page link | Contact route | Mobile viewport | First response | Generator |", "| --- | --- | --- | --- | --- | --- | --- | --- |"];
  const rows = pages.map((p) => `| ${cell(summariseHost(p.fetched.finalUrl), 40)} | ${cell(p.facts?.title ?? "", 60) || "none"} | ${cell(p.facts?.h1[0] ?? "", 60) || "none"} | ${yes(Boolean(p.facts?.pricingHint))} | ${yes(Boolean(p.facts?.contactHint))} | ${yes(Boolean(p.facts?.viewport))} | ${p.fetched.ms} ms | ${cell(p.facts?.generator ?? "", 30) || "not declared"} |`);
  const withFacts = pages.filter((p) => p.facts);
  const diffs: string[] = [];
  const names = (pick: (f: PageFacts) => boolean) => withFacts.filter((p) => pick(p.facts!)).map((p) => summariseHost(p.fetched.finalUrl));
  for (const [label, pick] of [["links to a pricing page", (f: PageFacts) => f.pricingHint], ["shows a contact route", (f: PageFacts) => f.contactHint], ["declares a mobile viewport", (f: PageFacts) => f.viewport]] as const) {
    const has = names(pick);
    if (has.length > 0 && has.length < withFacts.length) diffs.push(`Only ${has.join(", ")} ${label}.`);
  }
  const actions: Action[] = diffs.map((d) => ({ priority: 2 as const, title: `Compare against your own site: ${d.replace(/\.$/, "")}`, detail: "A difference between the pages fetched, not a judgement of which is better.", evidence: `Pages fetched ${new Date(now).toISOString().slice(0, 10)}`, effort: "minutes" as const }));
  return {
    workflow: "competitor_research", title: `Competitor comparison: ${pages.map((p) => summariseHost(p.fetched.finalUrl)).join(", ")}`, generatedAt: now,
    summary: [`${pages.length} public page(s) compared.`, ...(diffs.length ? diffs : ["The pages are alike on the points compared."])],
    sections: [{ heading: "Side by side", body: [...head, ...rows].join("\n") }, { heading: "Positioning as stated", body: withFacts.map((p) => `- ${summariseHost(p.fetched.finalUrl)}: ${cell(p.facts!.metaDescription, 200) || "no description"} Sections: ${p.facts!.h2.map((x) => cell(x, 40)).join("; ") || "none found"}.`).join("\n") || "No page could be read." }],
    actions, sources: pages.map(srcOf),
    limitations: ["Prices, features and customer numbers are not read: only what the fetched pages state in markup.", "A comparison point missing from a page may sit on a page that was not fetched.", "Positioning text comes from the sites and is quoted, not verified.", ...failedSources(pages)],
  };
}

export const _clean = clean;
