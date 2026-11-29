/**
 * Declared integration adapters. This module contains no network code: an adapter is metadata plus a plan.
 * A plan states the documented read request that would be made and that it was not sent.
 */
export const interfaceKinds = ["repositories", "deployments", "uptime", "automations", "tasks", "deadlines", "revenue", "clients", "pipeline", "ci", "services"] as const;
export type InterfaceKind = (typeof interfaceKinds)[number];

export const forbiddenActions = ["send_email", "modify_repository", "deploy", "execute_workflow", "write_calendar", "write_data", "create_account"] as const;
export type ForbiddenAction = (typeof forbiddenActions)[number];

export type Adapter = {
  id: string;
  label: string;
  /** The vendor's documented API family. Never a scraped or unofficial route. */
  api: string;
  /** The vendor's official authentication method. No credential is ever requested or stored here. */
  auth: string;
  /** Read scopes the owner may grant. Write scopes do not exist in this catalogue. */
  scopes: readonly string[];
  /** The documented read request shown in a plan. */
  read: { method: "GET" | "POST"; url: string; note: string };
  feeds: readonly InterfaceKind[];
};

export const adapters: readonly Adapter[] = [
  { id: "github", label: "GitHub", api: "GitHub REST API", auth: "GitHub App or fine-grained token with read-only permissions", scopes: ["repository_metadata_read", "pull_requests_read", "checks_read"], read: { method: "GET", url: "https://api.github.com/repos/{owner}/{repo}/pulls", note: "List pull requests" }, feeds: ["repositories", "deployments", "ci"] },
  { id: "vercel", label: "Vercel", api: "Vercel REST API", auth: "Access token scoped to a team with read access", scopes: ["deployments_read", "projects_read"], read: { method: "GET", url: "https://api.vercel.com/v6/deployments", note: "List deployments" }, feeds: ["deployments"] },
  { id: "n8n", label: "n8n", api: "n8n public API", auth: "API key created in the owner's own instance", scopes: ["executions_read", "workflows_read"], read: { method: "GET", url: "{instance}/api/v1/executions", note: "List executions" }, feeds: ["automations"] },
  { id: "supabase", label: "Supabase", api: "Supabase Management API", auth: "Personal access token with read access", scopes: ["projects_read", "health_read"], read: { method: "GET", url: "https://api.supabase.com/v1/projects", note: "List projects" }, feeds: ["deployments", "services"] },
  { id: "uptime", label: "Website uptime", api: "HTTP availability check of the owner's own site", auth: "None. A single read request to a site the owner names", scopes: ["availability_read"], read: { method: "GET", url: "{site}", note: "Availability and response time" }, feeds: ["uptime"] },
  { id: "google_workspace", label: "Google Workspace", api: "Google Workspace APIs", auth: "OAuth 2.0 with read-only scopes", scopes: ["calendar_read", "mail_metadata_read", "drive_metadata_read"], read: { method: "GET", url: "https://www.googleapis.com/calendar/v3/calendars/primary/events", note: "List calendar events" }, feeds: ["deadlines", "tasks"] },
  { id: "microsoft_365", label: "Microsoft 365", api: "Microsoft Graph", auth: "OAuth 2.0 (Microsoft identity platform) with read-only scopes", scopes: ["calendar_read", "mail_metadata_read", "tasks_read"], read: { method: "GET", url: "https://graph.microsoft.com/v1.0/me/events", note: "List calendar events" }, feeds: ["deadlines", "tasks"] },
  { id: "email", label: "Email", api: "The provider's official mail API (metadata only)", auth: "OAuth 2.0 with read-only metadata scope", scopes: ["mail_metadata_read"], read: { method: "GET", url: "{provider mail API}/messages?fields=metadata", note: "Count and age of waiting messages. Message bodies are never read" }, feeds: ["tasks"] },
  { id: "calendars", label: "Calendars", api: "The provider's official calendar API", auth: "OAuth 2.0 with read-only calendar scope", scopes: ["calendar_read"], read: { method: "GET", url: "{provider calendar API}/events", note: "List events" }, feeds: ["deadlines"] },
  { id: "analytics", label: "Analytics", api: "Google Analytics Data API", auth: "OAuth 2.0 or service account with Viewer role", scopes: ["reports_read"], read: { method: "POST", url: "https://analyticsdata.googleapis.com/v1beta/properties/{id}:runReport", note: "Run a read-only report" }, feeds: ["revenue", "uptime"] },
  { id: "public_web", label: "Public web pages", api: "HTTP GET of public pages on hostnames the owner lists", auth: "None. Read-only requests to sites the owner names", scopes: ["public_pages_read"], read: { method: "GET", url: "{listed page}", note: "Fetch a public page for an audit or research" }, feeds: [] },
  { id: "project_management", label: "Project management", api: "The owner's project tool's documented API", auth: "The tool's official OAuth or read-only token", scopes: ["issues_read", "projects_read"], read: { method: "GET", url: "{tool API}/issues", note: "List issues and milestones" }, feeds: ["tasks", "deadlines", "clients", "pipeline"] },
] as const;
export const adapterById = new Map(adapters.map((a) => [a.id, a]));

export type Plan = { adapter: string; sent: false; startsWork: false; request: Adapter["read"]; requires: string[]; statement: string };
/** What a read would involve. Nothing is contacted, and credentials are never requested. */
export function planRead(adapterId: string): Plan | null {
  const a = adapterById.get(adapterId);
  if (!a) return null;
  return { adapter: a.id, sent: false, startsWork: false, request: a.read, requires: [`Credential: ${a.auth}`, "Owner commissioning of this integration"], statement: `${a.label} was not contacted. This release has no network client for business integrations.` };
}
/** Every outward or mutating action is refused. The list is closed. */
export const isForbidden = (action: string): boolean => (forbiddenActions as readonly string[]).includes(action);
export const feedsFor = (kind: InterfaceKind) => adapters.filter((a) => a.feeds.includes(kind)).map((a) => a.id);
