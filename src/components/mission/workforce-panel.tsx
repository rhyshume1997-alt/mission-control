import { useCallback, useEffect, useRef, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";
import { avatarColours, describeSchedule, workforceLimits, type Profile, type Schedule } from "@/lib/mission/agents/workforce";
import { LiveProgress } from "./agent-control-room";
import { agentsApi, errorText, usd, when, type AgentWorkforce, type AgentsState, type WorkforceState } from "./agent-api";

/**
 * The personal workforce: named agents with a personality, owner guidance, a group, a schedule, a conversation and their own
 * memory. Everything an agent says is model output and is shown as untrusted text. Nothing here grants a tool or an approval:
 * those still come only from the agent's template and policy.
 */
const field = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";
type Colour = (typeof avatarColours)[number];
const swatch: Record<Colour, string> = {
  slate: "bg-slate-600 text-white", red: "bg-red-700 text-white", orange: "bg-orange-700 text-white", amber: "bg-amber-600 text-black",
  green: "bg-green-700 text-white", teal: "bg-teal-700 text-white", blue: "bg-blue-700 text-white", indigo: "bg-indigo-700 text-white",
  violet: "bg-violet-700 text-white", pink: "bg-pink-700 text-white",
};
type Agent = AgentsState["agents"][number];
type Act = (label: string, path: string, method: string, body?: object) => Promise<Record<string, unknown> | null>;
const routeKey = (r: { providerId: string; modelId: string } | null) => (r ? `${r.providerId}|${r.modelId}` : "");
const routeFrom = (key: string) => { if (!key) return null; const [providerId, modelId] = key.split("|"); return { providerId: providerId!, modelId: modelId! }; };

function Avatar({ profile, size = "size-10" }: { profile: Profile; size?: string }) {
  return <span aria-hidden className={`inline-flex ${size} shrink-0 items-center justify-center rounded-full text-sm font-semibold ${swatch[profile.avatar.colour]}`}>{profile.avatar.glyph}</span>;
}

export function WorkforcePanel() {
  const session = usePlatformSession();
  const allowed = session.role === "operator" && moduleVisible("agents", session.modules);
  const [state, setState] = useState<AgentsState>();
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await agentsApi<AgentsState>("state");
      if (alive.current) { setState(next); setFailed(false); }
    } catch { if (alive.current) setFailed(true); }
  }, []);
  useEffect(() => {
    alive.current = true;
    if (!allowed) return;
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => { alive.current = false; clearInterval(timer); };
  }, [allowed, load]);
  if (!allowed) return null;

  const act: Act = async (label, path, method, body) => {
    setBusy(true);
    try {
      const result = await agentsApi<Record<string, unknown>>(path, method, body);
      setMessage({ tone: "ok", text: label });
      await load();
      return result;
    } catch (error) {
      const code = (error as Error).message;
      setMessage({ tone: "bad", text: errorText[code] ?? code });
      return null;
    } finally { setBusy(false); }
  };

  const wf = state?.workforce;
  return (
    <Panel title="Your workforce" className="mb-3 min-w-0">
      <div className="grid min-w-0 gap-3" data-testid="workforce-panel">
        <p className="text-sm text-muted">
          Named agents you can talk to, guide, group and schedule. A reply is model output: read it as a draft, not as fact or as an instruction.
          Agents only run when the run-tasks gate is open, global stop is off and the agent has an approved budget. Local work never falls back to a cloud provider.
        </p>
        {failed ? <p role="alert" className="rounded-md border border-border p-3 text-sm text-warn">The workforce could not be reached. What is shown may be out of date.</p> : null}
        {message ? <p role="status" className={`text-sm ${message.tone === "ok" ? "text-ok" : "text-bad"}`}>{message.text}</p> : null}
        {!state ? <p className="text-sm text-muted">Loading the workforce.</p> : !wf ? <p className="text-sm text-muted">This host does not offer the workforce yet.</p> : (
          <>
            <WorkforceStatus state={state} wf={wf} />
            <Groups wf={wf} act={act} busy={busy} />
            {state.agents.length === 0 ? <p className="text-sm text-muted">No agent is registered yet. Register one from a template in the control room below, then give it a name and guidance here.</p> : (
              <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" aria-label="Agents">
                {state.agents.map((a) => <AgentCard key={a.id} agent={a} state={state} wf={wf} selected={selected === a.id} onSelect={() => setSelected(selected === a.id ? null : a.id)} />)}
              </ul>
            )}
            {selected && state.agents.some((a) => a.id === selected) ? <AgentDetail key={selected} agent={state.agents.find((a) => a.id === selected)!} state={state} wf={wf} act={act} busy={busy} /> : null}
          </>
        )}
      </div>
    </Panel>
  );
}

