import { Link } from "@tanstack/react-router";
import { PageIntro, Panel, SourceMark, TruthBanner } from "@/components/mission/bits";
import { demoAutomations } from "@/lib/mission/model";
import { useMission } from "@/lib/mission/store";

export function AutomationsPage() {
  const mode = useMission((state) => state.dataMode);
  const rows = demoAutomations(0);

  return (
    <div>
      <PageIntro
        kicker="Automation"
        title="n8n is read, never run"
        lede="Mission Control never starts or changes an n8n workflow, and this page shows no live workflow data. Once you connect n8n, read only, for a business workspace, its summary appears on the Businesses page."
      />
      <TruthBanner mode={mode} />
      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Your instance" extra={<SourceMark origin="none" freshness="none" />}>
          <ul className="grid gap-2 text-sm text-muted">
            <li>Available workflows — unavailable</li>
            <li>Running — none observed</li>
            <li>Last success — unavailable</li>
            <li>Failures — unavailable</li>
            <li>Upcoming schedules — unavailable</li>
            <li>Error logs — unavailable</li>
          </ul>
        </Panel>
        {mode === "demo" ? (
          <Panel title="Sample workflows" extra={<SourceMark origin="demonstration" freshness="current" />}>
            <ul className="grid gap-2 text-sm">
              {rows.map((row) => (
                <li key={row.id} className="grid grid-cols-[1fr_auto] gap-2 border-b border-border py-2">
                  <span>{row.name}</span>
                  <span className="font-mono text-xs text-muted">{row.state}</span>
                  <span className="text-xs text-muted">{row.schedule}</span>
                  <span className="text-xs text-muted">{row.duration}</span>
                </li>
              ))}
            </ul>
          </Panel>
        ) : (
          <Panel title="History" extra={<SourceMark origin="none" freshness="none" />}>
            <p className="text-sm text-muted">No execution history has been ingested.</p>
          </Panel>
        )}
        <Panel title="Running a workflow" className="lg:col-span-2">
          <p className="text-sm text-muted">
            Mission Control does not start n8n workflows. It can read an n8n instance, read only, as one of the
            business integrations: connect it for a workspace on the{" "}
            <Link to="/businesses" className="underline">
              Businesses
            </Link>{" "}
            page. Repeatable AI work runs as missions and agent jobs, which you start and approve.
          </p>
        </Panel>
      </div>
    </div>
  );
}
