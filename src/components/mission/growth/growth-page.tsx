import { useCallback, useEffect, useState } from "react";
import { FieldError, PageIntro, Panel, formatWhen } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";

type Counts = Record<string, number>;
type Business = { id: string; name: string; counts: Counts };
type Enquiry = { id: string; name: string; email: string; business: string; website: string; message: string; budgetBand: string; serviceInterest: string; urgency: string; fitScore: number; fitBand: string; fitReasons: string[]; synthetic: boolean; status: string; followUpOn: string | null; clientId: string | null; notes: string; receivedAt: number };
type Client = { id: string; name: string; website: string; notes: string; archived: boolean };
type Summary = { toolVersion: string; formFactor: string; finalUrl: string; fetchedAt: string; scores: { performance: number | null; accessibility: number | null; seo: number | null; bestPractices: number | null }; metrics: Record<string, number | null>; failing: { id: string; title: string; category: string; score: number | null; displayValue?: string }[]; warnings: string[] };
type Audit = { id: string; state: string; requestedAt: number; finishedAt: number | null; summary: Summary | null; failure: string | null };
type Uptime = { link: "not_linked" | "source_unavailable" | "monitor_not_found" | "current"; state: string | null; uptime24: number | null; lastBeatAt: number | null; reason: string };
type Site = { id: string; label: string; url: string; clientId: string | null; kumaMonitor: string; uptime: Uptime | null; latest: Audit | null; activeState: string | null };
type ResearchItem = { id: string; kind: string; subject: string; taskId: string; requestedAt: number; task: { state: string; note: string; providerId: string; output: string | null; locality: string | null } | null };
type ResearchOptions = { gateOpen: boolean; stopped: boolean; agents: { id: string; name: string; templateId: string }[]; templates: Record<string, string> };
type Credential = { id: string; kind: string; name: string; createdAt: number; revokedAt: number | null; lastUsed: number | null };

const statuses: [string, string][] = [["new", "New"], ["contacted", "Contacted"], ["qualified", "Qualified"], ["proposal", "Proposal"], ["won", "Won"], ["lost", "Lost"], ["not_a_fit", "Not a fit"]];
const budget: Record<string, string> = { "under-500": "Under £500", "500-1500": "£500 to £1,500", "1500-5000": "£1,500 to £5,000", "5000-plus": "£5,000 or more", "not-sure": "Not sure", unspecified: "Not given" };
const service: Record<string, string> = { "new-website": "New website", "website-fixes": "Website fixes", "online-shop": "Online shop", seo: "SEO", advertising: "Advertising", automation: "Automation", branding: "Branding", "general-enquiry": "General enquiry" };
const field = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";

