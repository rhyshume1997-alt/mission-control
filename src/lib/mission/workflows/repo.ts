import { cell, clean, type Action, type Report } from "./report.ts";

export type FeedRows = { asOf: number; source: "live" | "fixture"; rows: Record<string, string | number | boolean | null>[] } | undefined;
export type RepoFeeds = { repositories?: FeedRows; ci?: FeedRows; deployments?: FeedRows };
const staleAfterMs = 36 * 3_600_000;

/**
 * Repository monitoring from the live GitHub and Vercel snapshots. With no live data it says so and asks for the connection;
 * it never reports a clean bill of health from absent evidence. Fixture data is refused: a monitor must not be fed fiction.
 */
export function repoMonitorReport(feeds: RepoFeeds, now: number): Report {
  const actions: Action[] = [];
  const sections: Report["sections"] = [];
  const limitations: string[] = ["Read from the last snapshot of each connected integration, not live at this moment.", "Pull request, check and run data comes from the vendor's API for the repositories you listed; nothing else was looked at."];
  const sources: Report["sources"] = [];
  const usable = (name: string, f: FeedRows) => {
    if (!f) { limitations.push(`${name}: no snapshot. Connect and approve the integration, then refresh.`); return null; }
    if (f.source !== "live") { limitations.push(`${name}: only fixture data exists, which is not used for monitoring.`); return null; }
    sources.push({ label: name, fetchedAt: f.asOf, status: `${f.rows.length} rows, ${Math.round((now - f.asOf) / 60_000)} minutes old` });
    if (now - f.asOf > staleAfterMs) { limitations.push(`${name}: the snapshot is older than 36 hours and was not used.`); return null; }
    return f;
  };
  const repos = usable("GitHub repositories", feeds.repositories);
  const ci = usable("GitHub Actions runs", feeds.ci);
  const deploys = usable("Vercel deployments", feeds.deployments);
  if (repos) {
    for (const r of repos.rows) {
      const name = cell(r.repository, 80);
      if (r.defaultBranchChecks === "failing") actions.push({ priority: 1, title: `Fix the failing checks on ${name}'s default branch`, detail: "The latest checks on the default branch are failing.", evidence: `GitHub check runs, snapshot ${new Date(repos.asOf).toISOString()}`, effort: "hours" });
      if (typeof r.openPullRequests === "number" && r.openPullRequests >= 5) actions.push({ priority: 2, title: `Work through the ${r.openPullRequests} open pull requests on ${name}`, detail: "A long review queue slows delivery and hides regressions.", evidence: `GitHub pulls list, snapshot ${new Date(repos.asOf).toISOString()}`, effort: "hours" });
      if (typeof r.lastPushDaysAgo === "number" && r.lastPushDaysAgo > 60) actions.push({ priority: 3, title: `${name} has had no push for ${r.lastPushDaysAgo} days`, detail: "Confirm it is intentionally idle or archive it.", evidence: "Repository pushed_at", effort: "minutes" });
    }
    sections.push({ heading: "Repositories", body: ["| Repository | Open PRs | Default branch checks | Last push (days) |", "| --- | --- | --- | --- |", ...repos.rows.map((r) => `| ${cell(r.repository, 60)} | ${r.openPullRequests ?? "unknown"} | ${cell(r.defaultBranchChecks, 20)} | ${r.lastPushDaysAgo ?? "unknown"} |`)].join("\n") });
  }
  if (ci) {
    const failing = ci.rows.filter((r) => r.conclusion === "failure");
    for (const r of failing.slice(0, 5)) actions.push({ priority: 1, title: `Investigate the failed ${cell(r.workflow, 40)} run on ${cell(r.repository, 60)}`, detail: `Branch ${cell(r.branch, 30)}, about ${r.minutesAgo ?? "?"} minutes ago.`, evidence: `GitHub Actions runs, snapshot ${new Date(ci.asOf).toISOString()}`, effort: "hours" });
    sections.push({ heading: "Recent CI runs", body: ci.rows.length ? ["| Repository | Workflow | Result | Branch | Minutes ago |", "| --- | --- | --- | --- | --- |", ...ci.rows.slice(0, 25).map((r) => `| ${cell(r.repository, 50)} | ${cell(r.workflow, 40)} | ${cell(r.conclusion ?? r.status, 20)} | ${cell(r.branch, 30)} | ${r.minutesAgo ?? "?"} |`)].join("\n") : "No runs in the snapshot." });
  }
  if (deploys) {
    for (const r of deploys.rows.filter((x) => x.state === "error")) actions.push({ priority: 1, title: `Fix the failed deployment of ${cell(r.project, 60)}`, detail: `Target ${cell(r.target, 20)}, about ${r.minutesAgo ?? "?"} minutes ago.`, evidence: `Vercel deployments, snapshot ${new Date(deploys.asOf).toISOString()}`, effort: "hours" });
    sections.push({ heading: "Deployments", body: ["| Project | State | Target | Minutes ago |", "| --- | --- | --- | --- |", ...deploys.rows.map((r) => `| ${cell(r.project, 50)} | ${cell(r.state, 20)} | ${cell(r.target, 20)} | ${r.minutesAgo ?? "?"} |`)].join("\n") });
  }
  const none = !repos && !ci && !deploys;
  if (none) actions.push({ priority: 2, title: "Connect GitHub (and Vercel) for this workspace so repository monitoring has data", detail: "No usable live snapshot exists.", evidence: "No approved integration snapshot", effort: "minutes" });
  return {
    workflow: "repo_monitor", title: "Repository and deployment health", generatedAt: now,
    summary: none ? ["No live repository data is available, so health is unknown (not good)."] : [`${actions.filter((a) => a.priority === 1).length} item(s) need attention first.`, `${actions.length} action(s) in total.`],
    sections, actions, sources, limitations,
  };
}

