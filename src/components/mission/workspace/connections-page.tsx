import { KeyRound, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { ApiError, portrait, usd, ws, type Settings } from "@/lib/mission/workspace/client";

type Status = { state: string; detail: string };
type AdapterInfo = { id: string; provider: string; method: "api" | "local" | "worker"; label: string; status: Status; keySavedAt: number | null };
type RouteInfo = { id: string; provider: string; label: string; billing: string; method: "worker"; status: Status; inChat: boolean };
type Usage = { month: { adapter: string; model: string; requests: number; inputTokens: number; outputTokens: number; costMicro: number; estimated: number }[]; limits: Settings["limits"]; spentAnthropic: number };
type ModelInfo = { adapter: string; model: string; label: string; local: boolean };

const character: Record<string, string> = { anthropic: "claude", openai: "chatgpt", google: "gemini", xai: "grok", ollama: "qwen", local: "meta" };
const good = new Set(["ready", "available", "connected"]);

/** Providers, how each is reached, whether it works right now, and what it costs. Keys are stored on the server only. */
export function ConnectionsPage() {
  const [adapters, setAdapters] = useState<AdapterInfo[] | null>(null);
  const [routes, setRoutes] = useState<RouteInfo[]>([]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (fresh = false) => {
    setChecking(true);
    setError(null);
    try {
      const [c, m, u, s] = await Promise.all([
        ws<{ adapters: AdapterInfo[]; routes: RouteInfo[] }>("GET", `connections${fresh ? "?fresh=1" : ""}`),
        ws<{ models: ModelInfo[] }>("GET", `models${fresh ? "?fresh=1" : ""}`),
        ws<Usage>("GET", "usage"),
        ws<{ settings: Settings }>("GET", "settings"),
      ]);
      setAdapters(c.adapters);
      setRoutes(c.routes ?? []);
      setModels(m.models);
      setUsage(u);
      setSettings(s.settings);
    } catch (e) {
      setError(e instanceof ApiError && e.code === "not_found" ? "The assistant module is switched off. Turn it on in Settings, under Modules." : "Could not load connections.");
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => { void load(); }, []);

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-tight">Connections</h1>
          <p className="text-sm text-muted">How Mission Control reaches each AI provider, whether it works now, and what it costs. Keys stay on this server: never in the browser, logs, prompts or the repository.</p>
        </div>
        <button type="button" onClick={() => void load(true)} disabled={checking} className="inline-flex h-10 items-center gap-2 rounded-lg border border-border px-3 text-sm hover:bg-surface-2 disabled:opacity-60">
          <RefreshCw className={cn("size-4", checking && "animate-spin")} />Test connections
        </button>
      </div>
      {error && <p role="alert" className="mt-4 text-sm text-bad">{error}</p>}

      {usage && settings && <Spending usage={usage} settings={settings} onSaved={(s) => setSettings(s)} />}

      <h2 className="mt-8 mb-3 text-sm font-semibold">Connected directly</h2>
      <div className="flex flex-col gap-3">
        {adapters === null && !error && <p className="text-sm text-muted">Checking…</p>}
        {adapters?.length === 0 && <p className="text-sm text-muted">No providers can be reached from this session (preview or simulation).</p>}
        {adapters?.map((a) => <AdapterCard key={a.id} a={a} models={models.filter((m) => m.adapter === a.id)} onChanged={() => void load(true)} />)}
      </div>

      <h2 className="mt-8 mb-1 text-sm font-semibold">Through the desktop worker</h2>
      <p className="mb-3 text-xs text-muted">Official command-line tools on your desktop, run by the desktop worker for jobs you start. Having an app installed does not by itself give Mission Control access. Chat does not use these routes yet.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {routes.map((r) => (
          <article key={r.id} className="rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center gap-3">
              <img src={portrait(character[r.provider] ?? "ozo")} alt="" className="size-9 rounded-full border border-border bg-surface-2 object-cover object-top" />
              <div className="min-w-0">
                <h3 className="truncate text-sm font-medium">{r.label}</h3>
                <StatusPill status={r.status} />
              </div>
            </div>
            <p className="mt-2 text-xs text-muted">{r.status.detail}</p>
            <p className="mt-1 text-xs text-subtle">Billing: {r.billing}</p>
          </article>
        ))}
      </div>
    </div>
  );
}

function StatusPill({ status }: { status: Status }) {
  const ok = good.has(status.state);
  const label: Record<string, string> = { ready: "Connected", available: "Available", connected: "Connected", needs_key: "Needs a key", not_configured: "Needs a key", needs_worker: "Needs the desktop worker", unsupported: "Not supported yet", offline: "Offline", not_found: "Not found", unavailable: "Unavailable", error: "Problem", busy: "Busy" };
  return <span className={cn("inline-flex items-center gap-1.5 text-[11px]", ok ? "text-ok" : "text-muted")}><span className={cn("size-1.5 rounded-full", ok ? "bg-ok" : "bg-subtle")} />{label[status.state] ?? status.state}</span>;
}

function AdapterCard({ a, models, onChanged }: { a: AdapterInfo; models: ModelInfo[]; onChanged: () => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setNote(null);
    try { await ws("PUT", `connections/${a.provider}/key`, { key: key.trim() }); setKey(""); setNote("Key saved on the server. Testing…"); onChanged(); } catch (e) { setNote(e instanceof ApiError ? e.message : "Not saved."); } finally { setBusy(false); }
  };
  const revoke = async () => {
    if (!window.confirm("Remove the saved key from Mission Control? Claude will stop working here until a new key is added. This does not revoke the key at Anthropic; do that in the Claude Console.")) return;
    await ws("DELETE", `connections/${a.provider}/key`);
    onChanged();
  };
  return (
    <article className="rounded-xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-3">
        <img src={portrait(character[a.provider] ?? "ozo")} alt="" className="size-10 rounded-full border border-border bg-surface-2 object-cover object-top" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">{a.label}</h3>
          <p className="text-[11px] text-subtle">{a.method === "api" ? "Direct API · billed per use to your API credits" : a.method === "local" ? "Local model · free, runs on your own GPU" : "Desktop worker"}</p>
        </div>
        <StatusPill status={a.status} />
      </div>
      <p className="mt-2 text-xs text-muted">{a.status.detail}</p>
      {models.length > 0 && <p className="mt-2 text-xs text-muted">Models: {models.map((m) => m.label).join(", ")}</p>}
      {a.method === "api" && (
        <div className="mt-3 border-t border-border pt-3">
          <p className="text-xs text-muted">
            {a.keySavedAt ? `A key was saved on ${new Date(a.keySavedAt).toLocaleString()}.` : "No key saved."} Create a key in the Claude Console (console.anthropic.com, under API keys) and paste it here. It is sent once to this server, stored in a private file, and never shown again.
          </p>
          <form onSubmit={(e) => { e.preventDefault(); if (key.trim()) void save(); }} className="mt-2 flex flex-wrap gap-2">
            <label className="sr-only" htmlFor={`key-${a.id}`}>API key</label>
            <input id={`key-${a.id}`} type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder={a.keySavedAt ? "Paste a new key to replace it" : "Paste your API key"} className="h-10 min-w-56 flex-1 rounded-lg border border-border bg-bg px-3 font-mono text-sm" />
            <button type="submit" disabled={busy || !key.trim()} className="inline-flex h-10 items-center gap-2 rounded-lg bg-accent-fill px-4 text-sm text-accent-fg disabled:opacity-50"><KeyRound className="size-4" />{a.keySavedAt ? "Replace key" : "Save key"}</button>
            {a.keySavedAt && <button type="button" onClick={() => void revoke()} className="h-10 rounded-lg px-3 text-sm text-bad hover:bg-surface-2">Remove</button>}
          </form>
          {note && <p role="status" className="mt-2 text-xs text-muted">{note}</p>}
          <p className="mt-2 text-[11px] text-subtle">Mission Control cannot see your remaining credit balance; check it in the Claude Console. It never buys credits.</p>
        </div>
      )}
    </article>
  );
}

function Spending({ usage, settings, onSaved }: { usage: Usage; settings: Settings; onSaved: (s: Settings) => void }) {
  const dollars = (m: number) => (m / 1_000_000).toFixed(2);
  const [month, setMonth] = useState(dollars(settings.limits.monthMicro));
  const [chat, setChat] = useState(dollars(settings.limits.chatMicro));
  const [mission, setMission] = useState(dollars(settings.limits.missionMicro));
  const [everyday, setEveryday] = useState(settings.models.everyday);
  const [deep, setDeep] = useState(settings.models.deep);
  const [note, setNote] = useState<string | null>(null);
  const spent = usage.month.reduce((t, r) => t + r.costMicro, 0);
  const estimated = usage.month.reduce((t, r) => t + r.estimated, 0);
  const pct = settings.limits.monthMicro ? Math.min(100, (spent / settings.limits.monthMicro) * 100) : 100;
  const save = async () => {
    setNote(null);
    const micro = (v: string) => Math.max(0, Math.round(Number(v) * 1_000_000));
    if ([month, chat, mission].some((v) => !Number.isFinite(Number(v)))) { setNote("Use plain numbers, for example 90 or 2.50."); return; }
    try {
      const r = await ws<{ settings: Settings }>("PUT", "settings", { limits: { monthMicro: micro(month), chatMicro: micro(chat), missionMicro: micro(mission) }, models: { ...settings.models, everyday: everyday.trim(), deep: deep.trim() } });
      onSaved(r.settings);
      setNote("Saved.");
    } catch (e) { setNote(e instanceof ApiError ? e.message : "Not saved."); }
  };
  return (
    <section className="mt-6 rounded-xl border border-border bg-surface p-4" aria-label="Spending">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">Spending this month</h2>
        <p className="text-sm tabular-nums">{usd(spent)} <span className="text-muted">of {usd(settings.limits.monthMicro)} cap</span></p>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label="Share of the monthly cap used">
        <span className={cn("block h-full rounded-full", pct > 90 ? "bg-bad" : pct > 70 ? "bg-warn" : "bg-ok")} style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-2 text-xs text-muted">Worked out from the token counts each provider reports and the prices below. {estimated > 0 ? `${estimated} request${estimated === 1 ? " was" : "s were"} stopped early, so ${estimated === 1 ? "its" : "their"} cost is an estimate.` : "No estimates this month."} Anything sent when a cap would be passed is refused before it is sent.</p>
      {usage.month.length > 0 && (
        <div className="ws-table mt-3"><table><thead><tr><th>Model</th><th>Requests</th><th>Tokens in</th><th>Tokens out</th><th>Cost</th></tr></thead>
          <tbody>{usage.month.map((r) => <tr key={r.adapter + r.model}><td>{r.model}</td><td>{r.requests}</td><td>{r.inputTokens.toLocaleString()}</td><td>{r.outputTokens.toLocaleString()}</td><td>{r.costMicro ? usd(r.costMicro) : "free"}</td></tr>)}</tbody></table></div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="mt-4 grid gap-3 sm:grid-cols-3">
        <Field id="cap-month" label="Monthly cap ($)" value={month} set={setMonth} />
        <Field id="cap-chat" label="Per conversation ($)" value={chat} set={setChat} />
        <Field id="cap-mission" label="Per mission ($)" value={mission} set={setMission} />
        <Field id="m-everyday" label="Everyday model" value={everyday} set={setEveryday} mono />
        <Field id="m-deep" label="Deep-reasoning model" value={deep} set={setDeep} mono />
        <div className="flex items-end gap-2"><button type="submit" className="h-10 rounded-lg bg-accent-fill px-4 text-sm text-accent-fg">Save limits</button>{note && <span role="status" className="text-xs text-muted">{note}</span>}</div>
      </form>
    </section>
  );
}

function Field({ id, label, value, set, mono }: { id: string; label: string; value: string; set: (v: string) => void; mono?: boolean }) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs text-muted">{label}</label>
      <input id={id} value={value} onChange={(e) => set(e.target.value)} className={cn("mt-1 h-10 w-full rounded-lg border border-border bg-bg px-3 text-sm", mono && "font-mono text-xs")} />
    </div>
  );
}