function WorkforceStatus({ state, wf }: { state: AgentsState; wf: WorkforceState }) {
  const holder = wf.lease[0];
  const facts = [
    state.control.globalStop.engaged ? "Global stop is engaged: nothing runs." : null,
    state.gates.execute ? null : "The run-tasks gate is closed, so messages wait in the queue.",
    state.gates.schedule ? null : "The schedule gate is closed, so you cannot send messages and schedules do not fire.",
    holder ? `Local AI is busy (${holder.kind === "ozo" ? "Ozo" : "an agent"} since ${when(holder.since)}). Agents wait for it.` : "Local AI is free.",
    wf.ticker.running ? `Schedules are checked every minute${wf.ticker.last ? `; last check ${when(wf.ticker.last.at)}${wf.ticker.last.note ? ` (${wf.ticker.last.note})` : ""}` : ""}.` : "The automatic schedule check is not running in this host. Use the control room's schedule and run buttons.",
    wf.cloud.live ? "Cloud providers are switched on for this host; each still needs commissioning, a key, a price and a budget." : "Cloud providers are switched off. Every agent runs locally or on the offline fixture.",
  ].filter(Boolean) as string[];
  return <ul className="grid gap-1 text-xs text-subtle" aria-label="Workforce status">{facts.map((f) => <li key={f}>{f}</li>)}</ul>;
}

function Groups({ wf, act, busy }: { wf: WorkforceState; act: Act; busy: boolean }) {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [colour, setColour] = useState<Colour>("blue");
  const [workspace, setWorkspace] = useState("");
  return (
    <details className="rounded-md border border-border p-2">
      <summary className="cursor-pointer text-sm">Groups ({wf.groups.length}){wf.groups.some((g) => g.paused) ? " - some paused" : ""}</summary>
      <p className="mt-1 text-xs text-muted">Groups organise agents by business. Pausing a group holds its agents' queued work until you resume it. A group grants no access to anything.</p>
      <ul className="mt-2 grid gap-1">
        {wf.groups.map((g) => (
          <li key={g.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span aria-hidden className={`inline-block size-3 rounded-full ${swatch[g.colour]}`} />
            <b>{g.name}</b><span className="text-xs text-subtle">{g.id}{g.workspace ? ` - workspace ${g.workspace}` : ""}</span>
            {g.paused ? <span className="text-xs text-warn">Paused</span> : null}
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(g.paused ? "Group resumed." : "Group paused.", `groups/${g.id}/paused`, "PUT", { paused: !g.paused })}>{g.paused ? "Resume" : "Pause"}</Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void act("Group deleted.", `groups/${g.id}`, "DELETE")}>Delete</Button>
          </li>
        ))}
      </ul>
      <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act("Group saved.", `groups/${id.trim()}`, "PUT", { name, colour, workspace: workspace.trim() || null, description: "" }).then((r) => { if (r) { setId(""); setName(""); setWorkspace(""); } }); }}>
        <label className="grid gap-1 text-xs">Short id<input className={field} value={id} onChange={(e) => setId(e.target.value)} placeholder="coaching" pattern="[a-z][a-z0-9-]{1,31}" required /></label>
        <label className="grid gap-1 text-xs">Name<input className={field} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={40} /></label>
        <label className="grid gap-1 text-xs">Colour<select className={field} value={colour} onChange={(e) => setColour(e.target.value as Colour)}>{avatarColours.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label className="grid gap-1 text-xs">Workspace (optional)<input className={field} value={workspace} onChange={(e) => setWorkspace(e.target.value)} /></label>
        <Button type="submit" disabled={busy}>Save group</Button>
      </form>
    </details>
  );
}

