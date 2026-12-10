import type { MonitorState, SysMonitoringView } from "@/lib/mission/sys/monitoring";

const stateText: Record<MonitorState, string> = { online: "Online", offline: "Offline", pending: "Pending", maintenance: "Maintenance", stale: "Stale", unknown: "Unknown", unmonitored: "Not monitored" };
const stateClass: Record<MonitorState, string> = { online: "text-ok", offline: "text-bad", pending: "text-warn", maintenance: "text-muted", stale: "text-warn", unknown: "text-warn", unmonitored: "text-muted" };
const when = (t: number | null) => (t === null ? "never" : new Date(t).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }));

/**
 * Sys's monitoring, as the host computed it from the Lenovo collector's Uptime Kuma reports. Monitor names come from
 * Kuma and are shown as plain text only. Figures appear only while the reading is current and valid.
 */
export function SysMonitoring({ view }: { view: SysMonitoringView | null | undefined }) {
  if (!view || view.status === "not_connected") {
    return (
      <section className="mt-4">
        <h3 className="text-sm font-medium">Monitoring</h3>
        <p className="mt-1 text-sm text-muted">Not connected. Sys needs Uptime Kuma on the Lenovo and the Lenovo's collector set to read its status page.</p>
      </section>
    );
  }
  return (
    <section className="mt-4" aria-labelledby="sys-monitoring">
      <h3 id="sys-monitoring" className="text-sm font-medium">Monitoring</h3>
      <p className="text-xs text-muted">
        Uptime Kuma{view.statusPage ? `, status page "${view.statusPage}"` : ""}, read by the Lenovo's collector. Last report {when(view.lastReportAt)}; last successful reading {when(view.lastSuccessfulAt)}.
      </p>
      {view.status === "current" ? (
        <>
          <ul className="mt-2 space-y-1 text-sm">
            {view.monitors.map((m) => (
              <li key={m.id ?? `missing-${m.name}`} className="flex justify-between gap-2">
                <span className="min-w-0 truncate">{m.name}</span>
                <span className="shrink-0">
                  <span className={stateClass[m.state]}>{stateText[m.state]}</span>
                  {m.state !== "online" && m.state !== "unmonitored" && <span className="text-muted"> · last online {when(m.lastOnlineAt)}</span>}
                </span>
              </li>
            ))}
          </ul>
          {view.truncated && <p className="mt-1 text-xs text-muted">Not every monitor fits in one report, so only the first ones on the status page are shown.</p>}
        </>
      ) : <p className="mt-1 text-sm text-warn">No current figures. Nothing is assumed healthy while monitoring is unavailable.</p>}
    </section>
  );
}
