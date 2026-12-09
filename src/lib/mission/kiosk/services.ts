import type { Monitor, MonitorState, SysMonitoringView } from "../sys/monitoring.ts";
import type { ConnectionPhase } from "./backoff.ts";

/** The home lab's services as the kiosk shows them. States come only from real readings; nothing is invented. */
export type ServiceTone = "ok" | "warn" | "bad" | "muted";
export type ServiceTile = {
  id: "mission-control" | "uptime-kuma" | "jellyfin" | "n8n" | "adguard" | "umami" | "searxng" | "stirling-pdf";
  name: string;
  /** Where the tile opens in the browser; null when there is nothing to open. */
  href: string | null;
  /** What a link shows as text, e.g. a port. */
  address: string;
  state: string;
  tone: ServiceTone;
  detail: string;
};

export const HOMELAB_HOST = "homelab.tail2152e0.ts.net";
export const SERVICE_URLS = {
  kuma: `https://${HOMELAB_HOST}:3443`,
  jellyfin: `https://${HOMELAB_HOST}:8920`,
  n8n: `https://${HOMELAB_HOST}:5443`,
} as const;

const stateLabel: Record<MonitorState, string> = { online: "Online", offline: "Offline", pending: "Pending", maintenance: "Maintenance", stale: "Stale", unknown: "Unknown", unmonitored: "Paused / not monitored" };
const stateTone: Record<MonitorState, ServiceTone> = { online: "ok", offline: "bad", pending: "warn", maintenance: "muted", stale: "warn", unknown: "warn", unmonitored: "muted" };

const findMonitor = (view: SysMonitoringView | null | undefined, pattern: RegExp): Monitor | undefined =>
  view?.status === "current" ? view.monitors.find((m) => pattern.test(m.name)) : undefined;

const fromMonitor = (m: Monitor): Pick<ServiceTile, "state" | "tone" | "detail"> => ({
  state: stateLabel[m.state],
  tone: stateTone[m.state],
  detail: m.state === "online" || m.state === "unmonitored" ? "From the Uptime Kuma status page." : `From the Uptime Kuma status page. Last online ${m.lastOnlineAt === null ? "never" : new Date(m.lastOnlineAt).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.`,
});

const monitoringDown = "Monitoring is not current, so this is not known.";

/** The Lenovo's running containers, as its collector last listed them (`docker ps` shows running containers only). */
export type ContainerReading = { link: "online" | "disconnected" | "never"; docker: { name: string; status: string; health: string | null }[] | null };

/**
 * Which containers make up each service, by exact name as the homelab Compose files create them: `<project>-<service>-N`
 * where no container name is set, or the fixed container_name. The app container decides whether the service runs;
 * a listed dependency (Umami's database) can only make it look worse, never better.
 */
const compose = (project: string, service = project) => new RegExp(`^${project}-${service}-\\d+$`);
export const SERVICE_CONTAINERS: Record<Exclude<ServiceTile["id"], "mission-control">, { app: RegExp[]; deps: { name: string; pattern: RegExp }[] }> = {
  "uptime-kuma": { app: [compose("uptime-kuma"), /^uptime-kuma$/], deps: [] },
  jellyfin: { app: [compose("jellyfin"), /^jellyfin$/], deps: [] },
  n8n: { app: [compose("n8n"), /^n8n$/], deps: [] },
  adguard: { app: [compose("adguard"), /^adguard(home)?$/], deps: [] },
  umami: { app: [/^umami-app$/, compose("umami"), /^umami$/], deps: [{ name: "umami-db", pattern: /^umami-db$/ }] },
  searxng: { app: [/^searxng$/, compose("searxng")], deps: [] },
  "stirling-pdf": { app: [/^stirling-pdf$/, compose("stirling-pdf")], deps: [] },
};

type Reading = Pick<ServiceTile, "state" | "tone" | "detail">;
const rank: Record<ServiceTone, number> = { bad: 3, warn: 2, muted: 1, ok: 0 };

