import { Link } from "@tanstack/react-router";
import type { SysOfficeSignal } from "@/lib/mission/sys/rules";

const tone = { critical: "text-bad", high: "text-bad", medium: "text-warn", low: "text-muted", info: "text-muted" } as const;

/**
 * Sys's open incidents in his profile: a count and the highest severity, from the host's incident store, and the way
 * into the security page where each incident's evidence is. No incident text is shown here.
 */
export function SysIncidents({ signal }: { signal: SysOfficeSignal | null | undefined }) {
  return (
    <section className="mt-4" aria-labelledby="sys-incidents">
      <h3 id="sys-incidents" className="text-sm font-medium">Incidents</h3>
      {!signal ? (
        <p className="mt-1 text-sm text-muted">This host does not report Sys's incidents.</p>
      ) : signal.openIncidents === 0 ? (
        <p className="mt-1 text-sm">No open incidents. <span className="text-muted">That covers only what Sys can see.</span></p>
      ) : (
        <p className="mt-1 text-sm">
          {signal.openIncidents} open; highest <span className={`font-medium ${tone[signal.highestSeverity ?? "info"]}`}>{signal.highestSeverity}</span>.
          {signal.confirmedThreat && <span className="text-bad"> Includes a confirmed threat.</span>}
          {signal.monitoringUnavailable && <span className="text-warn"> Some monitoring has stopped.</span>}
        </p>
      )}
      <Link to="/security" className="mt-1 inline-block text-sm text-accent underline">Inspect incidents and the daily briefing</Link>
    </section>
  );
}
