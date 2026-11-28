import { useState } from "react";
import { Button } from "@/components/ui/button";
import { PageIntro, Panel, SourceMark, TruthBanner } from "@/components/mission/bits";
import { PHASE1_INTEGRATION_LIVE, commandAllowed, demoAutomations } from "@/lib/mission/model";
import { useMission } from "@/lib/mission/store";

export function AutomationsPage() {
  const mode = useMission((state) => state.dataMode);
  const adminUnlocked = useMission((state) => state.adminUnlocked);
  const pushAudit = useMission((state) => state.pushAudit);
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState("Run is disabled until an n8n connection exists and you authorise it.");
  const rows = demoAutomations(0);

  return (
    <div>
      <PageIntro
        kicker="Automation"
        title="n8n stays read-only, and unread"
        lede="Workflows, failures, and schedules will come from n8n later. Running or approving a workflow is a command, so it is off."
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
        <Panel title="Controls" className="lg:col-span-2" extra={<SourceMark origin="none" freshness="none" />}>
          <p className="text-sm text-muted">
            Future runs need three gates: the admin preference, a live integration, and an explicit confirm.
            This build hard-codes the integration as offline, so the button cannot succeed.
          </p>
          <label className="mt-3 flex items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            I am only rehearsing the confirm step
          </label>
          <Button
            className="mt-3"
            variant="secondary"
            onClick={() => {
              const allowed = commandAllowed({
                adminUnlocked,
                integrationLive: PHASE1_INTEGRATION_LIVE,
                explicitlyConfirmed: confirmed,
              });
              const message = allowed
                ? "Unexpectedly allowed."
                : "Refused. No workflow was contacted.";
              setResult(message);
              pushAudit("Automation run refused", message);
            }}
          >
            Run sample workflow
          </Button>
          <p className="mt-3 text-sm">{result}</p>
        </Panel>
      </div>
    </div>
  );
}
