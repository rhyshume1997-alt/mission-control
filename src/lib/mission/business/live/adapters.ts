import { z } from "zod";
import type { InterfaceKind } from "../adapters.ts";
import type { LiveAdapter, Normalized, Results, Row } from "./types.ts";

const repo = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/);
const slug = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const host = (u: string) => new URL(u).hostname;
const minutes = (now: number, iso: unknown) => { const t = typeof iso === "string" ? Date.parse(iso) : typeof iso === "number" ? iso : NaN; return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 60_000)) : null; };
const text = (v: unknown, max = 80) => (typeof v === "string" ? [...v].filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127).join("").slice(0, max) : "");
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {});
const empty = (): Normalized => ({ rows: {}, notes: [] });
const failed = (r: Results, id: string, label: string, n: Normalized): boolean => {
  const x = r[id];
  if (!x) { n.notes.push(`${label}: not requested.`); return true; }
  if (!x.ok) { n.notes.push(`${label}: request failed (${x.code}${x.status ? " " + x.status : ""}).`); return true; }
  return false;
};
const json = (r: Results, id: string): unknown => { const x = r[id]; return x && x.ok ? x.json : null; };
const GH = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" } as const;

export const github: LiveAdapter = {
  id: "github", label: "GitHub", hosts: ["api.github.com"], secret: "token", limits: { requests: 20 },
  scopeFor: (id) => (id.startsWith("repo") || id.startsWith("contents") ? "repository_metadata_read" : id.startsWith("pulls") ? "pull_requests_read" : "checks_read"),
  permissions: ["Fine-grained token, read-only: Metadata, Pull requests, Checks, Actions", "Limited to the repositories you list"],
  config: z.strictObject({ repositories: z.array(repo).min(1).max(5) }),
  plan: (c) => (c.repositories as string[]).flatMap((r, i) => [
    { id: `repo${i}`, method: "GET" as const, url: `https://api.github.com/repos/${r}`, headers: GH, rule: "vendor" as const },
    { id: `pulls${i}`, method: "GET" as const, url: `https://api.github.com/repos/${r}/pulls?state=open&per_page=100`, headers: GH, rule: "vendor" as const },
    { id: `checks${i}`, method: "GET" as const, url: `https://api.github.com/repos/${r}/commits/HEAD/check-runs?per_page=100`, headers: GH, rule: "vendor" as const },
    { id: `runs${i}`, method: "GET" as const, url: `https://api.github.com/repos/${r}/actions/runs?per_page=5`, headers: GH, rule: "vendor" as const },
  ]),
  normalize(c, r, now) {
    const n = empty();
    const repos: Row[] = [];
    const ci: Row[] = [];
    (c.repositories as string[]).forEach((name, i) => {
      if (failed(r, `repo${i}`, name, n)) return;
      const meta = obj(json(r, `repo${i}`));
      const pulls = r[`pulls${i}`]?.ok ? arr(json(r, `pulls${i}`)) : null;
      const checks = r[`checks${i}`]?.ok ? arr(obj(json(r, `checks${i}`)).check_runs) : null;
      let state: string = "none";
      if (checks && checks.length) {
        const concl = checks.map((x) => text(obj(x).conclusion, 20));
        const pending = checks.some((x) => obj(x).status !== "completed");
        state = concl.some((x) => ["failure", "timed_out", "cancelled", "action_required"].includes(x)) ? "failing" : pending ? "pending" : "passing";
      } else if (!checks) n.notes.push(`${name}: check runs unavailable (needs the Checks read permission).`);
      repos.push({ repository: name, openPullRequests: pulls ? pulls.length : null, defaultBranchChecks: state, lastPushDaysAgo: typeof meta.pushed_at === "string" ? Math.floor((now - Date.parse(meta.pushed_at)) / 86_400_000) : null, defaultBranch: text(meta.default_branch, 40) || null });
      if (pulls && pulls.length >= 100) n.notes.push(`${name}: showing the first 100 open pull requests.`);
      if (r[`runs${i}`]?.ok) for (const run of arr(obj(json(r, `runs${i}`)).workflow_runs).slice(0, 5)) {
        const x = obj(run);
        ci.push({ repository: name, workflow: text(x.name, 60), status: text(x.status, 20), conclusion: x.conclusion === null ? null : text(x.conclusion, 20), branch: text(x.head_branch, 60), minutesAgo: minutes(now, x.created_at) });
      } else n.notes.push(`${name}: workflow runs unavailable (needs the Actions read permission).`);
    });
    n.rows.repositories = repos;
    n.rows.ci = ci;
    return n;
  },
};

