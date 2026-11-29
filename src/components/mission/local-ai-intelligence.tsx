import { useEffect, useRef, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";
import { useMission } from "@/lib/mission/store";
import { afterRefresh, revalidateEveryMs, snapshotNow, withVerifiedCurrency } from "@/lib/mission/hardware-clock";
import { hardwareDemo } from "@/lib/mission/hardware-demo";
import type { HardwareDevice } from "@/lib/mission/hardware";
import { catalogue, searchCatalogue } from "@/lib/mission/ai/catalogue";
import { gateNames, taskKinds, type Gates, type PerfRecord, type RuntimeConfig, type RuntimeSnapshot, type TaskKind } from "@/lib/mission/ai/contracts";
import { explainLocalAi, currentRuntime, type AiAnswer, type Question } from "@/lib/mission/ai/explain";
import { aiFixture } from "@/lib/mission/ai/fixture";

type Event = { seq: number; at: number; runtime: string; kind: string; model: string; detail: string };
type AiState = {
  now: number;
  moduleEnabled: boolean;
  flags: { runtimeLive: boolean; actionsLive: boolean };
  gates: Gates;
  runtimes: { config: RuntimeConfig; snapshot: RuntimeSnapshot | null }[];
  events: Event[];
  perf: PerfRecord[];
};
const input = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";
const gib = 1024 ** 3;
const size = (bytes: number) => `${(bytes / gib).toFixed(2)} GiB`;
const when = (at: number) => new Date(at).toLocaleString();
const gateText: Record<keyof Gates, { label: string; help: string }> = {
  inspect: { label: "Inspect runtimes", help: "Allow reading a configured runtime's version, installed and loaded models." },
  models: { label: "Manage models", help: "Allow load, unload, download and delete plans. Download and delete also need the model name typed." },
  inference: { label: "Run inference", help: "Allow a single generation to be planned or sent." },
};
const questions = {
  status: "What is running?",
  fit: "Can a model run on my GPU?",
  route: "Which model for a task?",
  contention: "Is anything competing for GPU memory?",
  compare: "Compare two models",
} as const;
type QuestionKind = keyof typeof questions;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: { "x-mc-request": "1", "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok && !("plan" in (body as object))) throw Object.assign(new Error(body.error ?? "failed"), { body, status: response.status });
  return body;
}

export function LocalAiIntelligence({ assistant = false }: { assistant?: boolean }) {
  const session = usePlatformSession();
  const allowed = session.role === "operator" && moduleVisible("models", session.modules);
  const mode = useMission((state) => state.dataMode);
  const demo = mode === "demo" && session.platformSimulation === true;
  const [revision, refresh] = useState(0);
  const silent = useRef(false);
  const fetchedAt = useRef(0);
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<AiState>();
  const [hardware, setHardware] = useState<HardwareDevice[]>();
  const [device, pick] = useState("");
  const [failed, setFailed] = useState(false);
  const [kind, setKind] = useState<QuestionKind>("status");
  const [model, setModel] = useState("llama3.1:8b");
  const [other, setOther] = useState("qwen2.5:14b");
  const [context, setContext] = useState(8192);
  const [task, setTask] = useState<TaskKind>("coding");
  const [latency, setLatency] = useState<"interactive" | "batch">("interactive");
  const [tools, setTools] = useState(false);
  const [text, setText] = useState("");
  const [capability, setCapability] = useState<TaskKind | "">("");

  useEffect(() => {
    if (!allowed) return;
    if (demo) {
      const fixture = aiFixture(Date.now());
      setState({ now: Date.now(), moduleEnabled: true, flags: { runtimeLive: false, actionsLive: false }, gates: { inspect: false, models: false, inference: false },
        runtimes: [{ config: { id: "workstation", kind: "ollama", label: "Workstation Ollama (fixture)", endpoint: "http://127.0.0.1:11434", enabled: true }, snapshot: fixture.snapshot }],
        events: [], perf: fixture.perf });
      setHardware(hardwareDemo(Date.now()));
      fetchedAt.current = performance.now();
      return;
    }
    const cancel = new AbortController();
    setFailed(false);
    if (!silent.current) {
      setState(undefined);
      setHardware(undefined);
    }
    silent.current = false;
    Promise.all([
      fetch("/api/v1/ai/state", { credentials: "same-origin", signal: cancel.signal }).then((r) => (r.ok ? (r.json() as Promise<AiState>) : Promise.reject(new Error("unavailable")))),
      fetch("/api/v1/hardware", { credentials: "same-origin", signal: cancel.signal }).then((r) => (r.ok ? (r.json() as Promise<{ devices: HardwareDevice[] }>) : { devices: [] })).catch(() => ({ devices: [] as HardwareDevice[] })),
    ])
      .then(([ai, hw]) => {
        if (cancel.signal.aborted) return;
        fetchedAt.current = performance.now();
        setState((previous) => afterRefresh(previous, { ok: true, value: ai }));
        setHardware(hw.devices);
      })
      .catch(() => {
        // A failed refresh must not leave the previous diagnosis on screen as if it were current.
        if (!cancel.signal.aborted) {
          setState((previous) => afterRefresh(previous, { ok: false }));
          setHardware(undefined);
          setFailed(true);
        }
      });
    return () => cancel.abort();
  }, [allowed, demo, revision]);
  useEffect(() => {
    if (!allowed || demo) return;
    const timer = setInterval(() => {
      silent.current = true;
      refresh((n) => n + 1);
    }, revalidateEveryMs);
    const clock = setInterval(() => setTick((n) => n + 1), 15_000);
    return () => {
      clearInterval(timer);
      clearInterval(clock);
    };
  }, [allowed, demo]);
  if (!allowed) return null;

  void tick;
  const mono = performance.now();
  const now = snapshotNow(state?.now, fetchedAt.current, mono);
  const devices = demo || !hardware ? hardware : withVerifiedCurrency(hardware, mono - fetchedAt.current);
  const chosen = devices?.find((d) => d.id === device) ?? devices?.find((d) => d.state === "current") ?? devices?.[0] ?? null;
  // Runtime snapshots that have not been revalidated for too long stop being current.
  const unverified = !demo && state ? mono - fetchedAt.current > 150_000 : false;
  const runtimes = (state?.runtimes ?? []).filter((r) => r.snapshot).map((r) => ({ snapshot: r.snapshot!, enabled: r.config.enabled && !unverified }));
  const names = [...new Set([...runtimes.flatMap((r) => r.snapshot.models.map((m) => m.name)), ...catalogue.map((c) => c.aliases[0]!)])];
  const q: Question =
    kind === "fit" ? { kind, model, contextTokens: context }
    : kind === "compare" ? { kind, a: model, b: other, contextTokens: context }
    : kind === "route" ? { kind, task: { kind: task, contextTokens: context, latency, needsTools: tools, localOnly: true, maxCostUsd: null } }
    : { kind };
  const answer: AiAnswer | null = state ? explainLocalAi(q, { runtimes, hardware: chosen, perf: state.perf, now }) : null;

  return (
    <div className="mb-3 min-w-0 space-y-3" data-testid="local-ai">
      <Panel
        title={assistant ? "Ozo local AI evidence" : "Local AI intelligence"}
        extra={<Button variant="secondary" onClick={() => refresh((n) => n + 1)}>Refresh</Button>}
      >
        {demo && <p className="mb-2 text-sm font-medium text-amber-400">Demonstration · synthetic runtime and hardware</p>}
        {failed ? <p>Local AI evidence is unavailable.</p> : !state ? <p>Loading local AI evidence…</p> : (
          <>
            <p className="text-sm text-muted">
              Runtime probing is {state.flags.runtimeLive ? "enabled on this host" : "off on this host"}, and controlled actions are {state.flags.actionsLive ? "enabled" : "off"}. Nothing here has contacted a model. {state.moduleEnabled ? "" : "This module is disabled; retained history is read-only."}
            </p>
            {!state.runtimes.length && <p className="mt-2 text-sm">No runtime is configured.</p>}
            <ul className="mt-2 space-y-2">
              {state.runtimes.map(({ config, snapshot }) => {
                const current = snapshot ? currentRuntime({ snapshot, enabled: config.enabled && !unverified }, now) : null;
                return (
                  <li key={config.id} className="rounded-md border border-border p-2 text-sm">
                    <strong>{config.label}</strong> · {config.kind} · {!config.enabled ? "disabled" : !snapshot ? "never read" : current ? "current" : snapshot.status !== "reachable" ? snapshot.status : "stale"}
                    {snapshot && <span className="text-muted"> · read {when(snapshot.at)}{snapshot.source === "fixture" ? " · fixture data" : ""}{snapshot.version ? ` · ${snapshot.version}` : ""}</span>}
                    {current && (
                      <div className="mt-1 grid gap-1 text-xs sm:grid-cols-2">
                        <span>{snapshot!.models.length} installed · {size(snapshot!.models.reduce((n, m) => n + m.sizeBytes, 0))}</span>
                        {snapshot!.loaded.map((m) => (
                          <span key={m.name}>Loaded {m.name}: {m.sizeBytes ? Math.round((m.vramBytes / m.sizeBytes) * 100) : 0}% GPU · {size(m.vramBytes)} VRAM</span>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Panel>
      {state && (
        <Panel title="Ask Ozo about local AI">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-sm">Local AI question
              <select aria-label="Local AI question" className={input} value={kind} onChange={(e) => setKind(e.target.value as QuestionKind)}>
                {Object.entries(questions).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label className="text-sm">Hardware evidence device
              <select aria-label="Hardware evidence device" className={input} value={chosen?.id ?? ""} onChange={(e) => pick(e.target.value)}>
                {(devices ?? []).map((d) => <option key={d.id} value={d.id}>{d.label} · {d.state}</option>)}
                {!devices?.length && <option value="">No hardware evidence</option>}
              </select>
            </label>
            {(kind === "fit" || kind === "compare") && (
              <label className="text-sm">Model
                <input aria-label="Model to assess" className={input} list="local-ai-models" value={model} maxLength={128} onChange={(e) => setModel(e.target.value)} />
              </label>
            )}
            {kind === "compare" && (
              <label className="text-sm">Compare with
                <input aria-label="Model to compare with" className={input} list="local-ai-models" value={other} maxLength={128} onChange={(e) => setOther(e.target.value)} />
              </label>
            )}
            {(kind === "fit" || kind === "compare" || kind === "route") && (
              <label className="text-sm">Context tokens
                <input aria-label="Context tokens" className={input} type="number" min={256} max={262144} step={256} value={context} onChange={(e) => setContext(Math.min(262144, Math.max(256, Number(e.target.value) || 256)))} />
              </label>
            )}
            {kind === "route" && (
              <>
                <label className="text-sm">Task
                  <select aria-label="Task type" className={input} value={task} onChange={(e) => setTask(e.target.value as TaskKind)}>{taskKinds.map((t) => <option key={t} value={t}>{t}</option>)}</select>
                </label>
                <label className="text-sm">Latency
                  <select aria-label="Latency preference" className={input} value={latency} onChange={(e) => setLatency(e.target.value as typeof latency)}>
                    <option value="interactive">Interactive</option><option value="batch">Batch</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={tools} onChange={(e) => setTools(e.target.checked)} /> Needs tool calling</label>
              </>
            )}
          </div>
          <datalist id="local-ai-models">{names.map((n) => <option key={n} value={n} />)}</datalist>
          {answer && <Answer answer={answer} />}
        </Panel>
      )}
      {!assistant && state && (
        <>
          <Panel title="Installed models">
            {runtimes.some((r) => currentRuntime(r, now)) ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[34rem] text-left text-sm">
                  <thead className="text-xs text-subtle"><tr><th className="py-2 font-medium">Model</th><th className="font-medium">Parameters</th><th className="font-medium">Quantisation</th><th className="font-medium">Size</th><th className="font-medium">Architecture</th></tr></thead>
                  <tbody>
                    {runtimes.flatMap((r) => (currentRuntime(r, now)?.models ?? []).map((m) => (
                      <tr key={r.snapshot.runtime + m.name} className="border-t border-border">
                        <td className="py-2">{m.name}</td>
                        <td>{m.paramsB ? `${m.paramsB}B` : "unknown"}</td>
                        <td className="font-mono text-xs">{m.quantization ?? "unknown"}</td>
                        <td>{size(m.sizeBytes)}</td>
                        <td className="text-xs text-muted">{m.layers ? `${m.layers} layers · ${m.kvHeads} KV heads · max ${m.contextLength?.toLocaleString()} ctx` : "not reported"}</td>
                      </tr>
                    )))}
                  </tbody>
                </table>
              </div>
            ) : <p className="text-sm text-muted">No current runtime read, so no installed-model inventory is shown.</p>}
          </Panel>
          <Panel title="Model catalogue">
            <div className="mb-2 grid gap-2 sm:grid-cols-2">
              <label className="text-sm">Search<input aria-label="Search the catalogue" className={input} value={text} maxLength={64} onChange={(e) => setText(e.target.value)} /></label>
              <label className="text-sm">Capability
                <select aria-label="Filter by capability" className={input} value={capability} onChange={(e) => setCapability(e.target.value as TaskKind | "")}>
                  <option value="">Any</option>{taskKinds.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
            </div>
            <p className="mb-2 text-xs text-muted">Capability levels are qualitative guidance, not benchmarks. Listing a model does not mean it is installed or licensed for your use.</p>
            <ul className="space-y-2">
              {searchCatalogue({ text, capability: capability || undefined }).map((e) => (
                <li key={e.id} className="rounded-md border border-border p-2 text-sm">
                  <strong>{e.label}</strong> · {e.paramsB}B · {e.kind} · context {e.contextMax.toLocaleString()}{e.tools ? " · tools" : ""}
                  <div className="text-xs text-muted">{taskKinds.map((t) => `${t} ${e.capabilities[t]}`).join(" · ")}</div>
                  <ul className="mt-1 list-disc pl-5 text-xs text-muted">{e.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="Load history and measured performance">
            {state.events.length ? (
              <ul className="max-h-48 overflow-y-auto text-sm">{state.events.map((e) => <li key={e.seq}>{when(e.at)} · {e.runtime} · {e.kind}{e.model ? ` ${e.model}` : ""} <span className="text-xs text-muted">({e.detail})</span></li>)}</ul>
            ) : <p className="text-sm text-muted">No load or unload events recorded.</p>}
            <h3 className="mt-3 text-xs font-medium text-subtle">Measured throughput (runtime-reported)</h3>
            {state.perf.length ? (
              <ul className="text-sm">{state.perf.slice(0, 10).map((p, i) => <li key={i}>{when(p.at)} · {p.model} · {((p.evalTokens * 1e9) / p.evalNs).toFixed(1)} tokens per second</li>)}</ul>
            ) : <p className="text-sm text-muted">No measurement. Any speed shown elsewhere is an estimate.</p>}
          </Panel>
          {!demo && <Controls state={state} reload={() => refresh((n) => n + 1)} />}
        </>
      )}
    </div>
  );
}

function Answer({ answer }: { answer: AiAnswer }) {
  const group = (title: string, lines: { text: string; at?: number }[]) =>
    lines.length > 0 && (
      <div className="mt-2">
        <h3 className="text-xs font-medium text-subtle">{title}</h3>
        <ul className="text-sm">{lines.map((l, i) => <li key={i}>{l.text}{l.at ? <span className="text-xs text-muted"> · {when(l.at)}</span> : null}</li>)}</ul>
      </div>
    );
  return (
    <div className="mt-3" aria-live="polite">
      <p className="text-sm font-medium">{answer.headline}</p>
      <p className="text-xs text-muted">Confidence · {answer.confidence}</p>
      {group("Recorded facts", answer.facts)}
      {group("Derived from those facts", answer.derived)}
      {group("Estimates", answer.estimates)}
      {group("Hypotheses and limits", answer.hypotheses)}
      {group("Recommendations (nothing has been run)", answer.recommendations)}
      {answer.missing.length > 0 && (
        <div className="mt-2"><h3 className="text-xs font-medium text-subtle">Missing evidence</h3><ul className="text-sm">{answer.missing.map((m, i) => <li key={i}>{m}</li>)}</ul></div>
      )}
      {answer.citations.length > 0 && (
        <details className="mt-2 text-xs text-muted"><summary>Evidence ({answer.citations.length})</summary>
          <ul>{answer.citations.map((c, i) => <li key={i}>{when(c.at)} · {c.label}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

function Controls({ state, reload }: { state: AiState; reload: () => void }) {
  const [form, setForm] = useState({ id: "workstation", label: "Workstation Ollama", endpoint: "http://192.168.1.50:11434" });
  const [action, setAction] = useState<"probe" | "load" | "unload" | "pull" | "delete" | "infer">("probe");
  const [runtime, setRuntime] = useState(state.runtimes[0]?.config.id ?? "");
  const [model, setModel] = useState("llama3.1:8b");
  const [confirm, setConfirm] = useState("");
  const [prompt, setPrompt] = useState("");
  const [result, setResult] = useState("");
  const call = async (run: () => Promise<unknown>) => {
    try {
      const body = await run();
      setResult(JSON.stringify(body, null, 2));
    } catch (error) {
      const e = error as { message: string; body?: unknown };
      setResult(JSON.stringify(e.body ?? { error: e.message }, null, 2));
    }
    reload();
  };
  return (
    <Panel title="Runtimes, permission gates and controlled actions">
      <p className="mb-2 text-xs text-muted">Each gate is separate and closed by default. With a gate open but the host live flag off, an action returns a plan and sends nothing.</p>
      <fieldset className="mb-3 space-y-1" disabled={!state.moduleEnabled}>
        <legend className="text-xs font-medium text-subtle">Permission gates</legend>
        {gateNames.map((g) => (
          <label key={g} className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={state.gates[g]} onChange={(e) => call(() => api("/api/v1/ai/gates", { method: "PUT", body: JSON.stringify({ ...state.gates, [g]: e.target.checked }) }))} />
            <span><strong>{gateText[g].label}</strong><br /><span className="text-xs text-muted">{gateText[g].help}</span></span>
          </label>
        ))}
      </fieldset>
      <form className="mb-3 grid gap-2 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); call(() => api(`/api/v1/ai/runtimes/${form.id}`, { method: "PUT", body: JSON.stringify({ id: form.id, kind: "ollama", label: form.label, endpoint: form.endpoint, enabled: true }) })); }}>
        <label className="text-sm">Runtime id<input className={input} value={form.id} pattern="[a-z0-9][a-z0-9-]{0,31}" onChange={(e) => setForm({ ...form, id: e.target.value })} /></label>
        <label className="text-sm">Label<input className={input} value={form.label} maxLength={48} onChange={(e) => setForm({ ...form, label: e.target.value })} /></label>
        <label className="text-sm">Private endpoint<input className={input} value={form.endpoint} maxLength={64} onChange={(e) => setForm({ ...form, endpoint: e.target.value })} /></label>
        <Button type="submit" variant="secondary">Save runtime</Button>
        {state.runtimes.length > 0 && <Button type="button" variant="secondary" onClick={() => call(() => api(`/api/v1/ai/runtimes/${runtime}`, { method: "DELETE" }))}>Remove selected runtime</Button>}
      </form>
      <form className="grid gap-2 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); call(() => api("/api/v1/ai/actions", { method: "POST", body: JSON.stringify({ action, runtime, ...(action === "probe" ? {} : { model }), ...(action === "pull" || action === "delete" ? { confirm } : {}), ...(action === "infer" ? { prompt } : {}) }) })); }}>
        <label className="text-sm">Runtime<select className={input} value={runtime} onChange={(e) => setRuntime(e.target.value)}>{state.runtimes.map((r) => <option key={r.config.id} value={r.config.id}>{r.config.label}</option>)}</select></label>
        <label className="text-sm">Action<select className={input} value={action} onChange={(e) => setAction(e.target.value as typeof action)}>{["probe", "load", "unload", "pull", "delete", "infer"].map((a) => <option key={a}>{a}</option>)}</select></label>
        {action !== "probe" && <label className="text-sm">Model<input className={input} value={model} maxLength={128} onChange={(e) => setModel(e.target.value)} /></label>}
        {(action === "pull" || action === "delete") && <label className="text-sm">Type the model name to confirm<input className={input} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" /></label>}
        {action === "infer" && <label className="text-sm sm:col-span-2">Prompt<textarea className={input} value={prompt} maxLength={4000} onChange={(e) => setPrompt(e.target.value)} /></label>}
        <Button type="submit" variant="secondary" disabled={!runtime}>Plan or run</Button>
      </form>
      {result && <pre className="mt-2 max-h-48 overflow-auto rounded-md border border-border p-2 text-xs" aria-live="polite">{result}</pre>}
    </Panel>
  );
}