/** One container's state from the status text docker prints, e.g. "Up 3 hours (healthy)" or "Restarting (1) 5 seconds ago". */
export function containerStatus(status: string, health: string | null): { state: string; tone: ServiceTone } {
  const text = `${status} ${health ?? ""}`.toLowerCase();
  if (/^up\b/.test(status.trim().toLowerCase())) {
    if (text.includes("unhealthy")) return { state: "Unhealthy", tone: "bad" };
    if (text.includes("health: starting") || text.includes("starting")) return { state: "Starting", tone: "warn" };
    if (text.includes("paused")) return { state: "Paused", tone: "muted" };
    if (text.includes("healthy")) return { state: "Healthy", tone: "ok" };
    return { state: "Running", tone: "ok" };
  }
  if (text.startsWith("restarting")) return { state: "Restarting", tone: "bad" };
  return { state: "Stopped", tone: "bad" };
}

/**
 * A service's state from the Lenovo's container list: the worst of its app and dependency containers. Null when the
 * list is not usable (the collector is not online, or Docker was not read), so the caller falls back to what it knew.
 */
export function fromContainers(reading: ContainerReading | null | undefined, spec: (typeof SERVICE_CONTAINERS)[keyof typeof SERVICE_CONTAINERS]): Reading | null {
  if (!reading || reading.link !== "online" || reading.docker === null) return null;
  const apps = reading.docker.filter((c) => spec.app.some((p) => p.test(c.name)));
  if (apps.length === 0) return { state: "Not running", tone: "muted", detail: "No running app container for it on the Lenovo. It may not be installed." };
  const deps = spec.deps.map((d) => ({ d, c: reading.docker!.find((c) => d.pattern.test(c.name)) }));
  const states = [...apps, ...deps.flatMap((x) => (x.c ? [x.c] : []))].map((c) => ({ ...containerStatus(c.status, c.health), name: c.name }));
  const missing = deps.filter((x) => !x.c).map((x) => x.d.name);
  const worst = states.reduce((a, b) => (rank[b.tone] > rank[a.tone] ? b : a));
  const names = [...states.map((c) => `${c.name}: ${c.state.toLowerCase()}`), ...missing.map((n) => `${n}: not running`)].join(", ");
  if (missing.length && rank[worst.tone] < rank.warn) return { state: "Incomplete", tone: "warn", detail: `From the Lenovo's container list (${names}).` };
  return { state: worst.state, tone: worst.tone, detail: `From the Lenovo's container list (${names}).` };
}