export const vercel: LiveAdapter = {
  id: "vercel", label: "Vercel", hosts: ["api.vercel.com"], secret: "token", limits: { requests: 2 },
  scopeFor: () => "deployments_read",
  permissions: ["Access token scoped to one team", "Read access to deployments only"],
  config: z.strictObject({ teamId: z.string().regex(/^team_[A-Za-z0-9]{8,40}$/).optional(), projects: z.array(slug).max(20).optional() }),
  plan: (c) => [{ id: "deployments", method: "GET", url: `https://api.vercel.com/v6/deployments?limit=40${c.teamId ? `&teamId=${c.teamId}` : ""}`, rule: "vendor" }],
  normalize(c, r, now) {
    const n = empty();
    if (failed(r, "deployments", "Deployments", n)) return n;
    const latest = new Map<string, Row>();
    for (const d of arr(obj(json(r, "deployments")).deployments)) {
      const x = obj(d);
      const name = text(x.name, 60);
      if (!name || (c.projects && !(c.projects as string[]).includes(name))) continue;
      const created = typeof x.created === "number" ? x.created : typeof x.createdAt === "number" ? x.createdAt : null;
      if (latest.has(name) && (latest.get(name)!.createdMs as number) >= (created ?? 0)) continue;
      const state = text(x.readyState ?? x.state, 20).toLowerCase();
      latest.set(name, { project: name, state: state === "ready" ? "ready" : state === "error" ? "error" : state || "unknown", target: text(x.target, 20) || "preview", ciStatus: null, minutesAgo: created === null ? null : Math.max(0, Math.round((now - created) / 60_000)), createdMs: created ?? 0 });
    }
    n.rows.deployments = [...latest.values()].map(({ createdMs: _c, ...row }) => row);
    return n;
  },
};

export const uptime: LiveAdapter = {
  id: "uptime", label: "Website availability", hosts: [], secret: "none", limits: { requests: 5 },
  scopeFor: () => "availability_read",
  permissions: ["No credential. One read request per site you name, to sites you own"],
  config: z.strictObject({ sites: z.array(z.string().regex(/^https:\/\/[A-Za-z0-9.-]{1,200}(\/[A-Za-z0-9._~/-]{0,100})?$/)).min(1).max(5) }),
  plan: (c) => (c.sites as string[]).map((url, i) => ({ id: `site${i}`, method: "GET" as const, url, rule: "public_site" as const, probe: true })),
  normalize(c, r) {
    const n = empty();
    n.rows.uptime = (c.sites as string[]).map((site, i) => {
      const x = r[`site${i}`];
      if (x?.ok) return { site, available: x.status >= 200 && x.status < 400, statusCode: x.status, responseMs: x.ms, sslDaysLeft: x.sslDaysLeft ?? null, error: null };
      return { site, available: false, statusCode: x?.status ?? null, responseMs: x?.ms ?? null, sslDaysLeft: null, error: x && !x.ok ? x.code : "not_requested" };
    });
    return n;
  },
};

export const n8n: LiveAdapter = {
  id: "n8n", label: "n8n", hosts: [], secret: "token", limits: { requests: 2 },
  scopeFor: (id) => (id === "workflows" ? "workflows_read" : "executions_read"),
  permissions: ["An API key created in your own n8n instance", "Read access to executions and workflows"],
  config: z.strictObject({ baseUrl: z.string().regex(/^https?:\/\/[A-Za-z0-9.-]{1,200}(:[0-9]{2,5})?(\/[A-Za-z0-9._~/-]{0,100})?$/) }),
  plan: (c) => { const b = String(c.baseUrl).replace(/\/+$/, ""); return [{ id: "executions", method: "GET", url: `${b}/api/v1/executions?limit=100`, rule: "owner_service" }, { id: "workflows", method: "GET", url: `${b}/api/v1/workflows?limit=250`, rule: "owner_service" }]; },
  normalize(_c, r, now) {
    const n = empty();
    if (failed(r, "executions", "Executions", n)) return n;
    const names = new Map<string, string>();
    if (r.workflows?.ok) for (const w of arr(obj(json(r, "workflows")).data)) { const x = obj(w); names.set(String(x.id), text(x.name, 60)); } else n.notes.push("Workflow names unavailable; showing workflow ids.");
    n.rows.automations = arr(obj(json(r, "executions")).data).slice(0, 100).map((e) => {
      const x = obj(e);
      const status = text(x.status, 20) || (x.finished === true ? "success" : "unknown");
      return { workflow: names.get(String(x.workflowId)) ?? `workflow ${text(String(x.workflowId), 20)}`, status: status === "success" ? "succeeded" : status === "error" || status === "crashed" ? "failed" : status, hoursAgo: (() => { const m = minutes(now, x.stoppedAt ?? x.startedAt); return m === null ? null : Math.round(m / 60); })(), error: null };
    });
    return n;
  },
};

