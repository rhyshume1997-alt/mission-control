import { z } from "zod";
import { competitorReport, prospectReport, siteAuditReport, type PageResult } from "../workflows/analysis.ts";
import { extractFacts } from "../workflows/html.ts";
import { docReport, repoMonitorReport, type FeedRows } from "../workflows/repo.ts";
import { renderMarkdown, type Report } from "../workflows/report.ts";
import type { BusinessLive } from "./business-live.ts";
import { BusinessError } from "./business-store.ts";

export type WorkflowId = "site_audit" | "prospect_research" | "competitor_research" | "repo_monitor" | "doc_review";
/** Which template runs which workflow. Other templates keep the free-form path. */
export const workflowByTemplate: Record<string, WorkflowId> = {
  "website-audit-specialist": "site_audit", "website-prospect-researcher": "prospect_research", "competitor-research-analyst": "competitor_research",
  "repository-health-monitor": "repo_monitor", "ci-failure-investigator": "repo_monitor", "documentation-maintainer": "doc_review",
};
const workspace = z.string().regex(/^[a-z][a-z0-9-]{1,31}$/);
const urls = (min: number, max: number) => z.array(z.string().regex(/^https:\/\/[A-Za-z0-9.-]{1,200}(\/[A-Za-z0-9._~/%-]{0,150})?$/)).min(min).max(max);
export const paramSchemas: Record<WorkflowId, z.ZodType<Record<string, unknown>>> = {
  site_audit: z.strictObject({ workspace, urls: urls(1, 3) }),
  prospect_research: z.strictObject({ workspace, urls: urls(1, 5) }),
  competitor_research: z.strictObject({ workspace, urls: urls(2, 5) }),
  repo_monitor: z.strictObject({ workspace }),
  doc_review: z.strictObject({ workspace, repository: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/) }),
};
export const workflowHelp: Record<WorkflowId, string> = {
  site_audit: "Public pages to audit (1 to 3 https addresses on hostnames approved under Public web pages).",
  prospect_research: "Prospect websites (1 to 5 https addresses on approved hostnames).",
  competitor_research: "Competitor websites (2 to 5 https addresses on approved hostnames).",
  repo_monitor: "Reads the last GitHub and Vercel snapshots for the workspace. No parameters beyond the workspace.",
  doc_review: "A repository the workspace's GitHub connection lists, as owner/name.",
};

export type WorkflowDeps = { live: BusinessLive; feeds: (ws: string) => Record<string, FeedRows>; now: () => number };
export class WorkflowError extends Error {}

const decode64 = (v: unknown, max: number): string | null => {
  if (!v || typeof v !== "object") return null;
  const c = (v as { content?: unknown; encoding?: unknown });
  if (typeof c.content !== "string" || c.encoding !== "base64") return null;
  try { return Buffer.from(c.content.replace(/\s/g, ""), "base64").toString("utf8").slice(0, max); } catch { return null; }
};

/** What a workflow needs before it can run, checked at dispatch so a blocked task says exactly why. */
export function preflight(workflow: WorkflowId, params: Record<string, unknown>, live: BusinessLive): string | null {
  const ws = String(params.workspace);
  if (workflow === "repo_monitor") return null;
  if (workflow === "doc_review") {
    const config = live.approvedConfig(ws, "github");
    if (!config) return "GitHub is not connected and approved for this workspace";
    if (!(config.repositories as string[]).includes(String(params.repository))) return "that repository is not in the workspace's approved GitHub list";
    return null;
  }
  const config = live.approvedConfig(ws, "public_web");
  if (!config) return "public web access is not connected and approved for this workspace";
  const hosts = new Set((config.hosts as string[]).map((h) => h.toLowerCase()));
  for (const u of params.urls as string[]) if (!hosts.has(new URL(u).hostname.toLowerCase())) return `${new URL(u).hostname} is not on the approved public web list`;
  return null;
}

/** Gather evidence through the approved, scoped, audited client and produce a deterministic, cited report. */
export async function runWorkflow(workflow: WorkflowId, params: Record<string, unknown>, deps: WorkflowDeps, actor: string, signal?: AbortSignal): Promise<{ report: Report; markdown: string }> {
  if (signal?.aborted) throw new WorkflowError("cancelled");
  const now = deps.now();
  const ws = String(params.workspace);
  let report: Report;
  try {
    if (workflow === "repo_monitor") {
      const f = deps.feeds(ws);
      report = repoMonitorReport({ repositories: f.repositories, ci: f.ci, deployments: f.deployments }, now);
    } else if (workflow === "doc_review") {
      const repo = String(params.repository);
      const results = await deps.live.readApproved(actor, ws, "github", [
        { id: "contents-readme", method: "GET", url: `https://api.github.com/repos/${repo}/readme`, headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" }, rule: "vendor" },
        { id: "contents-pkg", method: "GET", url: `https://api.github.com/repos/${repo}/contents/package.json`, headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" }, rule: "vendor" },
        { id: "contents-root", method: "GET", url: `https://api.github.com/repos/${repo}/contents/`, headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" }, rule: "vendor" },
      ], signal);
      const missing = (id: string) => { const r = results[id]; return !!r && !r.ok && r.status === 404; };
      const root = results["contents-root"];
      if (!root || !root.ok) throw new WorkflowError(`the repository listing could not be read (${root && !root.ok ? root.code : "no result"})`);
      const readme = missing("contents-readme") ? null : results["contents-readme"]?.ok ? decode64((results["contents-readme"] as { json: unknown }).json, 100_000) : null;
      const pkg = results["contents-pkg"]?.ok ? decode64((results["contents-pkg"] as { json: unknown }).json, 100_000) : null;
      const names = Array.isArray(root.json) ? (root.json as { name?: unknown }[]).map((x) => (typeof x.name === "string" ? x.name : "")).filter(Boolean) : [];
      report = docReport({ repository: repo, readme, packageJson: pkg, rootFiles: names, fetchedAt: now }, now);
    } else {
      const fetched = await deps.live.fetchPages(actor, ws, params.urls as string[], signal);
      const pages: PageResult[] = fetched.map((p) => ({
        fetched: { url: p.url, finalUrl: p.finalUrl, status: p.status, ms: p.ms, sslDaysLeft: p.sslDaysLeft, headers: p.headers, redirects: p.redirects, fetchedAt: p.fetchedAt, redirectNote: p.redirectNote },
        facts: p.status === 200 && p.body ? extractFacts(p.body, p.finalUrl) : null,
      }));
      report = (workflow === "site_audit" ? siteAuditReport : workflow === "prospect_research" ? prospectReport : competitorReport)(pages, now);
    }
  } catch (e) {
    if (e instanceof BusinessError) throw new WorkflowError(e.message.replaceAll("_", " "));
    throw e;
  }
  if (signal?.aborted) throw new WorkflowError("cancelled");
  return { report, markdown: renderMarkdown(report) };
}
