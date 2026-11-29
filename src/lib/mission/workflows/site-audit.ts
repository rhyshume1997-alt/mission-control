import type { PageFacts } from "./html.ts";
import { cell, clean, type Action } from "./report.ts";

export type Fetched = {
  url: string; finalUrl: string; status: number; ms: number; sslDaysLeft: number | null; headers: Record<string, string>; redirects: string[]; fetchedAt: number;
  redirectNote?: string;
};
export type Severity = "high" | "medium" | "low";
export type Finding = { id: string; severity: Severity; area: "availability" | "security" | "seo" | "mobile" | "content" | "performance"; finding: string; evidence: string; action: string; effort: Action["effort"] };
const weight: Record<Severity, number> = { high: 15, medium: 7, low: 3 };

/**
 * Deterministic checks of one fetched page. Each finding states what was observed, the evidence, and the action it implies.
 * The score is 100 minus 15, 7 and 3 per high, medium and low finding (floor 0), and is a triage aid, not a grade.
 */
export function auditPage(f: Fetched, facts: PageFacts | null, now: number): { findings: Finding[]; score: number } {
  const out: Finding[] = [];
  const add = (x: Finding) => out.push(x);
  const h = f.headers;
  if (f.status >= 400 || f.status === 0) add({ id: "status", severity: "high", area: "availability", finding: `The page answered with status ${f.status}.`, evidence: `HTTP ${f.status} from ${f.finalUrl}`, action: "Check why the page does not return 200 and restore it, or redirect it deliberately.", effort: "hours" });
  if (!f.finalUrl.startsWith("https://")) add({ id: "https", severity: "high", area: "security", finding: "The final address is not HTTPS.", evidence: f.finalUrl, action: "Serve the site over HTTPS and redirect http to https.", effort: "hours" });
  if (f.sslDaysLeft !== null && f.sslDaysLeft < 30) add({ id: "cert", severity: f.sslDaysLeft < 14 ? "high" : "medium", area: "security", finding: `The certificate expires in ${f.sslDaysLeft} days.`, evidence: "Peer certificate valid_to", action: "Renew the certificate and confirm automatic renewal works.", effort: "hours" });
  if (f.ms > 1500) add({ id: "slow", severity: f.ms > 3000 ? "high" : "medium", area: "performance", finding: `The first response took ${f.ms} ms.`, evidence: `Measured once from this host at ${new Date(f.fetchedAt).toISOString()}`, action: "Check hosting, caching and server-side work; repeat the measurement before acting on it.", effort: "days" });
  if (!h["strict-transport-security"]) add({ id: "hsts", severity: "medium", area: "security", finding: "No Strict-Transport-Security header.", evidence: "Response headers", action: "Add an HSTS header once HTTPS works everywhere.", effort: "minutes" });
  if (!h["x-content-type-options"]) add({ id: "xcto", severity: "low", area: "security", finding: "No X-Content-Type-Options header.", evidence: "Response headers", action: "Add X-Content-Type-Options: nosniff.", effort: "minutes" });
  if (!h["content-security-policy"]) add({ id: "csp", severity: "low", area: "security", finding: "No Content-Security-Policy header.", evidence: "Response headers", action: "Introduce a Content-Security-Policy, starting in report-only mode.", effort: "days" });
  if (h["server"] && /\d/.test(h["server"])) add({ id: "server", severity: "low", area: "security", finding: "The Server header discloses a version.", evidence: cell(h["server"], 60), action: "Remove or genericise the version in the Server header.", effort: "minutes" });
  if (f.redirects.length > 2) add({ id: "redirects", severity: "low", area: "performance", finding: `The address passes through ${f.redirects.length} redirects.`, evidence: f.redirects.map((r) => cell(r, 60)).join(" > "), action: "Point links straight at the final address.", effort: "minutes" });
  if (f.redirectNote) add({ id: "redirect-note", severity: "low", area: "availability", finding: "A redirect was not followed.", evidence: cell(f.redirectNote, 160), action: "Add the redirect target's host to the approved list if it should be audited.", effort: "minutes" });
  if (facts) {
    const t = facts.title;
    if (!t) add({ id: "title", severity: "medium", area: "seo", finding: "The page has no title.", evidence: "No <title> element", action: "Write a unique title of 30 to 60 characters that names the business and the page.", effort: "minutes" });
    else if (t.length < 10 || t.length > 70) add({ id: "title-length", severity: "low", area: "seo", finding: `The title is ${t.length} characters.`, evidence: `“${cell(t, 80)}”`, action: "Aim for 30 to 60 characters.", effort: "minutes" });
    if (!facts.metaDescription) add({ id: "description", severity: "medium", area: "seo", finding: "No meta description.", evidence: "No description meta tag", action: "Add a 70 to 160 character description that says what the page offers.", effort: "minutes" });
    else if (facts.metaDescription.length < 50 || facts.metaDescription.length > 170) add({ id: "description-length", severity: "low", area: "seo", finding: `The meta description is ${facts.metaDescription.length} characters.`, evidence: `“${cell(facts.metaDescription, 80)}…”`, action: "Aim for 70 to 160 characters.", effort: "minutes" });
    if (facts.h1.length === 0) add({ id: "h1-missing", severity: "medium", area: "seo", finding: "No top-level heading.", evidence: "No <h1> element", action: "Add one clear h1 describing the page.", effort: "minutes" });
    else if (facts.h1.length > 1) add({ id: "h1-multiple", severity: "low", area: "seo", finding: `${facts.h1.length} top-level headings.`, evidence: facts.h1.map((x) => `“${cell(x, 40)}”`).join(", "), action: "Use a single h1 and h2 for sections.", effort: "minutes" });
    if (!facts.viewport) add({ id: "viewport", severity: "medium", area: "mobile", finding: "No mobile viewport declaration, so the page is probably not mobile friendly.", evidence: "No viewport meta with width=device-width", action: "Add the viewport meta tag and test the layout on a phone.", effort: "days" });
    if (!facts.lang) add({ id: "lang", severity: "low", area: "seo", finding: "The html element has no lang attribute.", evidence: "<html> without lang", action: "Set the page language.", effort: "minutes" });
    if (!facts.canonical) add({ id: "canonical", severity: "low", area: "seo", finding: "No canonical link.", evidence: "No rel=canonical", action: "Add a canonical URL to avoid duplicate-address confusion.", effort: "minutes" });
    if (facts.robots.includes("noindex")) add({ id: "noindex", severity: "high", area: "seo", finding: "The page asks search engines not to index it.", evidence: `robots: ${cell(facts.robots, 40)}`, action: "Confirm this is intended; remove noindex if the page should be found.", effort: "minutes" });
    if (facts.images.total > 0 && facts.images.missingAlt > 0) add({ id: "alt", severity: facts.images.missingAlt / facts.images.total > 0.5 ? "medium" : "low", area: "content", finding: `${facts.images.missingAlt} of ${facts.images.total} images have no alt text.`, evidence: "img elements without alt", action: "Describe meaningful images in alt text.", effort: "hours" });
    if (facts.textChars < 300) add({ id: "thin", severity: "medium", area: "content", finding: `Very little readable text (${facts.textChars} characters).`, evidence: "Visible text length after removing markup", action: "Check whether content is rendered by scripts the audit cannot run, or add real content.", effort: "days" });
    if (!facts.contactHint) add({ id: "contact", severity: "medium", area: "content", finding: "No obvious way to make contact.", evidence: "No mailto, tel or contact link or phrase", action: "Add a visible contact route.", effort: "hours" });
    if (facts.copyrightYear !== null && facts.copyrightYear < new Date(now).getUTCFullYear() - 1) add({ id: "copyright", severity: "low", area: "content", finding: `The footer copyright year is ${facts.copyrightYear}.`, evidence: "Copyright text", action: "Update the year, or the content if it is also stale.", effort: "minutes" });
    if (facts.truncated) add({ id: "truncated", severity: "low", area: "content", finding: "Only the first 512 KB of the page was examined.", evidence: "Input cap", action: "Treat checks for later parts of a very large page as unverified.", effort: "minutes" });
  }
  const order: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  out.sort((a, b) => order[a.severity] - order[b.severity]);
  return { findings: out, score: Math.max(0, 100 - out.reduce((n, x) => n + weight[x.severity], 0)) };
}

export const actionFor = (f: Finding, where: string): Action => ({ priority: f.severity === "high" ? 1 : f.severity === "medium" ? 2 : 3, title: `${f.action.replace(/\.$/, "")} (${where})`, detail: f.finding, evidence: f.evidence, effort: f.effort });
export const summariseHost = (url: string) => { try { return new URL(url).hostname; } catch { return clean(url, 60); } };
