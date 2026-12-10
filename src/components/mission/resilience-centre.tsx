import { useCallback, useEffect, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";
import { reportMarkdown, type MaintenanceReport, type ReportStatus } from "@/lib/mission/resilience/maintenance-report";

type Finding = { severity: string; id: string; text: string };
type Backup = { id: string; at: number; bytes: number; sha256: string; encrypted: boolean; verifiedAt: number | null; verifyOk: boolean | null; verifyNote: string; rehearsedAt: number | null; rehearsalOk: boolean | null; rehearsalNote: string };
type Incident = { id: string; openedAt: number; title: string; severity: string; state: string; detail: string; events: { at: number; actor: string; event: string; note: string }[] };
type State = {
  storage: { totalBytes: number | null; freeBytes: number | null; freeRatio: number | null; level: string; dbBytes: number };
  backups: Backup[]; plan: { findings: Finding[]; prune: string[]; totalBytes: number }; config: Finding[];
  dependencies: { total: number; findings: { name: string; spec: string; issue: string }[] };
  incidents: Incident[]; securityEvents: { at: number; actor: string; action: string; detail: string }[];
  rotation: { procedures: { kind: string; label: string; intervalDays: number; steps: string[] }[]; status: { kind: string; label: string; status: string; daysSince: number | null }[] };
  wake: { gateOpen: boolean }; network: string;
  report?: MaintenanceReport;
};
async function call<T = Record<string, unknown>>(path: string, method = "GET", body?: object): Promise<T> {
  const r = await fetch(`/api/v1/resilience/${path}`, { method, credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const parsed = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(parsed.error ?? "failed");
  return parsed;
}
const field = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";
const tone: Record<string, string> = { ok: "text-ok", info: "text-muted", attention: "text-warn", critical: "text-bad" };
const mib = (n: number | null) => (n === null ? "unknown" : `${(n / 1024 / 1024).toFixed(1)} MiB`);
const gib = (n: number | null) => (n === null ? "unknown" : `${(n / 1024 ** 3).toFixed(1)} GiB`);
const when = (t: number) => new Date(t).toLocaleString();
const reportTone: Record<ReportStatus, string> = { ok: "text-ok", attention: "text-warn", action: "text-bad" };
const reportLabel: Record<ReportStatus, string> = { ok: "OK", attention: "Worth a look", action: "Needs action" };

/** The maintenance report: the checks on this page and the health watch, in one verdict. Saved as Markdown on request. */
function MaintenanceReportPanel({ report }: { report: MaintenanceReport }) {
  const save = () => {
    const url = URL.createObjectURL(new Blob([reportMarkdown(report)], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `mission-control-maintenance-${new Date(report.generatedAt).toISOString().slice(0, 10)}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <Panel title="Maintenance report" extra={<Button variant="secondary" onClick={save}>Save as Markdown</Button>}>
      <p className={`text-base font-medium ${reportTone[report.verdict]}`} data-testid="maintenance-verdict">{reportLabel[report.verdict]}. <span className="font-normal text-muted">{report.summary}</span></p>
      <p className="mt-1 text-xs text-muted">Read {new Date(report.generatedAt).toLocaleString()}. Reload the page for a fresh one.</p>
      <ul className="mt-3 grid gap-3 sm:grid-cols-2">
        {report.sections.map((s) => (
          <li key={s.id} className="min-w-0 rounded-xl border border-border bg-surface-2 p-3">
            <p className="flex flex-wrap items-baseline justify-between gap-2 text-sm font-medium"><span>{s.title}</span><span className={`text-xs uppercase ${reportTone[s.status]}`}>{reportLabel[s.status]}</span></p>
            <ul className="mt-1 grid gap-1 text-sm text-muted">{s.lines.map((l) => <li key={l} className="break-words">{l}</li>)}</ul>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

const FindingList = ({ items, label }: { items: Finding[]; label: string }) => (
  <ul aria-label={label} className="grid gap-1 text-sm">{items.map((f) => <li key={f.id} className={tone[f.severity]}><b className="uppercase text-xs">{f.severity}</b> {f.text}</li>)}</ul>
);

export function ResilienceCentre() {
  const session = usePlatformSession();
  const allowed = session.role === "operator" && moduleVisible("backups", session.modules);
  const [state, setState] = useState<State>();
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [encrypt, setEncrypt] = useState(true);
  const [confirm, setConfirm] = useState<Record<string, string>>({});
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState("medium");
  const [wake, setWake] = useState("");
  const load = useCallback(async () => { try { setState(await call<State>("state")); } catch { setState(undefined); } }, []);
  useEffect(() => { if (allowed) void load(); }, [allowed, load]);
  if (!allowed || !state) return null;

  const act = async (text: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { const r = await fn(); setMessage({ tone: (r as { ok?: boolean } | undefined)?.ok === false ? "bad" : "ok", text: (r as { note?: string } | undefined)?.note ?? text }); }
    catch (e) { setMessage({ tone: "bad", text: (e as Error).message.replaceAll("_", " ") }); }
    finally { setBusy(false); await load(); }
  };
  const pass = passphrase ? { passphrase } : {};
  return (
    <div className="mt-3 grid min-w-0 grid-cols-1 gap-3 [&>*]:min-w-0" data-testid="resilience-centre">
      {state.report ? <MaintenanceReportPanel report={state.report} /> : null}
      <Panel title="Backup plan">
        <p className="text-sm text-muted">{state.network}</p>
        <div className="mt-2"><FindingList items={state.plan.findings} label="Backup findings" /></div>
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto_auto] sm:items-end">
          <label className="grid gap-1 text-sm">Passphrase (kept by you, never stored)
            <input className={field} type="password" autoComplete="off" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} minLength={12} />
          </label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} />Encrypt new backups</label>
          <Button disabled={busy || (encrypt && passphrase.length < 12)} onClick={() => void act("Backup created.", () => call("backups", "POST", encrypt ? pass : {}))}>Create backup</Button>
        </div>
        {message ? <p role="status" className={`mt-2 text-sm ${message.tone === "ok" ? "text-ok" : "text-bad"}`}>{message.text}</p> : null}
      </Panel>
      <Panel title={`Backup inventory (${state.backups.length})`}>
        {state.backups.length === 0 ? <p className="text-sm text-muted">No backup has been taken.</p> : (
          <ul className="grid gap-2">
            {state.backups.map((b) => (
              <li key={b.id} className="min-w-0 rounded-md border border-border p-2 text-sm">
                <p className="break-all font-medium">{b.id} · {mib(b.bytes)} · {b.encrypted ? "encrypted" : "not encrypted"}</p>
                <p className="text-xs text-subtle">{when(b.at)} · SHA-256 {b.sha256.slice(0, 16)}…</p>
                <p className="text-xs">{b.verifiedAt ? <span className={b.verifyOk ? "text-ok" : "text-bad"}>Verified {when(b.verifiedAt)}: {b.verifyNote}</span> : "Not verified yet."}</p>
                <p className="text-xs">{b.rehearsedAt ? <span className={b.rehearsalOk ? "text-ok" : "text-bad"}>Rehearsed {when(b.rehearsedAt)}: {b.rehearsalNote}</span> : "Restore never rehearsed."}</p>
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <Button disabled={busy} onClick={() => void act("Verification finished.", () => call(`backups/${b.id}/verify`, "POST", pass))}>Verify</Button>
                  <Button disabled={busy} onClick={() => void act("Rehearsal finished.", () => call(`backups/${b.id}/rehearse`, "POST", pass))}>Rehearse restore</Button>
                  <label className="grid gap-1 text-xs">Type DELETE {b.id} to delete<input className={field} value={confirm[b.id] ?? ""} onChange={(e) => setConfirm({ ...confirm, [b.id]: e.target.value })} /></label>
                  <Button disabled={busy || confirm[b.id] !== `DELETE ${b.id}`} onClick={() => void act("Backup deleted.", () => call(`backups/${b.id}`, "DELETE", { confirm: confirm[b.id] }))}>Delete</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {state.plan.prune.length ? <p className="mt-2 text-xs text-subtle">Retention would drop {state.plan.prune.length} oldest backup(s). Nothing is deleted automatically.</p> : null}
      </Panel>
      <Panel title="Storage and database maintenance">
        <p className="text-sm">Free space: <b className={state.storage.level === "ok" ? "text-ok" : "text-warn"}>{state.storage.level}</b> · {gib(state.storage.freeBytes)} of {gib(state.storage.totalBytes)} · database {mib(state.storage.dbBytes)}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {[["integrity_check", "Integrity check"], ["checkpoint", "Checkpoint"], ["optimize", "Optimise"]].map(([a, l]) => <Button key={a} disabled={busy} onClick={() => void act(`${l} finished.`, async () => { const r = await call<{ ok: boolean; detail: string }>("maintenance", "POST", { action: a }); return { ok: r.ok, note: `${l}: ${r.detail}` }; })}>{l}</Button>)}
          <Button disabled={busy} onClick={() => { if (window.confirm("Vacuum rebuilds the database file. Continue?")) void act("Vacuum finished.", () => call("maintenance", "POST", { action: "vacuum", confirm: "VACUUM" })); }}>Vacuum</Button>
        </div>
      </Panel>
      <Panel title="Configuration check"><FindingList items={state.config} label="Configuration findings" /></Panel>
      <Panel title="Incidents">
        <form className="grid gap-2 sm:grid-cols-[1fr_auto_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); void act("Incident opened.", async () => { await call("incidents", "POST", { title, severity }); setTitle(""); }); }}>
          <label className="grid gap-1 text-sm">What happened<input className={field} required minLength={3} maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="grid gap-1 text-sm">Severity<select className={field} value={severity} onChange={(e) => setSeverity(e.target.value)}>{["low", "medium", "high", "critical"].map((s) => <option key={s}>{s}</option>)}</select></label>
          <Button type="submit" disabled={busy}>Open incident</Button>
        </form>
        {state.incidents.length === 0 ? <p className="mt-2 text-sm text-muted">No incidents recorded.</p> : (
          <ul className="mt-2 grid gap-2">{state.incidents.map((i) => (
            <li key={i.id} className="min-w-0 rounded-md border border-border p-2 text-sm">
              <p className="break-words font-medium">{i.title} <span className="text-xs text-subtle">{i.severity} · {i.state}</span></p>
              <ul className="text-xs text-subtle">{i.events.map((e, n) => <li key={n}>{when(e.at)} · {e.event}{e.note ? ` · ${e.note}` : ""}</li>)}</ul>
              <div className="mt-1 flex gap-2">{(i.state === "open" ? ["acknowledged", "resolved"] : i.state === "acknowledged" ? ["resolved"] : ["open"]).map((to) => <Button key={to} disabled={busy} onClick={() => void act(`Incident ${to}.`, () => call(`incidents/${i.id}`, "PUT", { state: to }))}>{to === "open" ? "Reopen" : to === "acknowledged" ? "Acknowledge" : "Resolve"}</Button>)}</div>
            </li>
          ))}</ul>
        )}
      </Panel>
      <Panel title="Security events">
        {state.securityEvents.length === 0 ? <p className="text-sm text-muted">No security-relevant events recorded.</p> : (
          <ul className="grid gap-1 text-xs">{state.securityEvents.slice(0, 20).map((e, n) => <li key={n} className="break-words"><span className="text-subtle">{when(e.at)}</span> · {e.action}{e.detail ? ` · ${e.detail}` : ""}</li>)}</ul>
        )}
      </Panel>
      <Panel title="Secret rotation">
        <p className="text-sm text-muted">Procedures only. Mission Control never creates or reads a credential. Record the date after you rotate.</p>
        <ul className="mt-2 grid gap-2 lg:grid-cols-2">
          {state.rotation.status.map((r) => {
            const p = state.rotation.procedures.find((x) => x.kind === r.kind)!;
            return (
              <li key={r.kind} className="min-w-0 rounded-md border border-border p-2 text-sm">
                <p className="font-medium">{r.label} <span className={`text-xs ${r.status === "overdue" ? "text-bad" : r.status === "due" ? "text-warn" : "text-subtle"}`}>{r.status.replaceAll("_", " ")}{r.daysSince !== null ? ` · ${r.daysSince} days ago` : ""}</span></p>
                <ol className="list-decimal pl-5 text-xs text-muted">{p.steps.map((s) => <li key={s}>{s}</li>)}</ol>
                <Button className="mt-1" disabled={busy} onClick={() => void act(`${r.label} rotation recorded.`, () => call(`rotation/${r.kind}`, "POST", {}))}>I rotated this</Button>
              </li>
            );
          })}
        </ul>
      </Panel>
      <Panel title="Dependencies">
        <p className="text-sm text-muted">{state.dependencies.total} declared. Vulnerability checks run in the CI audit job; this lists how they are declared.</p>
        {state.dependencies.findings.length === 0 ? <p className="text-sm text-ok">All are pinned to registry ranges.</p> : <ul className="mt-1 text-xs">{state.dependencies.findings.map((d) => <li key={d.name}>{d.name} {d.spec}: {d.issue}</li>)}</ul>}
      </Panel>
      <Panel title="Wake on LAN (gated, plan only)">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={state.wake.gateOpen} disabled={busy} onChange={(e) => void act(`Wake gate ${e.target.checked ? "opened" : "closed"}.`, () => call("wake/gate", "PUT", { enabled: e.target.checked }))} />Wake gate open</label>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs">Device<input className={field} value={wake} onChange={(e) => setWake(e.target.value)} /></label>
          <Button disabled={busy || !wake} onClick={() => void act("Plan prepared. No packet was sent.", async () => { const p = await call<{ statement: string }>("wake/plan", "POST", { device: wake }); return { ok: true, note: p.statement }; })}>Plan a wake</Button>
        </div>
      </Panel>
    </div>
  );
}