export type DocInput = { repository: string; readme: string | null; packageJson: string | null; rootFiles: string[]; fetchedAt: number };
const wanted: [string, RegExp][] = [["Installation or setup", /\b(install|setup|getting started)\b/i], ["Usage", /\b(usage|how to use|example)/i], ["Testing", /\b(test|tests|testing)\b/i], ["Configuration", /\b(config|configuration|environment)/i], ["Contributing", /\b(contribut)/i], ["License", /\blicen[cs]e\b/i]];

/** Documentation review: concrete gaps and a README skeleton built from the repository's own package.json scripts. */
export function docReport(d: DocInput, now: number): Report {
  const actions: Action[] = [];
  const sections: Report["sections"] = [];
  const evidence = `${d.repository} contents, fetched ${new Date(d.fetchedAt).toISOString()}`;
  let pkg: Record<string, unknown> | null = null;
  if (d.packageJson) { try { const p = JSON.parse(d.packageJson); pkg = p && typeof p === "object" ? p : null; } catch { pkg = null; } }
  const scripts = pkg && pkg.scripts && typeof pkg.scripts === "object" ? Object.keys(pkg.scripts as object).slice(0, 30).map((s) => clean(s, 40)) : [];
  if (d.readme === null) actions.push({ priority: 1, title: "Add a README", detail: "The repository has no README at its root.", evidence, effort: "hours" });
  else {
    const missing = wanted.filter(([, re]) => !re.test(d.readme!)).map(([n]) => n);
    if (missing.length) actions.push({ priority: 2, title: `Add README sections: ${missing.join(", ")}`, detail: "The README does not mention these topics.", evidence, effort: "hours" });
    const undocumented = scripts.filter((s) => !d.readme!.includes(s));
    if (undocumented.length) actions.push({ priority: 2, title: `Document the npm scripts: ${undocumented.slice(0, 8).join(", ")}`, detail: "These package.json scripts are not mentioned in the README.", evidence, effort: "minutes" });
    if (d.readme.length < 400) actions.push({ priority: 3, title: "Expand the README", detail: `It is only ${d.readme.length} characters.`, evidence, effort: "hours" });
  }
  if (!d.rootFiles.some((f) => /^licen[cs]e/i.test(f))) actions.push({ priority: 2, title: "Add a LICENSE file", detail: "No LICENSE at the repository root.", evidence, effort: "minutes" });
  if (!d.rootFiles.some((f) => /^(docs|documentation)$/i.test(f)) && (d.readme?.length ?? 0) < 2000) actions.push({ priority: 3, title: "Consider a docs folder", detail: "No docs directory and a short README.", evidence, effort: "days" });
  if (pkg) for (const field of ["description", "license", "repository"]) if (!pkg[field]) actions.push({ priority: 3, title: `Set package.json "${field}"`, detail: "The field is empty.", evidence, effort: "minutes" });
  const skeleton = [`# ${clean(typeof pkg?.name === "string" ? pkg.name : d.repository.split("/")[1] ?? d.repository, 60)}`, "", clean(typeof pkg?.description === "string" ? pkg.description : "One sentence describing what this project does and for whom.", 200), "", "## Installation", "```sh", "npm install", "```", "", "## Usage", ...(scripts.length ? scripts.map((s) => `- \`npm run ${s}\`: describe what it does`) : ["Describe how to run the project."]), "", "## Testing", "Describe how to run the tests and what they cover.", "", "## Configuration", "List environment variables and their purpose. Never include secrets.", "", "## Contributing", "Say how to report issues and propose changes.", "", "## License", "State the license."].join("\n");
  sections.push({ heading: "Files found at the repository root", body: d.rootFiles.length ? d.rootFiles.slice(0, 60).map((f) => `- ${cell(f, 60)}`).join("\n") : "No listing available." });
  sections.push({ heading: "README skeleton (a starting point built from package.json; fill in the descriptions yourself)", body: skeleton });
  return {
    workflow: "doc_review", title: `Documentation review: ${d.repository}`, generatedAt: now,
    summary: [`${actions.length} documentation gap(s) found.`, d.readme === null ? "There is no README." : `The README is ${d.readme.length} characters.`],
    sections, actions, sources: [{ label: `${d.repository} root listing, README and package.json`, fetchedAt: d.fetchedAt, status: "GitHub contents API" }],
    limitations: ["Only the README, package.json and the root listing were read, not the source code.", "Section checks are keyword based: a topic covered under another name may be reported missing.", "The skeleton contains no invented behaviour; every description is left for you to write."],
  };
}
