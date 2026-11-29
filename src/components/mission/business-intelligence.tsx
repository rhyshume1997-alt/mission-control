import { useCallback, useEffect, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";

type Adapter = { id: string; label: string; api: string; auth: string; scopes: string[]; feeds: string[]; read: { method: string; url: string; note: string } };
type LiveStatus = { adapter: string; label: string; secretKind: string; permissions: string[]; requestCap: number; secretPresent: boolean; secretProblem: string | null; connected: boolean; config: unknown; approved: boolean; lastRefreshAt: number | null; lastStatus: string; confirmation: string };
type Workspace = { id: string; name: string; integrations: { adapter: string; enabled: boolean; scopes: string[] }[]; live: LiveStatus[] };
type Audit = { at: number; workspace: string; adapter: string; actor: string; action: string; outcome: string; detail: string };
type State = { liveFlag: boolean; network: string; forbiddenActions: string[]; adapters: Adapter[]; workspaces: Workspace[]; audit: Audit[] };
type Feed = { source: "fixture" | "live"; asOf: number; rows: Record<string, string | number | boolean | null>[] };
type Data = { feeds: Record<string, Feed>; unavailable: string[]; summary: { figures: { label: string; value: string; basis: string }[]; notes: string[] }; label: string };

async function call<T = Record<string, unknown>>(path: string, method = "GET", body?: object): Promise<T> {
  const response = await fetch(`/api/v1/business/${path}`, { method, credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const parsed = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw Object.assign(new Error(parsed.error ?? "failed"), { body: parsed });
  return parsed;
}
const field = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";
const sections: { kind: string; title: string; filter?: (r: Feed["rows"][number]) => boolean }[] = [
  { kind: "repositories", title: "Repositories and pull requests" },
  { kind: "ci", title: "CI summaries" },
  { kind: "deployments", title: "CI and deployment health" },
  { kind: "services", title: "Supabase project health" },
  { kind: "uptime", title: "Website availability" },
  { kind: "automations", title: "Automation execution history" },
  { kind: "automations", title: "Failed workflow monitor", filter: (r) => r.status === "failed" },
  { kind: "tasks", title: "Business task queue" },
  { kind: "deadlines", title: "Project deadlines" },
  { kind: "revenue", title: "Revenue tracking" },
  { kind: "clients", title: "Client project progress" },
  { kind: "pipeline", title: "Sales pipeline" },
];
const cell = (key: string, v: string | number | boolean | null) => (key === "due" && typeof v === "number" ? new Date(v).toLocaleDateString() : v === null ? "none" : String(v));

const examples: Record<string, string> = {
  github: '{"repositories":["owner/name"]}', vercel: "{}", uptime: '{"sites":["https://example.com"]}', n8n: '{"baseUrl":"https://n8n.example.com"}',
  public_web: '{"hosts":["example.com"]}', supabase: "{}", google_workspace: '{"calendarIds":["primary"],"includeTitles":false}', microsoft_365: '{"includeTitles":false}',
};
const liveOrder = ["github", "vercel", "uptime", "n8n", "supabase", "google_workspace", "microsoft_365", "public_web"];

function LivePanel({ ws, name, state, busy, act }: { ws: string; name: string; state: State; busy: boolean; act: (text: string, fn: () => Promise<unknown>) => Promise<void> }) {
  const mine = state.workspaces.find((w) => w.id === ws);
  const [configs, setConfigs] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<Record<string, string>>({});
  if (!mine) return null;
  return (
    <Panel title={`${name}: live read-only connections`}>
      <p className="text-sm text-muted">
        {state.liveFlag ? "The host live switch is on." : "The host live switch (MC_BUSINESS_LIVE) is off, so nothing can connect."} Credentials are files you place on the host, readable only by the service user, named <code>{ws}.&lt;integration&gt;</code>. They are never typed here, stored in the database, logged or shown. Only GET reads (and the vendor's token refresh) are ever made, within the scopes you enabled above, at most once a minute per integration, each recorded in the audit trail.
      </p>
      <ul className="mt-3 grid gap-2 lg:grid-cols-2">
        {liveOrder.map((id) => {
          const l = mine.live.find((x) => x.adapter === id);
          const enabled = mine.integrations.find((x) => x.adapter === id)?.enabled === true;
          if (!l) return null;
          return (
            <li key={id} className="min-w-0 rounded-md border border-border p-3 text-sm" aria-label={`${l.label} live connection`}>
              <p className="font-medium">{l.label} <span className="text-xs text-subtle">{l.approved ? "approved, read-only" : l.connected ? "connected, not approved" : "not connected"}</span></p>
              <p className="text-xs text-subtle">Credential: {l.secretKind === "none" ? "none needed" : l.secretPresent ? "file present" : `missing or unusable (${(l.secretProblem ?? "").replaceAll("_", " ")})`}. Least privilege: {l.permissions.join("; ")}.</p>
              {l.lastRefreshAt ? <p className="text-xs text-muted">Last refresh {new Date(l.lastRefreshAt).toLocaleString()}: {l.lastStatus || "n/a"}</p> : null}
              {!enabled ? <p className="mt-1 text-xs text-warn">Enable the integration and choose its read scopes above first.</p> : null}
              {!l.connected ? (
                <div className="mt-2 grid gap-2">
                  <label className="grid gap-1 text-xs">Settings for {l.label} (JSON)<textarea className={field} rows={2} value={configs[id] ?? examples[id]} onChange={(e) => setConfigs({ ...configs, [id]: e.target.value })} aria-label={`${l.label} settings`} /></label>
                  <Button disabled={busy || !enabled || !state.liveFlag} onClick={() => void act(`${l.label} connected. Approve it to allow reads.`, () => call(`workspaces/${ws}/live/${id}/connect`, "POST", { config: JSON.parse(configs[id] ?? examples[id]!) }))}>Connect</Button>
                </div>
              ) : (
                <div className="mt-2 grid gap-2">
                  {!l.approved ? (
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="grid min-w-0 gap-1 text-xs">Type {l.confirmation} to approve<input className={field} value={confirm[id] ?? ""} onChange={(e) => setConfirm({ ...confirm, [id]: e.target.value })} aria-label={`${l.label} approval phrase`} /></label>
                      <Button disabled={busy || confirm[id] !== l.confirmation} onClick={() => void act(`${l.label} approved for read-only use.`, () => call(`workspaces/${ws}/live/${id}/approve`, "POST", { confirm: confirm[id] }))}>Approve</Button>
                    </div>
                  ) : id === "public_web" ? <p className="text-xs text-muted">Read on demand by audit and research workflows, only on the hostnames listed. Nothing is refreshed on a schedule.</p> : <Button disabled={busy} onClick={() => void act(`${l.label} refreshed.`, () => call(`workspaces/${ws}/live/${id}/refresh`, "POST", {}))}>Refresh now</Button>}
                  <Button variant="ghost" disabled={busy} onClick={() => void act(`${l.label} disconnected and its stored snapshots removed.`, () => call(`workspaces/${ws}/live/${id}/disconnect`, "POST", {}))}>Disconnect</Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

export function BusinessIntelligence({ workspace, workspaceName }: { workspace: string; workspaceName: string }) {
  const session = usePlatformSession();
  const allowed = session.role === "operator" && moduleVisible("business", session.modules);
  const [state, setState] = useState<State>();
  const [data, setData] = useState<Data>();
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState("");
  const [kind, setKind] = useState("clients");
  const [confirm, setConfirm] = useState("");
  const [decision, setDecision] = useState("");

  const load = useCallback(async () => {
    try {
      const [s, d] = await Promise.all([call<State>("state"), call<Data>(`workspaces/${workspace}/data`)]);
      setState(s);
      setData(d);
    } catch { setState(undefined); }
  }, [workspace]);
  useEffect(() => { if (allowed) void load(); }, [allowed, load]);
  if (!allowed || !state) return null;

  const mine = state.workspaces.find((w) => w.id === workspace);
  if (!mine) return null;
  const act = async (text: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); setMessage({ tone: "ok", text }); } catch (e) { const b = (e as { body?: { error?: string; plan?: unknown } }).body; setMessage({ tone: "bad", text: b?.error?.replaceAll("_", " ") ?? "failed" }); }
    finally { setBusy(false); await load(); }
  };
  const toggle = (a: Adapter, scope: string, on: boolean) => {
    const current = mine.integrations.find((i) => i.adapter === a.id)?.scopes ?? [];
    const scopes = on ? [...current, scope] : current.filter((s) => s !== scope);
    void act(`${a.label} ${scopes.length ? "scopes updated" : "disabled"}.`, () => call(`workspaces/${workspace}/integrations/${a.id}`, "PUT", { enabled: scopes.length > 0, scopes }));
  };
  const ownAudit = state.audit.filter((a) => a.workspace === workspace);
  return (
    <div className="mt-3 grid min-w-0 grid-cols-1 gap-3 [&>*]:min-w-0" data-testid="business-intelligence">
      <Panel title={`${workspaceName}: integrations`}>
        <p className="text-sm text-muted">{state.network} Enabling an integration shows its labelled <b>fixture</b> feed for this workspace only. Enabling alone never connects an account and never performs an action; live reads need the separate connection below.</p>
        <ul className="mt-3 grid gap-2 lg:grid-cols-2">
          {state.adapters.map((a) => {
            const i = mine.integrations.find((x) => x.adapter === a.id);
            return (
              <li key={a.id} className="min-w-0 rounded-md border border-border p-3 text-sm">
                <p className="font-medium">{a.label} <span className="text-xs text-subtle">{i?.enabled ? "fixture feed on" : "off"}</span></p>
                <p className="text-xs text-subtle">{a.api} · {a.auth}</p>
                <fieldset className="mt-2 grid gap-1">
                  <legend className="text-xs text-muted">Read scopes</legend>
                  {a.scopes.map((s) => (
                    <label key={s} className="flex items-center gap-2 text-xs"><input type="checkbox" disabled={busy} checked={i?.scopes.includes(s) ?? false} onChange={(e) => toggle(a, s, e.target.checked)} aria-label={`${a.label} ${s.replaceAll("_", " ")}`} />{s.replaceAll("_", " ")}</label>
                  ))}
                </fieldset>
                <Button className="mt-2" disabled={busy} onClick={() => void act(`${a.label} read planned. Nothing was sent.`, () => call(`workspaces/${workspace}/actions`, "POST", { adapter: a.id, action: "read" }))}>Plan a read</Button>
              </li>
            );
          })}
        </ul>
        <p className="mt-3 text-xs text-subtle">Never permitted here: {state.forbiddenActions.map((x) => x.replaceAll("_", " ")).join(", ")}.</p>
        {message ? <p role="status" className={`mt-2 text-sm ${message.tone === "ok" ? "text-ok" : "text-bad"}`}>{message.text}</p> : null}
      </Panel>
      <LivePanel ws={workspace} name={workspaceName} state={state} busy={busy} act={act} />
      {data ? (
        <Panel title={`${workspaceName}: business interfaces`}>
          <p className="text-sm text-muted">{data.label}</p>
          <div className="mt-3 rounded-md border border-border p-3 text-sm" aria-label="Performance summary" role="region">
            <p className="font-medium">Performance summary</p>
            <ul className="mt-1 grid gap-x-8 gap-y-1 sm:grid-cols-2">{data.summary.figures.map((f) => <li key={f.label} className="flex justify-between gap-2"><span>{f.label}</span><span>{f.value}{f.basis === "fixture" ? " (fixture)" : f.basis === "live" ? " (live)" : ""}</span></li>)}</ul>
            {data.summary.notes.length ? <ul className="mt-2 list-disc pl-5 text-xs text-subtle">{data.summary.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
          </div>
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            {sections.map((sec) => {
              const feed = data.feeds[sec.kind];
              const rows = feed ? feed.rows.filter(sec.filter ?? (() => true)) : [];
              return (
                <section key={sec.title} aria-label={sec.title} className="min-w-0 rounded-md border border-border p-3 text-sm">
                  <h3 className="font-medium">{sec.title}</h3>
                  {!feed ? <p className="text-xs text-muted">Unavailable. No enabled integration supplies this for {workspaceName}.</p>
                    : rows.length === 0 ? <p className="text-xs text-muted">Nothing to show in the fixture feed.</p> : (
                      <div className="mt-1 overflow-x-auto">
                        <table className="w-full min-w-[16rem] text-left text-xs">
                          <thead><tr className="text-subtle">{Object.keys(rows[0]!).map((k) => <th key={k} className="pr-2 font-normal">{k.replace(/([A-Z])/g, " $1").toLowerCase()}</th>)}</tr></thead>
                          <tbody>{rows.map((r, n) => <tr key={n} className="border-t border-border">{Object.entries(r).map(([k, v]) => <td key={k} className="py-1 pr-2 break-words">{cell(k, v)}</td>)}</tr>)}</tbody>
                        </table>
                        <p className="mt-1 text-xs text-subtle">{feed.source === "live" ? "Live, read-only" : "Fixture"} · as of {new Date(feed.asOf).toLocaleString()}</p>
                      </div>
                    )}
                </section>
              );
            })}
          </div>
        </Panel>
      ) : null}
      <Panel title="Keep workspaces separate">
        <p className="text-sm text-muted">Credentials never move between workspaces. Client or financial data moves only if you type the exact confirmation. This check moves nothing; it records the decision.</p>
        <form className="mt-2 grid gap-2 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void act("Decision recorded.", async () => { try { const r = await call<{ reason: string }>("transfer", "POST", { kind, from: workspace, to, confirm: confirm || undefined }); setDecision(r.reason); } catch (err) { setDecision(((err as { body?: { reason?: string } }).body?.reason) ?? "Refused."); } }); }}>
          <label className="grid gap-1 text-xs">Kind of data<select className={field} value={kind} onChange={(e) => setKind(e.target.value)}>{["clients", "revenue", "pipeline", "tasks", "credentials"].map((k) => <option key={k}>{k}</option>)}</select></label>
          <label className="grid gap-1 text-xs">Destination workspace<select className={field} required value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose</option>{state.workspaces.filter((w) => w.id !== workspace).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
          <label className="grid gap-1 text-xs">Typed confirmation<input className={field} value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
          <Button type="submit" disabled={busy || !to}>Check transfer</Button>
        </form>
        {decision ? <p className="mt-2 text-sm" role="status">{decision}</p> : null}
      </Panel>
      <Panel title="Audit trail of external actions">
        {ownAudit.length === 0 ? <p className="text-sm text-muted">Nothing recorded for this workspace yet.</p> : (
          <ul className="grid gap-1 text-xs">{ownAudit.slice(0, 30).map((a, n) => <li key={n} className="break-words"><span className="text-subtle">{new Date(a.at).toLocaleString()}</span> · {a.adapter} · {a.action} · <b>{a.outcome}</b>{a.detail ? ` · ${a.detail}` : ""}</li>)}</ul>
        )}
      </Panel>
    </div>
  );
}
