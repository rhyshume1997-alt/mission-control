import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Bar, FieldError, PageIntro, Panel, SourceMark, TruthBanner, formatWhen } from "@/components/mission/bits";
import type { BackupResult } from "@/lib/mission/model";
import { useMission } from "@/lib/mission/store";
import { ResilienceCentre } from "@/components/mission/resilience-centre";

export function StoragePage() {
  const devices = useMission((state) => state.devices);
  const backups = useMission((state) => state.backups);
  const addBackup = useMission((state) => state.addBackup);
  const removeBackup = useMission((state) => state.removeBackup);
  const alertCpuPct = useMission((state) => state.alertCpuPct);
  const mode = useMission((state) => state.dataMode);
  const [target, setTarget] = useState("");
  const [result, setResult] = useState<BackupResult>("untested");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <div>
      <PageIntro
        kicker="Storage"
        title="Backups and maintenance"
        lede="The maintenance report and Mission Control's own backups come first (operator only). Below them are the disk sizes and backups you recorded by hand, which this page does not check against the drives."
      />
      <ResilienceCentre />
      <h2 className="mb-3 mt-8 text-lg font-medium">What you recorded</h2>
      <TruthBanner mode={mode} />
      <div className="grid gap-3 lg:grid-cols-2">
        {devices.map((device) => (
          <Panel key={device.id} title={device.name} extra={<SourceMark origin="record" freshness="current" />}>
            <p className="text-sm">{device.storageNote}</p>
            <p className="mt-2 text-xs text-muted">Used space unavailable.</p>
          </Panel>
        ))}
        <Panel title="External and NAS" extra={<SourceMark origin="none" freshness="none" />}>
          <p className="text-sm text-muted">
            No external disk or NAS is in the registry. Add one on the Fleet page before expecting a protocol.
          </p>
        </Panel>
        {mode === "demo" ? (
          <Panel title="Sample trend" extra={<SourceMark origin="demonstration" freshness="current" />}>
            <p className="text-sm text-muted">Fictional 2TB volume at 60%. Not a detected disk.</p>
            <Bar value={60} />
          </Panel>
        ) : null}
        <Panel title="Manual backup log" className="lg:col-span-2" extra={<SourceMark origin="record" freshness="current" />}>
          <form
            className="grid gap-3 sm:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault();
              const message = addBackup({ target, result, note });
              setError(message);
              if (!message) {
                setTarget("");
                setNote("");
                setResult("untested");
              }
            }}
          >
            <label className="grid gap-1">
              <Label>Target</Label>
              <Input value={target} onChange={(event) => setTarget(event.target.value)} />
            </label>
            <label className="grid gap-1">
              <Label>What you are claiming</Label>
              <select
                className="h-11 rounded-lg border border-border bg-surface-2 px-3 text-sm"
                value={result}
                onChange={(event) => setResult(event.target.value as BackupResult)}
              >
                <option value="untested">Recorded, not verified</option>
                <option value="success">I believe it succeeded</option>
                <option value="failed">It failed</option>
              </select>
            </label>
            <label className="grid gap-1 sm:col-span-2">
              <Label>Note</Label>
              <Input value={note} onChange={(event) => setNote(event.target.value)} />
            </label>
            <div className="flex items-center gap-3 sm:col-span-2">
              <Button type="submit">Add manual record</Button>
              <FieldError>{error}</FieldError>
            </div>
          </form>
          <p className="mt-3 text-xs text-muted">
            There is no disk alert threshold: disk alerts need a disk reading first. The {alertCpuPct}% alert on
            Settings is for CPU only.
          </p>
          <ul className="mt-3 grid gap-2">
            {backups.length === 0 ? <li className="text-sm text-muted">No backup notes.</li> : null}
            {backups.map((item) => (
              <li key={item.id} className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm">
                <div>
                  <div className="font-medium">{item.target}</div>
                  <div className="text-xs text-muted">
                    {item.result} · {formatWhen(item.recordedAt)} · not verified by software
                  </div>
                  {item.note ? <p className="mt-1 text-muted">{item.note}</p> : null}
                </div>
                <Button variant="ghost" onClick={() => removeBackup(item.id)}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}
