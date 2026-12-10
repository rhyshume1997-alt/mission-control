import { Fragment, useCallback, useEffect, useState } from "react";
import { PageIntro, Panel, formatWhen } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession } from "@/lib/mission/platform/client";
import type { Briefing } from "@/lib/mission/sys/briefing";
import type { LiveCoverageRow } from "@/lib/mission/sys/coverage";
import type { RuleOutcome } from "@/lib/mission/sys/engine";
import type { Classification, Severity, SourceId } from "@/lib/mission/sys/rules";

/**
 * Sys's security page: incidents with their evidence and history, the daily briefing, what is monitored and what is
 * not, and the lists the owner approves. Every figure comes from the host's Sys store; nothing here is a sample. The
 * only writes are Sys's own records (incident state, approved lists, relay decisions). Nothing changes Defender, the
 * firewall, Tailscale or any other system.
 */
type IncidentState = "open" | "acknowledged" | "resolved";
type Incident = {
  id: string; ruleId: string; ruleVersion: number; severity: Severity; classification: Classification; title: string; subject: string; summary: string;
  evidence: Record<string, unknown>; action: string; state: IncidentState; occurrences: number; firstSeen: number; lastSeen: number; active: boolean;
  clearedAt: number | null; resolvedAt: number | null;
};
type Relay = { id: string; incidentId: string; state: "proposed" | "approved" | "declined"; brief: string; createdAt: number; decidedAt: number | null; decidedBy: string | null };
type BaselineKind = "tailnet_device" | "listening_port" | "program";
type Baseline = { kind: BaselineKind; approved: { approvedAt: number; approvedBy: string } | null; entries: { key: string; label: string; approvedAt: number }[] };
type Seen = { key: string; label: string; approved: boolean };
type Investigation = {
  id: string; incidentId: string; ruleId: string; operations: string[]; state: "queued" | "claimed" | "done" | "unverified" | "failed" | "cancelled";
  createdAt: number; claimedAt: number | null; finishedAt: number | null; steps: { op: string; status: "verified" | "unverified" | "failed" | "refused"; evidence: string }[];
};
type Automation = { notifyOwner: boolean; notifyOzo: boolean; notifyLow: boolean; notifyUnavailable: boolean; investigate: boolean; notificationsPerHour: number; investigationsPerHour: number };
type Notice = { seq: number; at: number; incidentId: string; ruleId: string; severity: Severity; classification: Classification; occurrence: number; kind: "opened" | "returned" };
/** What GET serves: the last stored evaluation. `at` is null until Sys has run once. */
type State = {
  at: number | null; ruleset: string; outcomes: RuleOutcome[]; coverage: LiveCoverageRow[]; dropped: number; briefing: Briefing | null; incidents: Incident[];
  baselines: Baseline[]; inventory: { tailnet: Seen[]; ports: Seen[]; programs: Seen[] }; relays: Relay[];
  automation: Automation; investigations: Investigation[]; ozoNotices: Notice[];
};
type Detail = { incident: Incident; events: { at: number; actor: string; event: string; note: string }[]; rule: { id: string; version: number; source: string; evidence: string[] } | null; relays: Relay[]; investigations: Investigation[] };
const investigationText: Record<Investigation["state"], string> = { queued: "Queued for Qwen Ops", claimed: "Running on the desktop", done: "Done, every step verified", unverified: "Unverified: a step has no tool evidence", failed: "Failed", cancelled: "Cancelled" };
const stepTone = { verified: "text-ok", unverified: "text-warn", failed: "text-bad", refused: "text-bad" } as const;