export const supabase: LiveAdapter = {
  id: "supabase", label: "Supabase", hosts: ["api.supabase.com"], secret: "token", limits: { requests: 1 },
  scopeFor: () => "projects_read",
  permissions: ["A personal access token. Supabase tokens act as your account, so use one made only for this and revoke it if unused"],
  config: z.strictObject({ projects: z.array(z.string().regex(/^[a-z0-9]{20}$/)).max(20).optional() }),
  plan: () => [{ id: "projects", method: "GET", url: "https://api.supabase.com/v1/projects", rule: "vendor" }],
  normalize(c, r) {
    const n = empty();
    if (failed(r, "projects", "Projects", n)) return n;
    n.rows.services = arr(json(r, "projects")).filter((p) => !c.projects || (c.projects as string[]).includes(String(obj(p).id))).slice(0, 50).map((p) => {
      const x = obj(p);
      const status = text(x.status, 30);
      return { project: text(x.name, 60), status, healthy: status === "ACTIVE_HEALTHY", region: text(x.region, 30) || null };
    });
    return n;
  },
};

const ms = (iso: unknown) => (typeof iso === "string" && Number.isFinite(Date.parse(iso)) ? Date.parse(iso) : null);
export const google: LiveAdapter = {
  id: "google_workspace", label: "Google Workspace", hosts: ["www.googleapis.com", "oauth2.googleapis.com"], secret: "oauth_google", limits: { requests: 3 },
  scopeFor: () => "calendar_read",
  permissions: ["OAuth client you create, with only the calendar.readonly scope", "A refresh token for the account"],
  config: z.strictObject({ calendarIds: z.array(z.string().regex(/^[A-Za-z0-9._@%-]{1,120}$/)).min(1).max(3), includeTitles: z.boolean().default(false) }),
  plan: (c, now) => (c.calendarIds as string[]).map((id, i) => ({ id: `cal${i}`, method: "GET" as const, url: `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/events?singleEvents=true&orderBy=startTime&maxResults=50&timeMin=${encodeURIComponent(new Date(now).toISOString())}&timeMax=${encodeURIComponent(new Date(now + 30 * 86_400_000).toISOString())}`, rule: "vendor" as const })),
  normalize(c, r) {
    const n = empty();
    const rows: Row[] = [];
    (c.calendarIds as string[]).forEach((id, i) => {
      if (failed(r, `cal${i}`, `Calendar ${i + 1}`, n)) return;
      for (const e of arr(obj(json(r, `cal${i}`)).items)) { const x = obj(e); const due = ms(x.start?.dateTime ?? x.start?.date); if (due !== null) rows.push({ project: c.includeTitles ? text(x.summary, 80) : "Calendar event", due, owner: "calendar" }); }
    });
    n.rows.deadlines = rows.sort((a, b) => (a.due as number) - (b.due as number)).slice(0, 50);
    return n;
  },
};

export const microsoft: LiveAdapter = {
  id: "microsoft_365", label: "Microsoft 365", hosts: ["graph.microsoft.com", "login.microsoftonline.com"], secret: "oauth_microsoft", limits: { requests: 2 },
  scopeFor: () => "calendar_read",
  permissions: ["An app registration with only the delegated Calendars.Read permission", "A refresh token for the account"],
  config: z.strictObject({ includeTitles: z.boolean().default(false) }),
  plan: (_c, now) => [{ id: "calendar", method: "GET", url: `https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=${encodeURIComponent(new Date(now).toISOString())}&endDateTime=${encodeURIComponent(new Date(now + 30 * 86_400_000).toISOString())}&$top=50&$select=subject,start`, headers: { prefer: 'outlook.timezone="UTC"' }, rule: "vendor" }],
  normalize(c, r) {
    const n = empty();
    if (failed(r, "calendar", "Calendar", n)) return n;
    n.rows.deadlines = arr(obj(json(r, "calendar")).value).map((e) => { const x = obj(e); const t = typeof x.start?.dateTime === "string" ? Date.parse(x.start.dateTime + (x.start.dateTime.endsWith("Z") ? "" : "Z")) : NaN; return Number.isFinite(t) ? ({ project: c.includeTitles ? text(x.subject, 80) : "Calendar event", due: t, owner: "calendar" } as Row) : null; }).filter((x): x is Row => x !== null).sort((a, b) => (a.due as number) - (b.due as number)).slice(0, 50);
    return n;
  },
};

export const publicWeb: LiveAdapter = {
  id: "public_web", label: "Public web pages", hosts: [], secret: "none", limits: { requests: 15 },
  scopeFor: () => "public_pages_read",
  permissions: ["No credential. Read-only GET of public pages on the hostnames you list, for audits and research"],
  config: z.strictObject({ hosts: z.array(z.string().regex(/^(?=.{4,200}$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/)).min(1).max(20) }),
  plan: () => [],
  normalize: () => ({ rows: {}, notes: [] }),
};

/** In the owner's priority order. */
export const liveAdapters: readonly LiveAdapter[] = [github, vercel, uptime, n8n, supabase, google, microsoft, publicWeb];
export const liveById = new Map(liveAdapters.map((a) => [a.id, a]));
export const hostOf = host;
export type { InterfaceKind };
