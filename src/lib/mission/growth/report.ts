import type { SiteUptime } from "./uptime.ts";

/**
 * The monthly report draft: one standalone HTML page built from stored audits, enquiry counts and the current uptime
 * reading. Pure: no database, network or clock. Every value is escaped. Enquiry names, emails and messages never reach
 * it; only counts do. It is a draft for the owner to read and edit. Nothing here sends it anywhere.
 */
export type ReportScores = { performance: number | null; accessibility: number | null; seo: number | null; bestPractices: number | null };
export type ReportInput = {
  business: string;
  month: string;
  generatedAt: number;
  enquiries: { received: number; synthetic: number; byStatus: Record<string, number>; byFit: Record<string, number>; followUpsDue: number };
  sites: { label: string; url: string; failedAudits: number; audits: { finishedAt: number | null; scores: ReportScores; failing: number }[]; uptime: SiteUptime | null }[];
};

const esc = (v: unknown) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const names: Record<keyof ReportScores, string> = { performance: "Performance", accessibility: "Accessibility", seo: "SEO", bestPractices: "Best practice" };
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const num = (n: number | null) => (n === null ? "not measured" : String(n));
const change = (a: number | null, b: number | null) => (a === null || b === null ? "" : b === a ? " (no change)" : b > a ? ` (up ${b - a})` : ` (down ${a - b})`);

export function monthlyReportHtml(input: ReportInput): string {
  const e = input.enquiries;
  const generated = new Date(input.generatedAt).toISOString().slice(0, 10);
  const sites = input.sites.map((s) => {
    const first = s.audits[0]; const last = s.audits[s.audits.length - 1];
    const rows = last
      ? (Object.keys(names) as (keyof ReportScores)[]).map((k) => `<tr><th scope="row">${names[k]}</th><td>${num(last.scores[k])}${first && first !== last ? esc(change(first.scores[k], last.scores[k])) : ""}</td></tr>`).join("")
      : "";
    const audit = last
      ? `<p>${s.audits.length} audit${s.audits.length === 1 ? "" : "s"} finished this month. The latest has ${last.failing} item${last.failing === 1 ? "" : "s"} that need attention.${first !== last ? " Changes compare the first and latest audit of the month." : ""}</p><table><tbody>${rows}</tbody></table>`
      : "<p>No audit finished this month, so there are no scores to report.</p>";
    const failed = s.failedAudits ? `<p>${s.failedAudits} audit${s.failedAudits === 1 ? "" : "s"} did not complete.</p>` : "";
    const up = s.uptime;
    const uptime = !up || up.link === "not_linked"
      ? "<p>Uptime: no monitor is linked to this site, so nothing is reported.</p>"
      : up.link === "current"
        ? `<p>Uptime at the time of writing: ${esc(up.state)}${up.uptime24 === null ? "" : `, ${esc(Math.round(up.uptime24 * 10000) / 100)}% over the last 24 hours`}. This is a reading from Uptime Kuma, not a monthly figure.</p>`
        : `<p>Uptime: ${esc(up.reason)}</p>`;
    return `<section><h3>${esc(s.label)}</h3><p class="url">${esc(s.url)}</p>${audit}${failed}${uptime}</section>`;
  }).join("");
  const statuses = Object.entries(e.byStatus).filter(([, n]) => n > 0).map(([k, n]) => `<li>${esc(k)}: ${n}</li>`).join("");
  return `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Monthly report: ${esc(input.business)}, ${esc(monthName(input.month))} (draft)</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1b1b1b}h1{font-size:1.6rem}h2{margin-top:2rem;border-bottom:1px solid #ccc}th,td{text-align:left;padding:.2rem .8rem .2rem 0}.url{color:#555;word-break:break-all}.draft{background:#fff4d6;border:1px solid #d9b44a;padding:.6rem .8rem}@media print{.draft{border-color:#999}}</style></head>
<body>
<h1>Monthly report: ${esc(input.business)}</h1>
<p>${esc(monthName(input.month))}. Prepared ${esc(generated)}.</p>
<p class="draft">Draft for the owner to read and edit. It has not been sent to anyone. Figures come from stored audits, enquiry counts and the latest Uptime Kuma reading held by Mission Control.${e.synthetic ? ` ${e.synthetic} of the ${e.received} enquiries counted are synthetic test data.` : ""}</p>
<h2>Enquiries</h2>
<p>${e.received} enquir${e.received === 1 ? "y" : "ies"} received this month: ${esc(e.byFit.strong ?? 0)} strong fit, ${esc(e.byFit.possible ?? 0)} possible, ${esc(e.byFit.weak ?? 0)} weak. ${e.followUpsDue} follow-up${e.followUpsDue === 1 ? " is" : "s are"} due now.</p>
${statuses ? `<ul>${statuses}</ul>` : ""}
<h2>Websites</h2>
${sites || "<p>No websites are registered for this business.</p>"}
</body></html>
`;
}