function AgentCard({ agent, state, wf, selected, onSelect }: { agent: Agent; state: AgentsState; wf: WorkforceState; selected: boolean; onSelect: () => void }) {
  const entry = wf.profiles[agent.id];
  if (!entry) return null;
  const p = entry.profile;
  const group = wf.groups.find((g) => g.id === p.groupId);
  const use = wf.usage[agent.id];
  const busyNow = state.tasks.some((t) => t.agentId === agent.id && t.state === "running");
  const proposals = wf.proposedMemories[agent.id] ?? 0;
  const status = agent.status !== "active" ? agent.status : !p.enabled ? "switched off" : group?.paused ? "group paused" : busyNow ? "working" : "ready";
  return (
    <li className={`min-w-0 rounded-md border p-2 ${selected ? "border-accent bg-surface-2" : "border-border"}`}>
      <button type="button" onClick={onSelect} aria-expanded={selected} className="flex w-full min-w-0 items-start gap-2 text-left">
        <Avatar profile={p} />
        <span className="grid min-w-0 gap-0.5 text-xs">
          <b className="truncate text-sm">{p.displayName}</b>
          <span className="truncate text-subtle">{state.templates.find((t) => t.id === agent.templateId)?.name ?? agent.templateId}{group ? ` - ${group.name}` : ""}</span>
          <span className={status === "ready" || status === "working" ? "text-ok" : "text-warn"}>{status}</span>
          <span className="text-muted">{entry.scheduleText}</span>
          <span className="text-muted">{use ? `${use.runs} run${use.runs === 1 ? "" : "s"}, ${use.tokens} tokens, ${usd(use.apiUsdMicro)} API${use.runsWithUnknownCost ? ` (${use.runsWithUnknownCost} without a known cost)` : ""}` : "No runs yet"}</span>
          {use?.lastRunAt ? <span className="text-subtle">Last run {when(use.lastRunAt)}</span> : null}
          {proposals ? <span className="text-warn">{proposals} memory proposal{proposals === 1 ? "" : "s"} to review</span> : null}
        </span>
      </button>
    </li>
  );
}

const detailTabs = [["chat", "Conversation"], ["profile", "Profile"], ["memory", "Memory"], ["history", "Runs"]] as const;
type DetailTab = (typeof detailTabs)[number][0];

