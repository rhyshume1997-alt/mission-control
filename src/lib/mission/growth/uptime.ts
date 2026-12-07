import type { Monitor, SysMonitoringView } from "../sys/monitoring.ts";

/**
 * A site's uptime, read from Sys's existing Uptime Kuma reading. Pure: Growth Studio never calls Kuma. The link is the
 * site's `kuma_monitor` text, matched to a monitor by exact name (any case) or by its numeric id. Nothing is shown as
 * online unless Sys's reading is current and names that monitor.
 */
export type SiteUptime = {
  link: "not_linked" | "source_unavailable" | "monitor_not_found" | "current";
  state: Monitor["state"] | null;
  uptime24: number | null;
  lastBeatAt: number | null;
  reading: SysMonitoringView["status"];
  reason: string;
};

export function siteUptime(kumaMonitor: string, view: SysMonitoringView): SiteUptime {
  const none = { state: null, uptime24: null, lastBeatAt: null, reading: view.status };
  const wanted = kumaMonitor.trim();
  if (!wanted) return { ...none, link: "not_linked", reason: "No Uptime Kuma monitor is linked to this site." };
  if (view.status !== "current") return { ...none, link: "source_unavailable", reason: view.reason };
  const lower = wanted.toLowerCase();
  const hit = view.monitors.find((m) => m.name.toLowerCase() === lower) ?? view.monitors.find((m) => m.id !== null && String(m.id) === wanted);
  if (!hit) return { ...none, link: "monitor_not_found", reason: `Sys's reading has no monitor called "${wanted}".${view.truncated ? " The report was cut, so it may be one it could not carry." : ""}` };
  return { link: "current", state: hit.state, uptime24: hit.uptime24, lastBeatAt: hit.lastBeatAt, reading: view.status, reason: `Uptime Kuma reports this site ${hit.state}.` };
}
