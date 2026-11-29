import { useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { PageIntro, Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession } from "@/lib/mission/platform/client";

type Check = { label: string; ok: boolean; detail: string };
type Step = { id: string; title: string; machine: string; purpose: string; actions: string[]; attestation: string | null; evaluation: { status: "verified" | "failing" | "waiting" | "attest"; checks: Check[] }; signedOff: { by: string; at: number; note: string } | null; canSignOff: boolean; reason: string };
type State = { statement: string; steps: Step[]; signedOff: number; complete: boolean; collectors: { id: string; name: string; platform: string }[]; switches: string[]; measurements: Record<string, unknown>[]; drill: { at: number; passed: boolean; latencyMs: number; cancelled: number; abortedInFlight: number }[] };
type EnvOut = { ok: true; text: string; lines: { line: string; why: string }[]; warnings: string[] } | { ok: false; errors: string[] };

async function call<T = Record<string, unknown>>(path: string, method = "GET", body?: object): Promise<T> {
  const r = await fetch(`/api/v1/${path}`, { method, credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const parsed = (await r.json().catch(() => ({}))) as T & { error?: string; reason?: string };
  if (!r.ok && !("ok" in (parsed as object))) throw Object.assign(new Error(parsed.reason ?? parsed.error ?? "failed"), { body: parsed });
  return parsed;
}
const tone = { verified: "text-ok", attest: "text-info", failing: "text-bad", waiting: "text-muted" } as const;
const label = { verified: "Verified", attest: "Verified, needs your statement", failing: "Failing", waiting: "Waiting for you" } as const;
const machineLabel: Record<string, string> = { lenovo: "Lenovo host", desktop: "RTX 5080 desktop", both: "Lenovo and desktop", tablet: "Tablet and iPhone" };
const field = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";
const switchText: Record<string, string> = { hardware: "Hardware collection", ai_inspect: "Read the Ollama runtime", ai_actions: "Model actions and generations", agents: "Agent tasks on the local model", business: "Read-only business integrations", network: "Network measurements" };

export function CommissioningPage() {
  const session = usePlatformSession();
  const [state, setState] = useState<State>();
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState("install");
  const [phrase, setPhrase] = useState<Record<string, string>>({});
  const [attested, setAttested] = useState<Record<string, boolean>>({});
  const [on, setOn] = useState<string[]>([]);
  const [origin, setOrigin] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [device, setDevice] = useState("");
  const [env, setEnv] = useState<EnvOut | null>(null);
  const load = useCallback(async () => { try { setState(await call<State>("commissioning/state")); } catch { setState(undefined); } }, []);
  useEffect(() => { if (session.role === "operator") void load(); }, [session.role, load]);

  if (session.role !== "operator") return (<div><PageIntro kicker="Commissioning" title="Commissioning sequence" lede="Only the operator can run the commissioning sequence." /></div>);
  const act = async (text: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); setMsg({ tone: "ok", text }); } catch (e) { setMsg({ tone: "bad", text: (e as Error).message.replaceAll("_", " ") }); } finally { setBusy(false); await load(); }
  };
  return (
    <div data-testid="commissioning-page" className="min-w-0">
      <PageIntro kicker="Commissioning" title="Commissioning sequence" lede="Eleven supervised steps for the Lenovo host and the RTX 5080 desktop. You do the physical work; Mission Control checks what it can read and records your sign-off." />
      {!state ? <p className="text-sm text-muted">Loading the sequence.</p> : (
        <div className="grid min-w-0 grid-cols-1 gap-3 [&>*]:min-w-0">
          <Panel title={`Progress: ${state.signedOff} of ${state.steps.length} signed off`}>
            <p className="text-sm text-muted">{state.statement}</p>
            <ol className="mt-3 grid gap-1 text-sm" aria-label="Steps">
              {state.steps.map((s, i) => (
                <li key={s.id}>
                  <button type="button" className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-left" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? "" : s.id)}>
                    <span className="min-w-0 break-words">{i + 1}. {s.title} <span className="text-xs text-subtle">({machineLabel[s.machine]})</span></span>
                    <span className={`text-xs ${s.signedOff ? "text-ok" : tone[s.evaluation.status]}`}>{s.signedOff ? "Signed off" : label[s.evaluation.status]}</span>
                  </button>
                  {open === s.id ? (
                    <div className="mt-1 grid gap-3 rounded-md border border-border p-3 text-sm" aria-label={`${s.title} details`}>
                      <p className="text-muted">{s.purpose}</p>
                      <div>
                        <p className="font-medium">What you do</p>
                        <ol className="mt-1 list-decimal pl-5 text-muted">{s.actions.map((a) => <li key={a} className="break-words">{a}</li>)}</ol>
                      </div>
                      <div>
                        <p className="font-medium">What Mission Control checked</p>
                        <ul className="mt-1 grid gap-1">{s.evaluation.checks.map((c) => <li key={c.label} className="break-words"><span aria-hidden className={c.ok ? "text-ok" : "text-bad"}>{c.ok ? "✓" : "✗"}</span> {c.label}: <span className="text-muted">{c.detail}</span></li>)}</ul>
                      </div>
                      {s.id === "measurements" ? (
                        <div className="grid gap-2">
                          <Button disabled={busy} onClick={() => void act("Measurements captured.", () => call("commissioning/measurements", "POST", {}))}>Capture measurements now</Button>
                          {state.measurements.slice(0, 2).map((m, n) => <pre key={n} className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-bg p-2 text-xs">{JSON.stringify(m, null, 1)}</pre>)}
                        </div>
                      ) : null}
                      {s.id === "stop_drill" ? (
                        <div className="grid gap-2">
                          <p className="text-xs text-warn">The drill is the real emergency stop, run on purpose: it cancels unfinished agent work, then releases. Run it with nothing you care about in flight.</p>
                          <div className="flex flex-wrap items-end gap-2">
                            <label className="grid gap-1 text-xs">Type RUN STOP DRILL<input className={field} value={phrase.drill ?? ""} onChange={(e) => setPhrase({ ...phrase, drill: e.target.value })} aria-label="Stop drill phrase" /></label>
                            <Button disabled={busy || phrase.drill !== "RUN STOP DRILL"} onClick={() => void act("Stop drill finished.", () => call("agents/stop/drill", "POST", { confirm: "RUN STOP DRILL" }))}>Run stop drill</Button>
                          </div>
                          {state.drill[0] ? <p className="text-xs text-muted">Last drill {new Date(state.drill[0].at).toLocaleString()}: {state.drill[0].passed ? "passed" : "FAILED"}, {state.drill[0].latencyMs} ms, {state.drill[0].cancelled} task(s) cancelled, {state.drill[0].abortedInFlight} generation(s) aborted.</p> : null}
                        </div>
                      ) : null}
                      {s.signedOff ? (
                        <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-ok">Signed off by {s.signedOff.by} {new Date(s.signedOff.at).toLocaleString()}.</span><Button variant="ghost" disabled={busy} onClick={() => void act("Sign-off revoked.", () => call(`commissioning/steps/${s.id}/revoke`, "POST", {}))}>Revoke sign-off</Button></div>
                      ) : (
                        <div className="grid gap-2 rounded-md border border-border p-2">
                          {s.attestation ? <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={attested[s.id] ?? false} onChange={(e) => setAttested({ ...attested, [s.id]: e.target.checked })} aria-label={`Attest: ${s.attestation}`} /><span>{s.attestation}</span></label> : null}
                          <div className="flex flex-wrap items-end gap-2">
                            <label className="grid min-w-0 gap-1 text-xs">Type SIGN OFF {s.id} to record your sign-off<input className={field} value={phrase[s.id] ?? ""} onChange={(e) => setPhrase({ ...phrase, [s.id]: e.target.value })} aria-label={`Sign-off phrase for ${s.title}`} /></label>
                            <Button disabled={busy || !s.canSignOff || phrase[s.id] !== `SIGN OFF ${s.id}` || (s.attestation !== null && !attested[s.id])} onClick={() => void act(`${s.title} signed off.`, () => call(`commissioning/steps/${s.id}/signoff`, "POST", { confirm: phrase[s.id], attested: attested[s.id] ?? false }))}>Sign off</Button>
                          </div>
                          {!s.canSignOff && s.reason ? <p className="text-xs text-muted">{s.reason}</p> : null}
                        </div>
                      )}
                    </div>
                  ) : null}
                </li>
              ))}
            </ol>
            {msg ? <p role="status" className={`mt-2 text-sm ${msg.tone === "ok" ? "text-ok" : "text-bad"}`}>{msg.text}</p> : null}
            {state.complete ? <p className="mt-2 text-sm text-ok">Every step is signed off. Commission individual capabilities from <Link to="/settings" className="underline">Settings</Link>, one at a time.</p> : null}
          </Panel>
          <Panel title="Environment settings for the host">
            <p className="text-sm text-muted">Choose what you intend to switch on and get the lines for the host's environment. Review every line; nothing is applied from here.</p>
            <fieldset className="mt-2 grid gap-1"><legend className="text-xs text-muted">Switches</legend>
              {state.switches.map((sw) => <label key={sw} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={on.includes(sw)} onChange={(e) => setOn(e.target.checked ? [...on, sw] : on.filter((x) => x !== sw))} aria-label={switchText[sw] ?? sw} />{switchText[sw] ?? sw}</label>)}
            </fieldset>
            <label className="mt-2 grid gap-1 text-sm">Private HTTPS address<input className={field} value={origin} placeholder="https://lenovo.example.ts.net" onChange={(e) => setOrigin(e.target.value)} aria-label="Private HTTPS address" /></label>
            <fieldset className="mt-2 grid gap-1"><legend className="text-xs text-muted">Collectors allowed to report hardware</legend>
              {state.collectors.length === 0 ? <p className="text-xs text-muted">No collector is enrolled yet.</p> : state.collectors.map((c) => <label key={c.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={chosen.includes(c.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, c.id] : chosen.filter((x) => x !== c.id))} aria-label={`${c.name} (${c.platform})`} />{c.name} ({c.platform})</label>)}
            </fieldset>
            <label className="mt-2 grid gap-1 text-sm">Device whose GPU memory counts (needed when more than one reports VRAM)
              <select className={field} value={device} onChange={(e) => setDevice(e.target.value)} aria-label="Hardware device"><option value="">Not needed</option>{state.collectors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </label>
            <Button className="mt-2" disabled={busy} onClick={async () => { try { setEnv(await call<EnvOut>("commissioning/env", "POST", { switches: on, origin, collectorIds: chosen, ...(device ? { hardwareDevice: device } : {}) })); } catch (e) { setEnv({ ok: false, errors: [(e as Error).message] }); } }}>Generate settings</Button>
            {env ? (env.ok ? (
              <div className="mt-2 grid gap-2" data-testid="env-output">
                <textarea readOnly aria-label="Environment settings" className={`${field} font-mono text-xs`} rows={Math.max(3, env.lines.length + 1)} value={env.text} />
                <ul className="grid gap-1 text-xs text-muted">{env.lines.map((l) => <li key={l.line} className="break-words"><code>{l.line.split("=")[0]}</code>: {l.why}</li>)}</ul>
                <ul className="list-disc pl-5 text-xs text-warn">{env.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              </div>
            ) : <ul role="alert" className="mt-2 list-disc pl-5 text-sm text-bad">{env.errors.map((e) => <li key={e}>{e}</li>)}</ul>) : null}
          </Panel>
        </div>
      )}
    </div>
  );
}