async function call<T = Record<string, unknown>>(path: string, method = "GET", body?: object): Promise<T> {
  const response = await fetch(`/api/v1/growth/${path}`, { method, credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const parsed = (await response.json().catch(() => ({}))) as T & { error?: string; reason?: string };
  if (!response.ok) throw new Error(parsed.reason ?? messages[parsed.error ?? ""] ?? "That did not work. Try again.");
  return parsed;
}
const messages: Record<string, string> = {
  module_disabled: "The Business module is switched off in Settings.", already_queued: "An audit for that site is already waiting or running.", queue_full: "Five audits are already waiting. Let some finish first.",
  exists: "That site is already listed.", too_many_sites: "This business has reached its site limit.", invalid: "Check the details and try again.", preview: "This is a preview session, so nothing can be changed.",
};

export function GrowthPage() {
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [ws, setWs] = useState("");
  const [tab, setTab] = useState<"enquiries" | "sites" | "reports" | "research" | "clients" | "setup">("enquiries");
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const reload = useCallback(async () => {
    try {
      const o = await call<{ businesses: Business[]; notes: string[] }>("overview");
      setBusinesses(o.businesses); setNotes(o.notes);
      setWs((current) => current || o.businesses[0]?.id || "");
    } catch { setError("Digital Growth Studio is not available for this session."); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  const business = businesses.find((b) => b.id === ws);
  return (
    <div>
      <PageIntro kicker="Digital Growth Studio" title="Enquiries, sites and audits" lede="Website enquiries from n8n, site audits and monitoring for your web design clients. Nothing on this page sends anything to anyone." />
      <FieldError>{error}</FieldError>
      {notes.map((n) => <p key={n} className="mb-2 text-sm text-muted">{n}</p>)}
      <div className="mb-4 flex gap-2 overflow-auto" role="tablist" aria-label="Business">
        {businesses.map((b) => (
          <button key={b.id} type="button" role="tab" aria-selected={b.id === ws} onClick={() => setWs(b.id)}
            className={b.id === ws ? "h-11 shrink-0 rounded-full bg-accent-fill px-4 text-sm text-accent-fg" : "h-11 shrink-0 rounded-full border border-border px-4 text-sm text-muted"}>
            {b.name}{b.counts.new ? ` (${b.counts.new} new)` : ""}
          </button>
        ))}
      </div>
      {business ? (
        <>
          <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Section">
            {([["enquiries", "Enquiries"], ["sites", "Sites and audits"], ["reports", "Monthly report"], ["research", "Research"], ["clients", "Clients"], ["setup", "Connections"]] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={tab === id ? "h-10 rounded-md bg-nav-active px-3 text-sm font-medium" : "h-10 rounded-md px-3 text-sm text-muted hover:text-fg"}>{label}</button>
            ))}
          </div>
          {tab === "enquiries" ? <Enquiries ws={ws} onChange={reload} /> : null}
          {tab === "sites" ? <Sites ws={ws} /> : null}
          {tab === "reports" ? <Reports ws={ws} /> : null}
          {tab === "research" ? <Research ws={ws} /> : null}
          {tab === "clients" ? <Clients ws={ws} /> : null}
          {tab === "setup" ? <Setup ws={ws} /> : null}
        </>
      ) : error ? null : <p className="text-sm text-muted">Loading.</p>}
    </div>
  );
}

function Enquiries({ ws, onChange }: { ws: string; onChange: () => Promise<void> }) {
  const [filter, setFilter] = useState("");
  const [due, setDue] = useState(false);
  const [items, setItems] = useState<Enquiry[]>([]);
  const [counts, setCounts] = useState<Counts>({});
  const [clients, setClients] = useState<Client[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams(); if (filter) q.set("status", filter); if (due) q.set("due", "1");
      const [e, c] = await Promise.all([call<{ enquiries: Enquiry[]; counts: Counts }>(`w/${ws}/enquiries?${q}`), call<{ clients: Client[] }>(`w/${ws}/clients`)]);
      setItems(e.enquiries); setCounts(e.counts); setClients(c.clients); setError(null);
    } catch (e) { setError((e as Error).message); }
  }, [ws, filter, due]);
  useEffect(() => { void load(); }, [load]);
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2" aria-label="Filter enquiries">
        <Button variant={filter === "" && !due ? "default" : "ghost"} onClick={() => { setFilter(""); setDue(false); }}>All</Button>
        {statuses.map(([id, label]) => <Button key={id} variant={filter === id ? "default" : "ghost"} onClick={() => { setFilter(id); setDue(false); }}>{label} ({counts[id] ?? 0})</Button>)}
        <Button variant={due ? "default" : "ghost"} onClick={() => { setDue(!due); setFilter(""); }}>Follow-ups due ({counts.followUpsDue ?? 0})</Button>
      </div>
      <FieldError>{error}</FieldError>
      {items.length === 0 ? <Panel title="No enquiries here"><p className="text-sm text-muted">Enquiries arrive from the n8n enquiry workflow once a connection is set up under Connections. Nothing is invented: this list stays empty until a real one arrives.</p></Panel> : null}
      {items.map((e) => <EnquiryCard key={e.id} ws={ws} e={e} clients={clients} done={async () => { await load(); await onChange(); }} />)}
    </div>
  );
}

function EnquiryCard({ ws, e, clients, done }: { ws: string; e: Enquiry; clients: Client[]; done: () => Promise<void> }) {
  const [status, setStatus] = useState(e.status);
  const [follow, setFollow] = useState(e.followUpOn ?? "");
  const [client, setClient] = useState(e.clientId ?? "");
  const [notes, setNotes] = useState(e.notes);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const run = async (fn: () => Promise<unknown>) => { try { await fn(); setError(null); await done(); } catch (x) { setError((x as Error).message); } };
  return (
    <Panel title={`${e.name}${e.business ? `, ${e.business}` : ""}`} extra={<span className="text-xs text-subtle">{formatWhen(e.receivedAt)}</span>}>
      <p className="text-xs text-subtle">
        {e.synthetic ? <span className="mr-2 rounded bg-surface-2 px-1.5 py-0.5 text-warn">Synthetic test enquiry</span> : null}
        {service[e.serviceInterest] ?? e.serviceInterest} · {budget[e.budgetBand] ?? e.budgetBand} · urgency {e.urgency} · fit {e.fitBand} ({e.fitScore})
      </p>
      <p className="mt-2 whitespace-pre-wrap text-sm">{e.message}</p>
      <p className="mt-2 text-xs text-muted">{e.email}{e.website ? ` · ${e.website}` : ""}</p>
      <details className="mt-1 text-xs text-muted"><summary>Why this fit score</summary><ul className="mt-1 list-disc pl-5">{e.fitReasons.map((r) => <li key={r}>{r}</li>)}</ul></details>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <label className="grid gap-1 text-xs">Status<select className={field} value={status} onChange={(x) => setStatus(x.target.value)}>{statuses.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label className="grid gap-1 text-xs">Follow up on<input type="date" className={field} value={follow} onChange={(x) => setFollow(x.target.value)} /></label>
        <label className="grid gap-1 text-xs">Client<select className={field} value={client} onChange={(x) => setClient(x.target.value)}><option value="">Not linked</option>{clients.filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      </div>
      <label className="mt-2 grid gap-1 text-xs">Notes<textarea className={field} rows={2} maxLength={2000} value={notes} onChange={(x) => setNotes(x.target.value)} /></label>
      <FieldError>{error}</FieldError>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button onClick={() => void run(() => call(`w/${ws}/enquiries/${e.id}`, "PUT", { status, followUpOn: follow || null, clientId: client || null, notes }))}>Save</Button>
        {confirm ? <Button variant="ghost" onClick={() => void run(() => call(`w/${ws}/enquiries/${e.id}/delete`, "POST", {}))}>Confirm: delete for good</Button> : <Button variant="ghost" onClick={() => setConfirm(true)}>Delete</Button>}
      </div>
    </Panel>
  );
}

const scoreClass = (n: number | null) => (n === null ? "text-subtle" : n >= 90 ? "text-ok" : n >= 50 ? "text-warn" : "text-bad");
function Scores({ s }: { s: Summary }) {
  const items: [string, number | null][] = [["Performance", s.scores.performance], ["Accessibility", s.scores.accessibility], ["SEO", s.scores.seo], ["Best practice", s.scores.bestPractices]];
  return <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">{items.map(([k, v]) => <div key={k}><dt className="text-xs text-subtle">{k}</dt><dd className={`font-mono text-lg ${scoreClass(v)}`}>{v === null ? "none" : v}</dd></div>)}</dl>;
}

function Sites({ ws }: { ws: string }) {
  const [sites, setSites] = useState<Site[]>([]);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [kuma, setKuma] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [history, setHistory] = useState<Audit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => { try { setSites((await call<{ sites: Site[] }>(`w/${ws}/sites`)).sites); } catch (e) { setError((e as Error).message); } }, [ws]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 15000); return () => clearInterval(t); }, [load]);
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); setError(null); await load(); } catch (e) { setError((e as Error).message); } };
  return (
    <div className="grid gap-3">
      <Panel title="Add a site">
        <p className="text-sm text-muted">Public sites only. Audits are queued and run one at a time on the desktop by the audit runner (see Connections). They are not run on this server.</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_2fr_1fr_auto]">
          <label className="grid gap-1 text-xs">Name<input className={field} value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} /></label>
          <label className="grid gap-1 text-xs">Address<input className={field} value={url} maxLength={200} placeholder="example.com" onChange={(e) => setUrl(e.target.value)} /></label>
          <label className="grid gap-1 text-xs">Uptime Kuma monitor (optional)<input className={field} value={kuma} maxLength={80} placeholder="monitor name or number" onChange={(e) => setKuma(e.target.value)} /></label>
          <div className="flex items-end"><Button disabled={label.trim().length < 2 || url.trim().length < 4} onClick={() => void act(async () => { await call(`w/${ws}/sites`, "POST", { label, url, kumaMonitor: kuma }); setLabel(""); setUrl(""); setKuma(""); })}>Add site</Button></div>
        </div>
        <FieldError>{error}</FieldError>
      </Panel>
      {sites.length === 0 ? <p className="text-sm text-muted">No sites yet.</p> : null}
      {sites.map((s) => (
        <Panel key={s.id} title={s.label} extra={<span className="text-xs text-subtle">{s.url}</span>}>
          {s.latest?.summary ? <><Scores s={s.latest.summary} /><p className="mt-1 text-xs text-muted">Audited {s.latest.finishedAt ? formatWhen(s.latest.finishedAt) : ""} with Lighthouse {s.latest.summary.toolVersion}, {s.latest.summary.formFactor}.</p></> : <p className="text-sm text-muted">Not audited yet.</p>}
          <p className={`mt-1 text-sm ${s.uptime?.link === "current" ? (s.uptime.state === "online" ? "text-ok" : "text-bad") : "text-muted"}`} data-testid="uptime">{s.uptime?.link === "current" ? `Uptime Kuma: ${s.uptime.state}${s.uptime.uptime24 === null ? "" : `, ${Math.round(s.uptime.uptime24 * 10000) / 100}% over 24 hours`}.` : `Uptime: ${s.uptime?.reason ?? "not available."}`}</p>
          {s.activeState ? <p className="mt-1 text-xs text-warn">Audit {s.activeState === "queued" ? "waiting for the runner" : "running"}.</p> : null}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button disabled={s.activeState !== null} onClick={() => void act(() => call(`w/${ws}/sites/${s.id}/audit`, "POST", {}))}>Run audit</Button>
            <Button variant="ghost" onClick={async () => { if (open === s.id) { setOpen(null); return; } setOpen(s.id); try { setHistory((await call<{ audits: Audit[] }>(`w/${ws}/sites/${s.id}/audits`)).audits); } catch (e) { setError((e as Error).message); } }}>{open === s.id ? "Hide history" : "History"}</Button>
            <Button variant="ghost" onClick={() => void act(() => call(`w/${ws}/sites/${s.id}/archive`, "POST", {}))}>Remove</Button>
          </div>
          {open === s.id ? (
            <ul className="mt-3 grid gap-2 text-sm">
              {history.map((a) => (
                <li key={a.id} className="rounded-md border border-border p-2">
                  <p className="text-xs text-subtle">{formatWhen(a.requestedAt)} · {a.state}{a.failure ? `: ${a.failure}` : ""}</p>
                  {a.summary ? <><Scores s={a.summary} /><details className="mt-1 text-xs text-muted"><summary>{a.summary.failing.length} things to look at</summary><ul className="mt-1 list-disc pl-5">{a.summary.failing.map((f) => <li key={f.id}>{f.title}{f.displayValue ? ` (${f.displayValue})` : ""} <span className="text-subtle">{f.category}</span></li>)}</ul></details></> : null}
                  {a.state === "queued" ? <Button variant="ghost" onClick={() => void act(() => call(`w/${ws}/audits/${a.id}/cancel`, "POST", {}))}>Cancel</Button> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </Panel>
      ))}
    </div>
  );
}

const thisMonth = () => new Date().toISOString().slice(0, 7);
function Reports({ ws }: { ws: string }) {
  const [month, setMonth] = useState(thisMonth());
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  return (
    <Panel title="Monthly report draft">
      <p className="text-sm text-muted">One page for this business, built from its stored audits, enquiry counts and the latest Uptime Kuma reading. It holds counts only: no enquirer names, emails or messages. It is a draft for you to read and edit. Downloading it sends nothing to anyone.</p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs">Month<input className={field} type="month" value={month} max={thisMonth()} onChange={(e) => setMonth(e.target.value)} /></label>
        {valid ? <a className="inline-flex h-10 items-center rounded-md bg-accent-fill px-4 text-sm text-accent-fg" href={`/api/v1/growth/w/${ws}/report?month=${month}`} download>Download the HTML draft</a> : <span className="text-sm text-bad">Choose a month.</span>}
      </div>
    </Panel>
  );
}

function Research({ ws }: { ws: string }) {
  const [items, setItems] = useState<ResearchItem[]>([]);
  const [options, setOptions] = useState<ResearchOptions | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [kind, setKind] = useState<"prospect" | "competitor">("prospect");
  const [subject, setSubject] = useState("");
  const [agentId, setAgentId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { const r = await call<{ research: ResearchItem[]; options: ResearchOptions; notes: string[] }>(`w/${ws}/research`); setItems(r.research); setOptions(r.options); setNotes(r.notes); } catch (e) { setError((e as Error).message); }
  }, [ws]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 15000); return () => clearInterval(t); }, [load]);
  const suitable = options?.agents.filter((a) => a.templateId === options.templates[kind]) ?? [];
  const chosen = suitable.some((a) => a.id === agentId) ? agentId : suitable[0]?.id ?? "";
  return (
    <div className="grid gap-3">
      <Panel title="Queue a research task">
        {notes.map((n) => <p key={n} className="text-sm text-muted">{n}</p>)}
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_3fr_2fr_auto]">
          <label className="grid gap-1 text-xs">Kind<select className={field} value={kind} onChange={(e) => setKind(e.target.value as "prospect" | "competitor")}><option value="prospect">Prospects</option><option value="competitor">Competitors</option></select></label>
          <label className="grid gap-1 text-xs">{kind === "prospect" ? "Sector and region (no people)" : "Competitor business names"}<input className={field} value={subject} maxLength={300} onChange={(e) => setSubject(e.target.value)} /></label>
          <label className="grid gap-1 text-xs">Agent<select className={field} value={chosen} onChange={(e) => setAgentId(e.target.value)}>{suitable.length === 0 ? <option value="">None available</option> : suitable.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <div className="flex items-end"><Button disabled={subject.trim().length < 3 || !chosen || options?.gateOpen !== true || options?.stopped === true} onClick={async () => { try { await call(`w/${ws}/research`, "POST", { kind, subject, agentId: chosen }); setSubject(""); setError(null); await load(); } catch (e) { setError((e as Error).message); } }}>Queue task</Button></div>
        </div>
        {options && !options.gateOpen ? <p className="mt-1 text-xs text-warn">Scheduling is switched off on the Agents page, so nothing can be queued yet.</p> : null}
        {options?.stopped ? <p className="mt-1 text-xs text-warn">The global stop is engaged.</p> : null}
        {options && suitable.length === 0 ? <p className="mt-1 text-xs text-muted">Register an agent from the {kind === "prospect" ? "Website prospect researcher" : "Competitor research analyst"} template on the Agents page first.</p> : null}
        <FieldError>{error}</FieldError>
      </Panel>
      {items.length === 0 ? <p className="text-sm text-muted">No research requested yet.</p> : null}
      {items.map((r) => (
        <Panel key={r.id} title={r.kind === "prospect" ? "Prospects" : "Competitors"} extra={<span className="text-xs text-subtle">{formatWhen(r.requestedAt)}</span>}>
          <p className="text-sm">{r.subject}</p>
          <p className="mt-1 text-xs text-muted">Task {r.taskId}: {r.task ? r.task.state : "not found"}{r.task?.note ? ` (${r.task.note})` : ""}</p>
          {r.task?.output ? <details className="mt-2"><summary className="cursor-pointer text-sm">Agent output ({r.task.locality === "fixture" ? "fixture run, not a real model" : r.task.providerId}), draft and unchecked</summary><pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap text-xs">{r.task.output}</pre></details> : null}
        </Panel>
      ))}
    </div>
  );
}

function Clients({ ws }: { ws: string }) {
  const [clients, setClients] = useState<Client[]>([]);
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => { try { setClients((await call<{ clients: Client[] }>(`w/${ws}/clients`)).clients); } catch (e) { setError((e as Error).message); } }, [ws]);
  useEffect(() => { void load(); }, [load]);
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); setError(null); await load(); } catch (e) { setError((e as Error).message); } };
  return (
    <div className="grid gap-3">
      <Panel title="Add a client">
        <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <label className="grid gap-1 text-xs">Name<input className={field} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
          <label className="grid gap-1 text-xs">Website<input className={field} value={website} maxLength={200} onChange={(e) => setWebsite(e.target.value)} /></label>
          <div className="flex items-end"><Button disabled={name.trim().length < 2} onClick={() => void act(async () => { await call(`w/${ws}/clients`, "POST", { name, website }); setName(""); setWebsite(""); })}>Add client</Button></div>
        </div>
        <FieldError>{error}</FieldError>
      </Panel>
      <ul className="grid gap-2">
        {clients.map((c) => <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3 text-sm"><span>{c.name}{c.website ? <span className="text-xs text-subtle"> · {c.website}</span> : null}{c.archived ? <span className="text-xs text-subtle"> · archived</span> : null}</span><Button variant="ghost" onClick={() => void act(() => call(`w/${ws}/clients/${c.id}`, "PUT", { archived: !c.archived }))}>{c.archived ? "Restore" : "Archive"}</Button></li>)}
      </ul>
    </div>
  );
}

function Setup({ ws }: { ws: string }) {
  const [list, setList] = useState<Credential[]>([]);
  const [kind, setKind] = useState("enquiry_intake");
  const [name, setName] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => { try { setList((await call<{ credentials: Credential[] }>(`w/${ws}/credentials`)).credentials); } catch (e) { setError((e as Error).message); } }, [ws]);
  useEffect(() => { void load(); setShown(null); }, [load]);
  return (
    <div className="grid gap-3">
      <Panel title="Connections">
        <p className="text-sm text-muted">Each connection has its own credential for this business only. A credential cannot sign in to Mission Control. The enquiry credential goes in n8n's credential store; the runner credential goes in a file only your account can read, named by <code>MC_GROWTH_RUNNER_TOKEN_FILE</code>. A credential is shown once, here, and Mission Control keeps only a salted hash.</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <label className="grid gap-1 text-xs">Kind<select className={field} value={kind} onChange={(e) => setKind(e.target.value)}><option value="enquiry_intake">Enquiry intake (n8n)</option><option value="audit_runner">Audit runner (desktop)</option></select></label>
          <label className="grid gap-1 text-xs">Name<input className={field} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></label>
          <div className="flex items-end"><Button disabled={name.trim().length < 2} onClick={async () => { try { const r = await call<{ token: string }>(`w/${ws}/credentials`, "POST", { kind, name }); setShown(r.token); setName(""); setError(null); await load(); } catch (e) { setError((e as Error).message); } }}>Create credential</Button></div>
        </div>
        {shown ? <div role="status" className="mt-3 rounded-md border border-border bg-surface-2 p-3 text-sm"><p className="font-medium">Copy this now. It will not be shown again.</p><code className="mt-1 block break-all text-xs">{shown}</code><Button variant="ghost" onClick={() => setShown(null)}>I have stored it</Button></div> : null}
        <FieldError>{error}</FieldError>
      </Panel>
      <ul className="grid gap-2">
        {list.map((c) => <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3 text-sm"><span>{c.name} <span className="text-xs text-subtle">· {c.kind === "enquiry_intake" ? "enquiry intake" : "audit runner"} · {c.id} · {c.revokedAt ? "revoked" : c.lastUsed ? `last used ${formatWhen(c.lastUsed)}` : "never used"}</span></span>{c.revokedAt ? null : <Button variant="ghost" onClick={async () => { try { await call(`w/${ws}/credentials/${c.id}/revoke`, "POST", {}); await load(); } catch (e) { setError((e as Error).message); } }}>Revoke</Button>}</li>)}
      </ul>
    </div>
  );
}