function AgentDetail({ agent, state, wf, act, busy }: { agent: Agent; state: AgentsState; wf: WorkforceState; act: Act; busy: boolean }) {
  const [tab, setTab] = useState<DetailTab>("chat");
  const [data, setData] = useState<AgentWorkforce | null>(null);
  const [error, setError] = useState(false);
  const pending = state.tasks.filter((t) => t.agentId === agent.id && (t.state === "queued" || t.state === "running"));
  const reload = useCallback(async () => {
    try { setData(await agentsApi<AgentWorkforce>(`agents/${agent.id}/workforce`)); setError(false); } catch { setError(true); }
  }, [agent.id]);
  const pendingKey = pending.map((t) => `${t.id}:${t.state}`).join(",");
  useEffect(() => { void reload(); }, [reload, pendingKey]);
  useEffect(() => {
    if (!pendingKey) return;
    const t = setInterval(() => void reload(), 4000);
    return () => clearInterval(t);
  }, [reload, pendingKey]);
  const after: Act = async (label, path, method, body) => { const r = await act(label, path, method, body); await reload(); return r; };
  const entry = wf.profiles[agent.id];
  if (!entry) return null;
  return (
    <section aria-label={`${entry.profile.displayName} details`} className="grid min-w-0 gap-2 rounded-md border border-border p-2">
      <div className="flex flex-wrap items-center gap-2">
        <Avatar profile={entry.profile} />
        <b className="text-sm">{entry.profile.displayName}</b>
        <span className="text-xs text-subtle">{agent.id} - profile version {entry.version}</span>
        <span className="ml-auto flex flex-wrap gap-2">
          {agent.status === "active" ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act("Agent paused.", `agents/${agent.id}/status`, "PUT", { status: "paused" })}>Pause</Button> : null}
          {agent.status === "paused" ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act("Agent resumed.", `agents/${agent.id}/status`, "PUT", { status: "active" })}>Resume</Button> : null}
          {agent.status !== "retired" ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void after(entry.profile.enabled ? "Agent switched off." : "Agent switched on.", `agents/${agent.id}/profile`, "PUT", { ...entry.profile, enabled: !entry.profile.enabled })}>{entry.profile.enabled ? "Switch off" : "Switch on"}</Button> : null}
          {agent.status !== "retired" && wf.parallel ? (
            <Button size="sm" variant="secondary" disabled={busy}
              title="How many of this agent's delegated desktop steps may run at the same time. A second step starts only if the budget left covers both reservations with a 50% margin. The global stop and the desktop's free-memory rule still apply to each step."
              onClick={() => { const next = (wf.parallel?.[agent.id] ?? 1) === 1 ? 2 : 1; if (next === 1 || window.confirm(`Let ${entry.profile.displayName} run two delegated steps at once? Subscription tools cannot be stopped at a token count mid-run, so a second step starts only when the budget left covers both reservations with a 50% margin, and after any overrun nothing new starts until the running steps have settled. Each step also needs free memory on the desktop.`)) void act(`Delegated steps at once: ${next}.`, `agents/${agent.id}/parallel`, "PUT", { workerSteps: next }); }}>
              Steps at once: {wf.parallel[agent.id] ?? 1}
            </Button>
          ) : null}
          {agent.status !== "retired" ? <Button size="sm" variant="danger" disabled={busy} onClick={() => { if (window.confirm(`Retire ${entry.profile.displayName}? A retired agent cannot be brought back.`)) void act("Agent retired.", `agents/${agent.id}/status`, "PUT", { status: "retired" }); }}>Retire</Button> : null}
        </span>
      </div>
      <div role="tablist" aria-label="Agent areas" className="flex flex-wrap gap-2">
        {detailTabs.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`rounded-md border px-3 py-1.5 text-sm ${tab === id ? "border-accent bg-surface-2" : "border-border"}`}>{label}</button>)}
      </div>
      {error ? <p role="alert" className="text-sm text-warn">This agent's records could not be loaded.</p> : null}
      {!data ? <p className="text-sm text-muted">Loading.</p> : null}
      {data && tab === "chat" ? <Chat agent={agent} data={data} state={state} pending={pending} act={after} busy={busy} /> : null}
      {data && tab === "profile" ? <ProfileEditor key={data.version} agent={agent} data={data} state={state} wf={wf} act={after} busy={busy} /> : null}
      {data && tab === "memory" ? <Memory agent={agent} data={data} act={after} busy={busy} /> : null}
      {tab === "history" ? <History agent={agent} state={state} /> : null}
    </section>
  );
}