export function serviceTiles(view: SysMonitoringView | null | undefined, phase: ConnectionPhase, containers?: ContainerReading | null): ServiceTile[] {
  const current = view?.status === "current";
  // Uptime Kuma's status page comes first: it checks the service from outside. The container list fills in services
  // Kuma does not watch, and says when nothing is running at all.
  const box = (id: keyof typeof SERVICE_CONTAINERS) => fromContainers(containers, SERVICE_CONTAINERS[id]);

  const mc: Pick<ServiceTile, "state" | "tone" | "detail"> =
    phase === "live" ? { state: "Online", tone: "ok", detail: "This screen is talking to it." }
    : phase === "connecting" ? { state: "Checking", tone: "warn", detail: "Connecting now." }
    : phase === "signed-out" ? { state: "Signed out", tone: "bad", detail: "Sign in on this tablet." }
    : { state: "Not answering", tone: "bad", detail: "Retrying with backoff; see the status bar." };

  let kuma: Pick<ServiceTile, "state" | "tone" | "detail">;
  const kumaMonitor = findMonitor(view, /kuma/i);
  if (kumaMonitor) kuma = fromMonitor(kumaMonitor);
  else if (current) kuma = { state: "Online", tone: "ok", detail: "The Lenovo's collector read its status page just now." };
  else if (box("uptime-kuma")) kuma = box("uptime-kuma")!;
  else if (!view || view.status === "not_connected") kuma = { state: "Not connected", tone: "muted", detail: "No monitoring source is connected yet." };
  else kuma = { state: "Unavailable", tone: "warn", detail: view.reason };

  let jellyfin: Pick<ServiceTile, "state" | "tone" | "detail">;
  const jellyfinMonitor = findMonitor(view, /jellyfin/i);
  if (jellyfinMonitor) jellyfin = fromMonitor(jellyfinMonitor);
  else if (box("jellyfin")) jellyfin = box("jellyfin")!;
  else if (current) jellyfin = { state: "Paused / not monitored", tone: "muted", detail: "It is not on the Uptime Kuma status page." };
  else jellyfin = { state: "Unknown", tone: "warn", detail: monitoringDown };

  let n8n: Pick<ServiceTile, "state" | "tone" | "detail">;
  const n8nMonitor = findMonitor(view, /n8n/i);
  const n8nBox = box("n8n");
  if (n8nMonitor) n8n = fromMonitor(n8nMonitor);
  else if (n8nBox) n8n = n8nBox;
  else n8n = { state: "Not known", tone: "muted", detail: "Not on the status page, and no container list from the Lenovo." };

  // Other homelab services: a real state only if Kuma lists them. They have no address here, so no link is invented.
  const others = ([["adguard", "AdGuard Home", /adguard/i], ["umami", "Umami", /umami/i], ["searxng", "SearXNG", /searx/i], ["stirling-pdf", "Stirling PDF", /stirling/i]] as const).map(([id, name, pattern]): ServiceTile => {
    const m = findMonitor(view, pattern);
    const state = m ? fromMonitor(m) : box(id) ?? (current ? { state: "Not on the status page", tone: "muted" as const, detail: "Not monitored by Uptime Kuma, so its state is not known." } : { state: "Unknown", tone: "warn" as const, detail: monitoringDown });
    return { id, name, href: null, address: "", ...state };
  });

  return [
    { id: "mission-control", name: "Mission Control", href: "/", address: "This server", ...mc },
    { id: "uptime-kuma", name: "Uptime Kuma", href: SERVICE_URLS.kuma, address: ":3443", ...kuma },
    { id: "jellyfin", name: "Jellyfin", href: SERVICE_URLS.jellyfin, address: ":8920", ...jellyfin },
    { id: "n8n", name: "n8n", href: n8nMonitor || (n8nBox && n8nBox.tone !== "muted") ? SERVICE_URLS.n8n : null, address: ":5443", ...n8n },
    ...others,
  ];
}

/** A one-line summary of Sys's reading for the kiosk's status bar and the monitoring panel. */
export function monitoringHeadline(view: SysMonitoringView | null | undefined): { text: string; tone: ServiceTone } {
  if (!view || view.status === "not_connected") return { text: "Monitoring not connected", tone: "muted" };
  if (view.status !== "current" || !view.counts) return { text: "Monitoring unavailable", tone: "warn" };
  const { offline, pending, stale, unknown } = view.counts;
  if (offline) return { text: `${offline} offline`, tone: "bad" };
  if (view.reason.startsWith("All ")) return { text: "All online", tone: "ok" };
  const attention = pending + stale + unknown + (view.truncated ? 1 : 0);
  return attention ? { text: `${attention} need a look`, tone: "warn" } : { text: "Online, some paused", tone: "muted" };
}

/** What monitoring shows while Mission Control itself cannot be reached: unknown, never healthy. */
export function monitoringUnreachable(): SysMonitoringView {
  return { source: "uptime-kuma", status: "unavailable", presence: "disconnected", reason: "Monitoring unavailable: this screen has lost contact with Mission Control.", statusPage: null, lastReportAt: null, lastSuccessfulAt: null, counts: null, monitors: [], truncated: false };
}

export function pendingApprovals(snapshot: { approvals: { state: string }[] } | null | undefined): number | null {
  return snapshot ? snapshot.approvals.filter((a) => a.state === "pending").length : null;
}
