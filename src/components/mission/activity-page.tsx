import { PageIntro, Panel, SourceMark, formatWhen } from "@/components/mission/bits";
import { useMission } from "@/lib/mission/store";

const notices = [
  "Windows collector is not installed, so the workstation has no telemetry.",
  "Ubuntu is not installed on the Lenovo, so the always-on host does not exist yet.",
  "No management API is exposed, so rate limits and CSRF protections are not in play.",
  "Administrative commands stay refused.",
];

export function ActivityPage() {
  const audit = useMission((state) => state.audit);
  const mode = useMission((state) => state.dataMode);

  return (
    <div>
      <PageIntro
        kicker="Activity"
        title="Notices and local log"
        lede="The notices are the truthful state of phase 1. The log records what you did in this browser. It is not a secure audit trail."
      />
      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Notices" extra={<SourceMark origin="record" freshness="current" />}>
          <ul className="grid gap-3 text-sm">
            {notices.map((notice) => (
              <li key={notice} className="border-b border-border pb-3 text-muted">
                {notice}
              </li>
            ))}
            {mode === "demo" ? (
              <li className="text-muted">Demonstration figures are on. They are not events from your machines.</li>
            ) : null}
          </ul>
        </Panel>
        <Panel title="Local log" extra={<SourceMark origin="record" freshness="current" />}>
          {audit.length === 0 ? (
            <p className="text-sm text-muted">No local actions yet. Saving a record will appear here.</p>
          ) : (
            <ul className="grid gap-3">
              {audit.map((item) => (
                <li key={item.id}>
                  <div className="flex items-center justify-between gap-3 text-xs text-subtle">
                    <span>{item.action}</span>
                    <span className="font-mono">{formatWhen(item.at)}</span>
                  </div>
                  <p className="text-sm">{item.detail}</p>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