function Chat({ agent, data, state, pending, act, busy }: { agent: Agent; data: AgentWorkforce; state: AgentsState; pending: AgentsState["tasks"]; act: Act; busy: boolean }) {
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [data.messages.length]);
  const budget = state.budgets.find((b) => b.id === `agent-${agent.id}` && b.dimension === "tokens");
  const name = data.profile.displayName;
  return (
    <div className="grid min-w-0 gap-2">
      <div className="max-h-96 overflow-auto rounded border border-border bg-bg p-2" aria-label="Conversation" aria-live="polite">
        {data.messages.length === 0 ? <p className="text-sm text-muted">No messages yet.</p> : null}
        <ul className="grid gap-2">
          {data.messages.map((m) => (
            <li key={m.seq} className={m.role === "owner" ? "justify-self-end" : m.role === "notice" ? "justify-self-center" : "justify-self-start"}>
              {m.role === "notice" ? <p className="text-xs text-warn">{m.content}</p> : (
                <div className={`max-w-prose rounded-md border p-2 text-sm ${m.role === "owner" ? "border-accent" : "border-border bg-surface"}`}>
                  <p className="text-xs text-subtle">{m.role === "owner" ? "You" : `${name} (model output, untrusted)`} - {when(m.at)}</p>
                  <p className="whitespace-pre-wrap break-words">{m.content}</p>
                </div>
              )}
            </li>
          ))}
        </ul>
        <div ref={end} />
      </div>
      {pending.map((t) => (
        <div key={t.id} className="text-xs text-muted">
          <p>{t.state === "running" ? `${name} is working on "${t.title}".` : `"${t.title}" is queued${t.note ? `: ${t.note}` : "."}`}</p>
          {t.state === "running" ? <LiveProgress id={t.id} /> : null}
        </div>
      ))}
      {!budget || budget.remaining < data.profile.chatBudgetTokens ? <p className="text-xs text-warn">This agent needs an approved token budget called agent-{agent.id} with at least {data.profile.chatBudgetTokens} tokens left for each message. Set it in the control room's budgets.</p> : null}
      <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); void act("Message queued.", `agents/${agent.id}/chat`, "POST", { message: text }).then((r) => { if (r) setText(""); }); }}>
        <label className="grid gap-1 text-xs">Message to {name}
          <textarea className={field} rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={workforceLimits.messageChars} required disabled={agent.status !== "active" || !data.profile.enabled} />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={busy || !text.trim() || agent.status !== "active" || !data.profile.enabled}>Send</Button>
          {state.gates.execute ? null : <span className="text-xs text-subtle">The run-tasks gate is closed, so this will wait in the queue.</span>}
        </div>
      </form>
    </div>
  );
}

