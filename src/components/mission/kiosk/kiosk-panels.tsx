import { Link } from "@tanstack/react-router";
import type { CharacterStatus } from "@/lib/mission/characters/office-state";
import { useCollector } from "@/components/mission/readings";
import { presenceClass, presenceText } from "@/components/mission/characters/office-profile";
import { activityRows, approvalSummary, completedSummary, conversationSummary, desktopSummary, lenovoSummary, missionSummary, securitySummary, type KioskSnapshot } from "@/lib/mission/kiosk/panels";
import { monitoringHeadline, type ServiceTone } from "@/lib/mission/kiosk/services";
import type { SysMonitoringView } from "@/lib/mission/sys/monitoring";
import type { ConnectionPhase } from "@/lib/mission/kiosk/backoff";

const card = "rounded-3xl border border-border bg-surface p-4";
const tone: Record<ServiceTone, string> = { ok: "text-ok", warn: "text-warn", bad: "text-bad", muted: "text-muted" };
const time = (t: number | null) => (t === null ? "none yet" : new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
const Unknown = ({ what }: { what: string }) => <p className="text-lg text-muted">{what}: unknown while Mission Control is not answering.</p>;

/** Kiosk mode shows counts and kinds only: no task, mission or conversation titles, and no text from any record. */
export function WorkPanel({ snapshot, statuses, names }: { snapshot: KioskSnapshot | null; statuses: CharacterStatus[]; names: Record<string, string> }) {
  const approvals = approvalSummary(snapshot);
  const conv = conversationSummary(snapshot);
  const missions = missionSummary(snapshot);
  const done = completedSummary(snapshot, Date.now());
  return (
    <div className="grid gap-3 sm:grid-cols-2" data-testid="kiosk-work-panel">
      <section className={`${card} sm:col-span-2`} aria-labelledby="k-activity">
        <h2 id="k-activity" className="text-lg font-medium">Agent activity</h2>
        {snapshot ? (
          <ul className="mt-2 grid gap-1 sm:grid-cols-2">
            {activityRows(statuses).map((r) => (
              <li key={r.id} className="flex min-h-11 items-center justify-between gap-2 text-base">
                <span>{names[r.id] ?? r.id}</span>
                <span className={presenceClass[r.presence]}>{presenceText[r.presence]}{r.running + r.waiting + r.queued ? ` · ${r.running} running, ${r.waiting} waiting, ${r.queued} queued` : ""}</span>
              </li>
            ))}
          </ul>
        ) : <Unknown what="Agent activity" />}
      </section>
      <section className={card} aria-labelledby="k-approvals">
        <h2 id="k-approvals" className="text-lg font-medium">Pending approvals</h2>
        {approvals ? (
          <>
            <p className={`mt-1 text-4xl font-medium ${approvals.total ? "text-warn" : ""}`}>{approvals.total}</p>
            {approvals.kinds.length ? <ul className="mt-1 text-base text-muted">{approvals.kinds.map((k) => <li key={k.kind}>{k.count} × {k.label}</li>)}</ul> : <p className="text-base text-muted">Nothing is waiting for you.</p>}
            <Link to="/approvals" className="mt-2 inline-flex min-h-11 items-center text-sm underline">Open approvals</Link>
          </>
        ) : <Unknown what="Approvals" />}
      </section>
      <section className={card} aria-labelledby="k-conv">
        <h2 id="k-conv" className="text-lg font-medium">Active conversations</h2>
        {conv.known ? <><p className="mt-1 text-4xl font-medium">{conv.activeLast24h}</p><p className="text-base text-muted">active in the last 24 hours, of {conv.total}. Titles are not shown on this screen.</p></> : <p className="text-lg text-muted">Unknown: the server did not report conversation counts.</p>}
      </section>
      <section className={card} aria-labelledby="k-missions">
        <h2 id="k-missions" className="text-lg font-medium">Current missions</h2>
        {missions ? (
          <ul className="mt-1 grid gap-1 text-base">
            <li>Tasks running: <strong>{missions.runningTasks}</strong>, waiting: <strong>{missions.waitingTasks}</strong>, queued: <strong>{missions.queuedTasks}</strong></li>
            <li>Reviews in progress: <strong>{missions.reviewsInProgress}</strong></li>
            {missions.server ? <li>Missions executing: <strong>{missions.server.executing}</strong>, queued: <strong>{missions.server.queued}</strong>, blocked: <strong>{missions.server.blocked}</strong></li> : <li className="text-muted">Mission counts not reported.</li>}
          </ul>
        ) : <Unknown what="Missions" />}
      </section>
      <section className={card} aria-labelledby="k-done">
        <h2 id="k-done" className="text-lg font-medium">Completed work (24 h)</h2>
        {done ? (
          <>
            <p className="mt-1 text-4xl font-medium">{done.last24h}</p>
            <p className="text-base text-muted">{done.succeeded} succeeded, {done.other} not. {done.local} local, {done.cloud} cloud. Last finished {time(done.lastAt)}.</p>
            {snapshot?.kiosk ? <p className="text-base text-muted">Missions completed: {snapshot.kiosk.missions.completedLast24h}, failed: {snapshot.kiosk.missions.failedLast24h}.</p> : null}
          </>
        ) : <Unknown what="Completed work" />}
      </section>
    </div>
  );
}

export function SecurityPanel({ snapshot }: { snapshot: KioskSnapshot | null }) {
  const sum = snapshot ? securitySummary(snapshot.windowsSecurity, snapshot.monitoring) : null;
  return (
    <div className="grid gap-3" data-testid="kiosk-security-panel">
      <section className={card}>
        <p className="text-sm text-muted">Sys, security summary</p>
        {sum ? (
          <>
            <p className={`mt-1 text-4xl font-medium ${sum.state === "current" ? (sum.facts.some((f) => f.tone === "bad") ? "text-bad" : sum.facts.some((f) => f.tone === "warn") ? "text-warn" : "text-ok") : "text-muted"}`}>{sum.headline}</p>
            {sum.state !== "current" ? <p className="mt-2 text-base text-muted">Nothing is assumed safe without a current reading.</p> : null}
          </>
        ) : <Unknown what="Security" />}
      </section>
      {sum?.state === "current" ? (
        <ul className={`${card} grid gap-1`} aria-label="Security facts">
          {sum.facts.map((f) => <li key={f.label} className="flex min-h-12 items-center justify-between gap-3 border-b border-border text-lg last:border-b-0"><span>{f.label}</span><span className={tone[f.tone]}>{f.value}</span></li>)}
        </ul>
      ) : null}
      <p className="text-sm text-muted">Counts and states only. Open Sys in the office for the detail.</p>
    </div>
  );
}

export function HardwarePanel({ snapshot, phase, monitoring }: { snapshot: KioskSnapshot | null; phase: ConnectionPhase; monitoring: SysMonitoringView | null | undefined }) {
  const lenovoCollector = useCollector("lenovo");
  const workstation = useCollector("workstation");
  const lenovo = lenovoSummary(lenovoCollector);
  const desktop = desktopSummary(snapshot?.workers, workstation);
  const kuma = monitoringHeadline(monitoring);
  const n = (v: number | null, unit = "") => (v === null ? "not reported" : `${v}${unit}`);
  return (
    <div className="grid gap-3 sm:grid-cols-2" data-testid="kiosk-hardware-panel">
      <section className={card} aria-labelledby="k-lenovo">
        <h2 id="k-lenovo" className="text-lg font-medium">Lenovo (always on)</h2>
        <p className={`mt-1 text-2xl ${lenovo.state === "online" ? "text-ok" : "text-warn"}`}>{lenovo.text}</p>
        {lenovo.state === "online" ? (
          <ul className="mt-2 grid gap-1 text-base"><li>CPU {n(lenovo.cpuPercent, " %")}</li><li>Memory {lenovo.ramUsedGb === null ? "not reported" : `${lenovo.ramUsedGb} / ${n(lenovo.ramTotalGb)} GB`}</li><li>Disk {n(lenovo.diskPercent, " % used")}</li></ul>
        ) : <p className="mt-1 text-base text-muted">No current reading, so no figures are shown.</p>}
      </section>
      <section className={card} aria-labelledby="k-desktop">
        <h2 id="k-desktop" className="text-lg font-medium">Windows desktop</h2>
        <p className={`mt-1 text-2xl ${desktop.state === "online" ? "text-ok" : "text-muted"}`}>{snapshot ? desktop.text : "Unknown"}</p>
        {snapshot && desktop.state === "online" ? <ul className="mt-2 grid gap-1 text-base"><li>GPU {n(desktop.gpuPercent, " %")}</li><li>VRAM {desktop.vramUsedGb === null ? "not reported" : `${desktop.vramUsedGb} / ${n(desktop.vramTotalGb)} GB`}</li><li>RAM free {n(desktop.ramFreeGb, " GB")}</li></ul> : <p className="mt-1 text-base text-muted">{snapshot ? "Nothing here needs the desktop to be on. Local models and desktop security wait until it is back." : "Mission Control is not answering."}</p>}
      </section>
      <section className={`${card} sm:col-span-2`} aria-labelledby="k-net">
        <h2 id="k-net" className="text-lg font-medium">Network status</h2>
        <ul className="mt-2 grid gap-1 text-base">
          <li>This tablet to Mission Control: <strong className={phase === "live" ? "text-ok" : "text-warn"}>{phase === "live" ? "connected" : phase === "offline" ? "no network" : phase === "signed-out" ? "signed out" : "not answering"}</strong></li>
          <li>Services (Uptime Kuma): <strong className={tone[kuma.tone]}>{kuma.text}</strong></li>
          <li>Lenovo traffic: {lenovo.state === "online" ? `${n(lenovo.rxMbps, " Mb/s")} in, ${n(lenovo.txMbps, " Mb/s")} out` : "not reporting"}</li>
        </ul>
      </section>
    </div>
  );
}