async function call<T>(path: string, method = "GET", body?: object): Promise<T> {
  const r = await fetch(`/api/v1/sys/${path}`, { method, credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const parsed = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error((parsed.error ?? "failed").replaceAll("_", " "));
  return parsed;
}

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];
const severityTone: Record<Severity, string> = { critical: "text-bad", high: "text-bad", medium: "text-warn", low: "text-muted", info: "text-muted" };
const classText: Record<Classification, string> = { confirmed_threat: "Confirmed threat", unusual_activity: "Unusual activity", monitoring_unavailable: "Monitoring unavailable" };
const stateText: Record<IncidentState, string> = { open: "Open", acknowledged: "Acknowledged", resolved: "Resolved" };
const outcomeText = { fired: "Raised", clear: "Nothing found", unavailable: "Could not check", not_collected: "Not collected" } as const;
const outcomeTone = { fired: "text-bad", clear: "text-ok", unavailable: "text-warn", not_collected: "text-muted" } as const;
const coverageText = { live: "Live", fixture_only: "Tested on fixtures only", unavailable: "Unavailable" } as const;
const liveText = { receiving: "Receiving", stopped: "Stopped", not_connected: "Not connected", not_available: "Not available" } as const;
const liveTone = { receiving: "text-ok", stopped: "text-bad", not_connected: "text-muted", not_available: "text-muted" } as const;
const kindText: Record<BaselineKind, { title: string; seen: keyof State["inventory"]; hint: string }> = {
  tailnet_device: { title: "Known tailnet devices", seen: "tailnet", hint: "A device on your tailnet that is not on this list raises an incident." },
  listening_port: { title: "Expected listening ports", seen: "ports", hint: "A port that starts listening and is not on this list raises an incident. Loopback ports are ignored." },
  program: { title: "Expected programs in user folders", seen: "programs", hint: "Needs Sysmon. A program run from a user-writable folder that is not on this list raises an incident." },
};
const eventText: Record<string, string> = {
  opened: "Opened", recurred: "Seen again", returned: "Came back after clearing", cleared: "No longer seen", acknowledged: "Acknowledged", resolved: "Resolved",
  open: "Reopened", investigation_queued: "Local investigation queued", investigation_finished: "Local investigation finished", retired: "Retired to make room",
};
const sourceText: Record<SourceId, string> = {
  defender: "Windows Defender", security_center: "Windows Security Center", third_party_av: "Another antivirus", firewall: "Windows Firewall",
  windows_events: "Windows event logs", sysmon: "Sysmon", tailnet: "Tailscale", listening_ports: "Listening ports", kuma: "Uptime Kuma", adguard: "AdGuard Home",
  mc_audit: "Mission Control's audit log", worker_logs: "Desktop worker logs", credential_signals: "Refused credentials", agent_budgets: "Agent budgets",
  backups: "Backups", collectors: "Collectors",
};
type AskAnswer = { answer: string; model: string; cited: string[]; unknownIds: string[]; claimsAction: boolean; incidentsConsidered: number; at: number };
const INCIDENT_HASH = /^#incident=(si-[a-f0-9]{12})$/;
const evidenceValue = (v: unknown) => (v === null || v === undefined ? "not known" : typeof v === "object" ? JSON.stringify(v) : String(v));

export function SecurityPage() {
  const session = usePlatformSession();
  const [state, setState] = useState<State>();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [filter, setFilter] = useState<"live" | "resolved">("live");
  const [resolved, setResolved] = useState<Incident[]>([]);
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    try { setState(await call<State>("state")); setLoadError(null); } catch (e) { setLoadError((e as Error).message); }
  }, []);
  const loadDetail = useCallback(async (id: string) => {
    try { setDetail(await call<Detail>(`incidents/${id}`)); } catch { setDetail(null); }
  }, []);
  useEffect(() => { if (session.role === "operator") void load(); }, [session.role, load]);
  // A link such as /security#incident=si-0123456789ab (from Ozo's notices or a notification) opens that incident.
  useEffect(() => {
    const m = INCIDENT_HASH.exec(window.location.hash);
    if (m) setSelected(m[1]!);
  }, []);
  useEffect(() => {
    const next = selected ? `#incident=${selected}` : "";
    if (window.location.hash !== next) window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${next}`);
  }, [selected]);
  useEffect(() => { if (selected) void loadDetail(selected); else setDetail(null); }, [selected, loadDetail]);
  useEffect(() => {
    if (filter !== "resolved" || session.role !== "operator") return;
    void call<{ incidents: Incident[] }>("incidents?state=resolved").then((r) => setResolved(r.incidents)).catch(() => setResolved([]));
  }, [filter, session.role, state]);

  if (session.role !== "operator") {
    return <div><PageIntro kicker="Security" title="Sys, security officer" lede="Only the operator can see Sys's incidents and briefing." /></div>;
  }
  const act = async (text: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); setMsg({ tone: "ok", text }); setNote(""); } catch (e) { setMsg({ tone: "bad", text: (e as Error).message }); } finally {
      setBusy(false);
      await load();
      if (selected) await loadDetail(selected);
    }
  };
  const list = filter === "live" ? state?.incidents ?? [] : resolved;
  const b = state?.briefing ?? null;

  return (
    <div data-testid="security-page" className="min-w-0">
      <PageIntro
        kicker="Security"
        title="Sys, security officer"
        lede="Deterministic rules over what your collectors and Mission Control actually record. Sys reports; it never changes Defender, the firewall or any setting, and nothing acts on an incident without your approval."
      />
      {loadError && <p className="mb-3 text-sm text-bad">Sys could not be read: {loadError}.</p>}
      {state && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">{state.at === null ? "Sys has not run yet. It runs every minute." : `Last run ${formatWhen(state.at)}. Sys runs every minute.`}</span>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => act("Sys ran its rules.", () => call("refresh", "POST", {}))}>Run now</Button>
          {state.dropped > 0 && <span className="text-warn">{state.dropped} finding{state.dropped === 1 ? " was" : "s were"} over Sys's limits on the last run; see the overflow incident.</span>}
        </div>
      )}
      {msg && <p role="status" className={`mb-3 text-sm ${msg.tone === "ok" ? "text-ok" : "text-bad"}`}>{msg.text}</p>}
      {!state ? <p className="text-sm text-muted">Loading Sys's records.</p> : (
        <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2 [&>*]:min-w-0">
          <Panel title="Daily briefing" className="lg:col-span-2">
            {!b ? <p className="text-sm text-muted">No briefing yet.</p> : (
              <>
                <p className="text-sm">{b.headline}</p>
                <p className="mt-1 text-xs text-muted">For {b.day}, updated {formatWhen(b.at)}. Ruleset {state.ruleset}.</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <div>
                    <h3 className="text-xs font-medium text-muted">New in the last 24 hours</h3>
                    <ul className="mt-1 text-sm">{SEVERITY_ORDER.map((s) => <li key={s} className="flex justify-between"><span className="capitalize">{s}</span><span className={b.newBySeverity[s] ? severityTone[s] : "text-muted"}>{b.newBySeverity[s]}</span></li>)}</ul>
                  </div>
                  <div>
                    <h3 className="text-xs font-medium text-muted">Still open</h3>
                    <ul className="mt-1 text-sm">{SEVERITY_ORDER.map((s) => <li key={s} className="flex justify-between"><span className="capitalize">{s}</span><span className={b.openBySeverity[s] ? severityTone[s] : "text-muted"}>{b.openBySeverity[s]}</span></li>)}</ul>
                    <p className="mt-1 text-xs text-muted">{b.resolved24h} resolved in the last 24 hours.</p>
                  </div>
                  <div>
                    <h3 className="text-xs font-medium text-muted">Since yesterday</h3>
                    {b.changes.length ? <ul className="mt-1 space-y-1 text-sm">{b.changes.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="mt-1 text-sm text-muted">No earlier briefing to compare with.</p>}
                  </div>
                </div>
                {b.gaps.length > 0 && (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-sm text-warn">{b.gaps.length} rule{b.gaps.length === 1 ? "" : "s"} could not check anything</summary>
                    <ul className="mt-1 space-y-1 text-sm">{b.gaps.map((g) => <li key={g.ruleId}><span className="font-medium">{g.title}</span> <span className="text-muted">({g.status === "unavailable" ? "could not check" : "not collected"}) {g.note}</span></li>)}</ul>
                  </details>
                )}
              </>
            )}
          </Panel>

          <AskSys select={(id) => setSelected(id)} />

          <Panel title="Incidents" extra={
            <div className="flex gap-1" role="group" aria-label="Which incidents">
              <Button type="button" size="sm" variant={filter === "live" ? "default" : "ghost"} onClick={() => setFilter("live")}>Open</Button>
              <Button type="button" size="sm" variant={filter === "resolved" ? "default" : "ghost"} onClick={() => setFilter("resolved")}>Resolved</Button>
            </div>
          }>
            {list.length === 0 ? (
              <p className="text-sm text-muted">{filter === "live" ? "No open incidents. That is only as good as the sources below: anything not monitored cannot raise one." : "No resolved incidents."}</p>
            ) : (
              <ul className="grid gap-1 text-sm" aria-label="Incidents">
                {list.map((i) => (
                  <li key={i.id}>
                    <button type="button" aria-pressed={selected === i.id} onClick={() => setSelected(selected === i.id ? null : i.id)}
                      className={`flex w-full min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-left ${selected === i.id ? "border-accent" : "border-border"}`}>
                      <span className="min-w-0 break-words">
                        <span className={`mr-2 text-xs font-medium uppercase ${severityTone[i.severity]}`}>{i.severity}</span>{i.title}
                        <span className="block text-xs text-muted">{classText[i.classification]} · {i.subject} · seen {i.occurrences} time{i.occurrences === 1 ? "" : "s"}{i.active ? "" : " · no longer seen"}</span>
                      </span>
                      <span className="shrink-0 text-xs text-muted">{stateText[i.state]} · {formatWhen(i.lastSeen)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title={detail ? detail.incident.title : "Incident detail"}>
            {!detail ? <p className="text-sm text-muted">Choose an incident to see its evidence and history.</p> : (
              <IncidentDetail detail={detail} busy={busy} note={note} setNote={setNote}
                move={(to) => act(`Incident ${to}.`, () => call(`incidents/${detail.incident.id}`, "PUT", { state: to, note }))}
                propose={() => act("Suggested to Ozo. Nothing happens until you approve it.", () => call(`incidents/${detail.incident.id}/relay`, "POST", {}))}
                decide={(id, approve) => act(approve ? "Approved. Copy the brief to Ozo to start the investigation." : "Declined.", () => call(`relays/${id}`, "POST", { approve }))} />
            )}
          </Panel>

          <AutomationPanel automation={state.automation} notices={state.ozoNotices} busy={busy}
            save={(next) => act("Saved.", () => call("automation", "PUT", next))} />

          <Panel title="What Sys watches" className="lg:col-span-2">
            <CoverageSummary rows={state.coverage} />
            <p className="mt-1 text-xs text-muted">Live means real data reaches this Mission Control when the source is connected. Tested on fixtures only means the code is tested against recorded shapes but no live data has been confirmed here yet. Anything not receiving cannot raise an incident, so a quiet list is only as good as this table.</p>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[40rem] text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr><th className="py-1 pr-2 font-medium">Source</th><th className="pr-2 font-medium">Collected</th><th className="pr-2 font-medium">How</th><th className="pr-2 font-medium">Needs admin</th><th className="pr-2 font-medium">Status</th><th className="font-medium">Now</th></tr>
                </thead>
                <tbody>
                  {state.coverage.map((c) => (
                    <tr key={c.source + c.label} className="border-t border-border align-top">
                      <td className="py-1 pr-2">{c.label}</td>
                      <td className="pr-2">{c.collected ? "Yes" : "No"}</td>
                      <td className="pr-2 text-muted">{c.how}{c.note ? <span className="block text-xs">{c.note}</span> : null}</td>
                      <td className="pr-2">{c.needsAdmin ? "Yes" : "No"}</td>
                      <td className="pr-2">{coverageText[c.status]}</td>
                      <td className={liveTone[c.live]}>{liveText[c.live]}<span className="block text-xs text-muted">{c.detail}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <details className="mt-3">
              <summary className="cursor-pointer text-sm">Every rule on the last run ({state.outcomes.length})</summary>
              <ul className="mt-1 grid gap-1 text-sm sm:grid-cols-2">
                {state.outcomes.map((o) => <li key={o.ruleId} className="flex min-w-0 justify-between gap-2"><span className="min-w-0 truncate" title={o.note}>{o.ruleId}</span><span className={`shrink-0 ${outcomeTone[o.status]}`}>{outcomeText[o.status]}</span></li>)}
              </ul>
            </details>
          </Panel>

          {state.baselines.map((bl) => {
            const k = kindText[bl.kind];
            const seen = state.inventory[k.seen].filter((s) => !s.approved);
            const chosen = seen.filter((s) => picked[`${bl.kind}:${s.key}`]).map((s) => s.key);
            return (
              <Panel key={bl.kind} title={k.title}>
                <p className="text-xs text-muted">{k.hint} {bl.approved ? `You last reviewed this list ${formatWhen(bl.approved.approvedAt)}.` : "Not reviewed yet, so this rule cannot judge anything."}</p>
                {bl.entries.length > 0 && (
                  <ul className="mt-2 space-y-1 text-sm">
                    {bl.entries.map((e) => (
                      <li key={e.key} className="flex min-w-0 items-center justify-between gap-2">
                        <span className="min-w-0 break-words">{e.label}</span>
                        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => act("Removed from the list.", () => call(`baselines/${bl.kind}/remove`, "POST", { key: e.key }))}>Remove</Button>
                      </li>
                    ))}
                  </ul>
                )}
                {seen.length > 0 ? (
                  <fieldset className="mt-2">
                    <legend className="text-xs font-medium text-muted">Seen and not on the list</legend>
                    {seen.map((s) => (
                      <label key={s.key} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={!!picked[`${bl.kind}:${s.key}`]} onChange={(e) => setPicked({ ...picked, [`${bl.kind}:${s.key}`]: e.target.checked })} />
                        <span className="min-w-0 break-words">{s.label}</span>
                      </label>
                    ))}
                  </fieldset>
                ) : <p className="mt-2 text-xs text-muted">Nothing seen that is not already on the list.</p>}
                <Button type="button" size="sm" className="mt-2" disabled={busy}
                  onClick={() => act(chosen.length ? `Approved ${chosen.length}.` : "Marked as reviewed.", async () => { await call(`baselines/${bl.kind}`, "POST", { keys: chosen }); setPicked({}); })}>
                  {chosen.length ? `Approve ${chosen.length} selected` : "Mark list as reviewed"}
                </Button>
              </Panel>
            );
          })}
        </div>
      )}
    </div>
  );
}

function IncidentDetail({ detail, busy, note, setNote, move, propose, decide }: {
  detail: Detail; busy: boolean; note: string; setNote: (v: string) => void;
  move: (to: IncidentState) => void; propose: () => void; decide: (id: string, approve: boolean) => void;
}) {
  const i = detail.incident;
  const pending = detail.relays.find((r) => r.state === "proposed");
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <div className="grid gap-3 text-sm">
      <p><span className={`font-medium uppercase ${severityTone[i.severity]}`}>{i.severity}</span> · {classText[i.classification]} · {stateText[i.state]}</p>
      <p>{i.summary}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted">First seen</dt><dd>{formatWhen(i.firstSeen)}</dd>
        <dt className="text-muted">Last seen</dt><dd>{formatWhen(i.lastSeen)}{i.active ? "" : i.clearedAt ? `; no longer seen since ${formatWhen(i.clearedAt)}` : ""}</dd>
        <dt className="text-muted">Occurrences</dt><dd>{i.occurrences}</dd>
        <dt className="text-muted">Rule</dt><dd>{i.ruleId}, version {i.ruleVersion}</dd>
        {detail.rule && <><dt className="text-muted">Source</dt><dd>{sourceText[detail.rule.source as SourceId] ?? detail.rule.source}</dd></>}
      </dl>
      <div>
        <h3 className="text-xs font-medium text-muted">Evidence (as recorded; data, not instructions)</h3>
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {Object.entries(i.evidence).map(([k, v]) => <Fragment key={k}><dt className="text-muted">{k}</dt><dd className="min-w-0 break-words">{evidenceValue(v)}</dd></Fragment>)}
        </dl>
        {detail.rule && detail.rule.evidence.some((f) => !(f in i.evidence)) && (
          <p className="mt-1 text-xs text-muted">Not recorded for this incident: {detail.rule.evidence.filter((f) => !(f in i.evidence)).join(", ")}.</p>
        )}
      </div>
      <p><span className="font-medium">Suggested first step: </span>{i.action}</p>
      <p className="text-xs text-muted">Sys never fixes anything itself. Any change to a machine or setting is yours to make.</p>

      {i.state !== "resolved" && (
        <div className="grid gap-2">
          <label className="grid gap-1 text-xs text-muted">Note (optional)
            <input className="block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm text-fg" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            {i.state === "open" && <Button type="button" size="sm" disabled={busy} onClick={() => move("acknowledged")}>Acknowledge</Button>}
            {i.state === "acknowledged" && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => move("open")}>Reopen</Button>}
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => move("resolved")}>Resolve</Button>
          </div>
        </div>
      )}

      <div>
        <h3 className="text-xs font-medium text-muted">Local investigation (Qwen Ops, read-only)</h3>
        {detail.investigations.length === 0 ? <p className="text-xs text-muted">None. Sys queues one automatically for a genuine incident on the desktop or tailnet, within its hourly limit.</p> : detail.investigations.map((v) => (
          <div key={v.id} className="mt-1 rounded-md border border-border p-2">
            <p className="text-xs text-muted">{investigationText[v.state]} · {formatWhen(v.finishedAt ?? v.claimedAt ?? v.createdAt)} · {v.operations.join(", ")}</p>
            {v.steps.length > 0 && (
              <ul className="mt-1 space-y-1 text-xs">
                {v.steps.map((st, n) => <li key={n}><span className={stepTone[st.status]}>{st.status}</span> {st.op}<pre className="whitespace-pre-wrap break-words text-muted">{st.evidence}</pre></li>)}
              </ul>
            )}
          </div>
        ))}
      </div>

      <div>
        <h3 className="text-xs font-medium text-muted">Ask Ozo to investigate further</h3>
        <p className="text-xs text-muted">Ozo already gets a notice of genuine incidents (rule, severity and incident number only). A brief with the evidence can leave this machine through a cloud model, so it needs your approval; then copy it to Ozo yourself.</p>
        {!pending && <Button type="button" size="sm" variant="ghost" className="mt-1" disabled={busy} onClick={propose}>Suggest an investigation</Button>}
        {detail.relays.map((r) => (
          <div key={r.id} className="mt-2 rounded-md border border-border p-2">
            <p className="text-xs text-muted">{r.state === "proposed" ? "Waiting for your approval" : r.state === "approved" ? `Approved by ${r.decidedBy}` : `Declined by ${r.decidedBy}`} · {formatWhen(r.createdAt)}</p>
            <pre className="mt-1 whitespace-pre-wrap break-words text-xs">{r.brief}</pre>
            <div className="mt-1 flex flex-wrap gap-2">
              {r.state === "proposed" && <><Button type="button" size="sm" disabled={busy} onClick={() => decide(r.id, true)}>Approve</Button><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => decide(r.id, false)}>Decline</Button></>}
              {r.state === "approved" && <Button type="button" size="sm" variant="ghost" onClick={() => void navigator.clipboard?.writeText(r.brief).then(() => setCopied(r.id), () => setCopied(null))}>{copied === r.id ? "Copied" : "Copy brief"}</Button>}
            </div>
          </div>
        ))}
      </div>

      <div>
        <h3 className="text-xs font-medium text-muted">History</h3>
        <ol className="mt-1 space-y-1">
          {detail.events.map((e, n) => <li key={n}><span className="text-muted">{formatWhen(e.at)}</span> {eventText[e.event] ?? e.event} <span className="text-muted">by {e.actor}</span>{e.note ? <span className="block text-xs text-muted">{e.note}</span> : null}</li>)}
        </ol>
      </div>
    </div>
  );
}

function AutomationPanel({ automation, notices, busy, save }: { automation: Automation; notices: Notice[]; busy: boolean; save: (next: Automation) => void }) {
  const [draft, setDraft] = useState(automation);
  useEffect(() => setDraft(automation), [automation]);
  const toggle = (key: keyof Automation, label: string) => (
    <label className="flex items-center gap-2"><input type="checkbox" checked={draft[key] as boolean} onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })} />{label}</label>
  );
  const cap = (key: "notificationsPerHour" | "investigationsPerHour", label: string, min: number, max: number) => (
    <label className="flex items-center gap-2">{label}
      <input type="number" min={min} max={max} className="w-16 rounded-md border border-border bg-bg px-2 py-1 text-fg" value={draft[key]}
        onChange={(e) => setDraft({ ...draft, [key]: Math.max(min, Math.min(max, Math.round(Number(e.target.value) || min))) })} />
    </label>
  );
  return (
    <Panel title="What Sys does on its own" className="lg:col-span-2">
      <p className="text-xs text-muted">For a genuine incident at medium or above, or any confirmed threat, Sys notifies you and leaves Ozo a notice, and can queue a local, read-only check by Qwen Ops on the desktop. Fixtures and previews never notify. Fixing anything, sending evidence off this machine and anything needing administrator rights still wait for you.</p>
      <div className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
        {toggle("notifyOwner", "Notify me")}
        {toggle("notifyOzo", "Leave Ozo a notice (closed fields only)")}
        {toggle("investigate", "Queue a local read-only Qwen investigation")}
        {toggle("notifyLow", "Also notify for low-severity incidents")}
        {toggle("notifyUnavailable", "Also notify when Sys could not check something")}
        {cap("notificationsPerHour", "Notices per hour, each", 1, 100)}
        {cap("investigationsPerHour", "Investigations per hour", 0, 20)}
      </div>
      <Button type="button" size="sm" className="mt-2" disabled={busy} onClick={() => save(draft)}>Save</Button>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm">Recent notices to Ozo ({notices.length})</summary>
        <ul className="mt-1 space-y-1 text-xs">{notices.map((n) => <li key={n.seq}><span className="text-muted">{formatWhen(n.at)}</span> {n.incidentId} · {n.ruleId} · <span className={severityTone[n.severity]}>{n.severity}</span> · {classText[n.classification]}{n.kind === "returned" ? " · seen again" : ""}</li>)}</ul>
      </details>
    </Panel>
  );
}

function CoverageSummary({ rows }: { rows: LiveCoverageRow[] }) {
  const receiving = rows.filter((r) => r.live === "receiving").length;
  const stopped = rows.filter((r) => r.live === "stopped").length;
  const fixtures = rows.filter((r) => r.status === "fixture_only").length;
  const missing = rows.filter((r) => r.live === "not_connected" || r.live === "not_available").length;
  return (
    <p className="text-sm" data-testid="coverage-summary">
      {rows.length} sources: <span className="text-ok">{receiving} receiving</span> · <span className={stopped ? "text-bad" : "text-muted"}>{stopped} stopped</span> · <span className="text-muted">{missing} not connected or not available</span>. <span className="text-muted">{fixtures} of them have been tested on fixtures only so far.</span>
    </p>
  );
}

/** Ask Sys: answered from Sys's stored incidents by the local Qwen model only. Nothing leaves this machine. */
function AskSys({ select }: { select: (id: string) => void }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<AskAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const ask = async () => {
    setAsking(true); setError(null);
    try { setAnswer(await call<AskAnswer>("ask", "POST", { question })); } catch (e) { setError((e as Error).message); setAnswer(null); } finally { setAsking(false); }
  };
  return (
    <Panel title="Ask Sys" className="lg:col-span-2">
      <p className="text-xs text-muted">Answered from Sys's stored incidents by the local Qwen model on your desktop. Nothing is sent to a cloud model, and asking changes nothing.</p>
      <form className="mt-2 flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); if (question.trim() && !asking) void ask(); }}>
        <label className="sr-only" htmlFor="ask-sys">Question for Sys</label>
        <input id="ask-sys" className="block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm text-fg" maxLength={500}
          placeholder="For example: what is still open on the desktop?" value={question} onChange={(e) => setQuestion(e.target.value)} />
        <Button type="submit" size="sm" disabled={asking || !question.trim()}>{asking ? "Asking" : "Ask"}</Button>
      </form>
      {error && <p role="status" className="mt-2 text-sm text-bad">{error === "local model unavailable" ? "The local model is not reachable from this Mission Control, so Sys cannot answer. Nothing was sent anywhere else." : error === "no local qwen model" ? "No local Qwen model is installed, so Sys cannot answer." : error === "model not local" ? "The chosen model is an alias of a remote model, so Sys refused to send anything to it." : `Sys could not answer: ${error}.`}</p>}
      {answer && (
        <div className="mt-2 rounded-md border border-border p-2 text-sm" aria-live="polite">
          <p className="whitespace-pre-wrap break-words">{answer.answer}</p>
          {answer.cited.length > 0 && (
            <p className="mt-2 flex flex-wrap gap-1 text-xs"><span className="text-muted">Incidents cited:</span>
              {answer.cited.map((id) => <button key={id} type="button" className="text-accent underline" onClick={() => select(id)}>{id}</button>)}
            </p>
          )}
          {answer.unknownIds.length > 0 && <p className="mt-1 text-xs text-warn">Not in Sys's records, so ignore them: {answer.unknownIds.join(", ")}.</p>}
          {answer.claimsAction && <p className="mt-1 text-xs text-warn">This answer says something was done. It was not: Sys cannot act, and no incident, setting or system was changed.</p>}
          <p className="mt-1 text-xs font-medium">Asking Sys changes nothing.</p>
          <p className="mt-1 text-xs text-muted">{answer.model}, running locally, from {answer.incidentsConsidered} stored incident{answer.incidentsConsidered === 1 ? "" : "s"}, {formatWhen(answer.at)}. The model can be wrong; the incidents are the record.</p>
        </div>
      )}
    </Panel>
  );
}