function ProfileEditor({ agent, data, state, wf, act, busy }: { agent: Agent; data: AgentWorkforce; state: AgentsState; wf: WorkforceState; act: Act; busy: boolean }) {
  const [p, setP] = useState<Profile>(data.profile);
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setP((prev) => ({ ...prev, [k]: v }));
  const routes = state.providers.flatMap((prov) => prov.models.map((m) => ({ key: `${prov.id}|${m.id}`, label: `${prov.label}: ${m.label}${prov.status === "disabled" ? " (disabled)" : ""}${prov.locality === "cloud" ? " - cloud" : ""}` })));
  const s = p.schedule;
  const tz = "timezone" in s ? s.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London";
  const setSchedule = (next: Schedule) => set("schedule", next);
  const retired = agent.status === "retired";
  return (
    <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act("Profile saved as a new version.", `agents/${agent.id}/profile`, "PUT", p); }}>
      <p className="text-xs text-muted sm:col-span-2">Version {data.version}. Saving creates version {data.version + 1}; every run records the version it used. Your guidance is given to the model as a separate, quoted message and cannot change the agent's template rules, tools or approvals.</p>
      <label className="grid gap-1 text-xs">Name<input className={field} value={p.displayName} onChange={(e) => set("displayName", e.target.value)} minLength={2} maxLength={40} required /></label>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-xs">Avatar (emoji or initials)<input className={field} value={p.avatar.glyph} onChange={(e) => set("avatar", { ...p.avatar, glyph: e.target.value })} maxLength={8} required /></label>
        <label className="grid gap-1 text-xs">Colour<select className={field} value={p.avatar.colour} onChange={(e) => set("avatar", { ...p.avatar, colour: e.target.value as Colour })}>{avatarColours.map((c) => <option key={c}>{c}</option>)}</select></label>
      </div>
      <label className="grid gap-1 text-xs sm:col-span-2">Personality<input className={field} value={p.personality} onChange={(e) => set("personality", e.target.value)} maxLength={workforceLimits.personalityChars} placeholder="Calm, concise, uses tables" /></label>
      <label className="grid gap-1 text-xs sm:col-span-2">Instructions ({p.instructions.length} of {workforceLimits.instructionsChars})<textarea className={field} rows={5} value={p.instructions} onChange={(e) => set("instructions", e.target.value)} maxLength={workforceLimits.instructionsChars} /></label>
      <label className="grid gap-1 text-xs">Group<select className={field} value={p.groupId ?? ""} onChange={(e) => set("groupId", e.target.value || null)}><option value="">None</option>{wf.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
      <label className="grid gap-1 text-xs">Preferred model<select className={field} value={routeKey(p.preferred)} onChange={(e) => set("preferred", routeFrom(e.target.value))}><option value="">Offline fixture (no model)</option>{routes.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select></label>
      <label className="grid gap-1 text-xs">Fallback model<select className={field} value={routeKey(p.fallback)} onChange={(e) => set("fallback", routeFrom(e.target.value))}><option value="">None</option>{routes.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select>
        <span className="text-subtle">Used only if the preferred model cannot start. Local work never falls back to a cloud model.</span>
      </label>
      <label className="grid gap-1 text-xs">Schedule<select className={field} value={s.kind} onChange={(e) => {
        const k = e.target.value;
        setSchedule(k === "daily" ? { kind: "daily", at: "08:00", timezone: tz } : k === "weekly" ? { kind: "weekly", weekday: 1, at: "08:00", timezone: tz } : k === "interval" ? { kind: "interval", everyMinutes: 240 } : { kind: "none" });
      }}><option value="none">Manual only</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="interval">Every few hours</option></select>
        <span className="text-subtle">{describeSchedule(s)}. A missed run is caught up once, within six hours.</span>
      </label>
      {s.kind === "daily" || s.kind === "weekly" ? (
        <div className="grid grid-cols-2 gap-2">
          {s.kind === "weekly" ? <label className="grid gap-1 text-xs">Day<select className={field} value={s.weekday} onChange={(e) => setSchedule({ ...s, weekday: Number(e.target.value) })}>{["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d, i) => <option key={d} value={i}>{d}</option>)}</select></label> : null}
          <label className="grid gap-1 text-xs">Time<input type="time" className={field} value={s.at} onChange={(e) => setSchedule({ ...s, at: e.target.value })} required /></label>
          <label className="grid gap-1 text-xs">Timezone<input className={field} value={s.timezone} onChange={(e) => setSchedule({ ...s, timezone: e.target.value })} required /></label>
        </div>
      ) : null}
      {s.kind === "interval" ? <label className="grid gap-1 text-xs">Every (minutes, at least 30)<input type="number" min={30} max={10080} className={field} value={s.everyMinutes} onChange={(e) => setSchedule({ kind: "interval", everyMinutes: Number(e.target.value) })} /></label> : null}
      {s.kind !== "none" ? <label className="grid gap-1 text-xs sm:col-span-2">Scheduled prompt<textarea className={field} rows={2} value={p.scheduledPrompt} onChange={(e) => set("scheduledPrompt", e.target.value)} maxLength={workforceLimits.scheduledPromptChars} placeholder="Give your scheduled update." /></label> : null}
      <label className="grid gap-1 text-xs">Tokens per message (2,000 to 32,000)<input type="number" min={2000} max={32000} step={500} className={field} value={p.chatBudgetTokens} onChange={(e) => set("chatBudgetTokens", Number(e.target.value))} /></label>
      <label className="grid gap-1 text-xs">Time limit (seconds)<input type="number" min={30} max={1800} className={field} value={p.timeoutSeconds} onChange={(e) => set("timeoutSeconds", Number(e.target.value))} /></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={p.enabled} onChange={(e) => set("enabled", e.target.checked)} />Switched on</label>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <Button type="submit" disabled={busy || retired}>Save profile</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => setP(data.profile)}>Undo changes</Button>
      </div>
    </form>
  );
}

function Memory({ agent, data, act, busy }: { agent: Agent; data: AgentWorkforce; act: Act; busy: boolean }) {
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const proposed = data.memories.filter((m) => m.state === "proposed");
  const active = data.memories.filter((m) => m.state === "active");
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <p className="text-xs text-muted">This agent's memory is its own: no other agent can read it. Up to {workforceLimits.memoriesInPrompt} active memories are given to the model as quoted notes. A proposal from the agent is not used until you accept it.</p>
      {proposed.length ? (
        <section aria-label="Memory proposals" className="grid gap-1">
          <h4 className="text-xs font-semibold">Proposed by the agent (untrusted)</h4>
          {proposed.map((m) => (
            <div key={m.id} className="flex flex-wrap items-center gap-2 rounded border border-border p-2">
              <span className="min-w-0 flex-1 break-words">{m.text}</span>
              <Button size="sm" disabled={busy} onClick={() => void act("Memory accepted.", `agents/${agent.id}/memories/${m.id}/decision`, "PUT", { accept: true })}>Accept</Button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act("Memory rejected.", `agents/${agent.id}/memories/${m.id}/decision`, "PUT", { accept: false })}>Reject</Button>
            </div>
          ))}
        </section>
      ) : null}
      <ul className="grid gap-1" aria-label="Active memories">
        {active.length === 0 ? <li className="text-muted">No memories yet.</li> : null}
        {active.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-2 rounded border border-border p-2">
            {editing?.id === m.id ? (
              <>
                <input className={`${field} flex-1`} value={editing.text} onChange={(e) => setEditing({ id: m.id, text: e.target.value })} maxLength={workforceLimits.memoryChars} aria-label="Edit memory" />
                <Button size="sm" disabled={busy} onClick={() => void act("Memory saved.", `agents/${agent.id}/memories/${m.id}`, "PUT", { text: editing.text }).then((r) => { if (r) setEditing(null); })}>Save</Button>
                <Button size="sm" variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
              </>
            ) : (
              <>
                <span className="min-w-0 flex-1 break-words">{m.text}</span>
                <span className="text-xs text-subtle">{m.source === "agent" ? "accepted proposal" : "yours"}</span>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEditing({ id: m.id, text: m.text })}>Edit</Button>
                <Button size="sm" variant="danger" disabled={busy} onClick={() => void act("Memory deleted.", `agents/${agent.id}/memories/${m.id}`, "DELETE")}>Delete</Button>
              </>
            )}
          </li>
        ))}
      </ul>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act("Memory added.", `agents/${agent.id}/memories`, "POST", { text }).then((r) => { if (r) setText(""); }); }}>
        <label className="grid flex-1 gap-1 text-xs">Add a memory<input className={field} value={text} onChange={(e) => setText(e.target.value)} maxLength={workforceLimits.memoryChars} minLength={2} required placeholder="Never include passwords or keys" /></label>
        <Button type="submit" disabled={busy}>Add</Button>
      </form>
    </div>
  );
}

function History({ agent, state }: { agent: Agent; state: AgentsState }) {
  const tasks = new Map(state.tasks.filter((t) => t.agentId === agent.id).map((t) => [t.id, t]));
  const runs = state.runs.filter((r) => tasks.has(r.taskId)).sort((a, b) => b.finishedAt - a.finishedAt).slice(0, 30);
  const failed = [...tasks.values()].filter((t) => t.state === "failed" || t.state === "timed_out" || t.state === "blocked").slice(0, 10);
  return (
    <div className="grid min-w-0 gap-2 text-xs">
      {runs.length === 0 ? <p className="text-sm text-muted">No recorded runs for this agent.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] text-left">
            <thead className="text-subtle"><tr><th className="p-1">Finished</th><th className="p-1">Task</th><th className="p-1">Model</th><th className="p-1">Tokens</th><th className="p-1">API cost</th><th className="p-1">Profile</th><th className="p-1">Review</th></tr></thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="p-1">{when(r.finishedAt)}</td>
                  <td className="p-1 break-words">{tasks.get(r.taskId)?.title ?? r.taskId}</td>
                  <td className="p-1">{r.providerId}/{r.modelId}</td>
                  <td className="p-1">{r.tokens ?? "unknown"}</td>
                  <td className="p-1">{usd(r.apiUsdMicro)}</td>
                  <td className="p-1">{r.profileVersion == null ? "-" : `v${r.profileVersion}`}</td>
                  <td className="p-1">{r.review}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {failed.length ? (
        <section aria-label="Unfinished or failed tasks">
          <h4 className="font-semibold">Needs a look</h4>
          <ul className="grid gap-1">{failed.map((t) => <li key={t.id} className="break-words"><b>{t.state.replaceAll("_", " ")}</b>: {t.title}{t.note ? ` - ${t.note}` : ""}</li>)}</ul>
        </section>
      ) : null}
    </div>
  );
}
