import { useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession } from "@/lib/mission/platform/client";

type Cap = {
  id: string; area: string; name: string; since: string; summary: string; enable: string; commissionable: boolean; prerequisites: string[]; evidence: string; state: string; on: boolean;
  progress: { acknowledged: number[]; approved: boolean }; gate: { canApprove: boolean; reasons: string[] } | null; confirmation: string | null;
};
type State = { states: string[]; count: Record<string, number>; capabilities: Cap[]; readiness: { id: string; label: string; done: boolean; detail: string; page: string }[]; statement: string };
async function call<T = Record<string, unknown>>(path: string, method = "GET", body?: object): Promise<T> {
  const r = await fetch(`/api/v1/release/${path}`, { method, credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const parsed = (await r.json().catch(() => ({}))) as T & { error?: string; reasons?: string[] };
  if (!r.ok) throw new Error(parsed.reasons?.[0] ?? parsed.error ?? "failed");
  return parsed;
}
const badge: Record<string, string> = { unavailable: "text-subtle", simulated: "text-warn", implemented: "text-info", configured: "text-ok", commissioned: "text-ok" };
const legend: Record<string, string> = {
  unavailable: "Not built in this release.", simulated: "Works only with labelled fixtures or demonstration data.", implemented: "Built and tested. Not switched on.",
  configured: "Switched on by you through a gate or host setting.", commissioned: "Switched on and you recorded an explicit approval.",
};
const field = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";

export function CommissioningCentre() {
  const session = usePlatformSession();
  const allowed = session.role === "operator";
  const [state, setState] = useState<State>();
  const [open, setOpen] = useState("");
  const [confirm, setConfirm] = useState("");
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setState(await call<State>("state")); } catch { setState(undefined); } }, []);
  useEffect(() => { if (allowed) void load(); }, [allowed, load]);
  if (!allowed || !state) return null;
  const act = async (text: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); setMessage({ tone: "ok", text }); } catch (e) { setMessage({ tone: "bad", text: (e as Error).message.replaceAll("_", " ") }); } finally { setBusy(false); await load(); }
  };
  const areas = [...new Set(state.capabilities.map((c) => c.area))];
  return (
    <div className="mt-3 grid min-w-0 grid-cols-1 gap-3 [&>*]:min-w-0" data-testid="commissioning-centre">
      <Panel title="Commissioning sequence">
        <p className="text-sm text-muted">The guided, supervised sequence for the Lenovo host and the RTX 5080 desktop: eleven steps from installation to the emergency stop drill.</p>
        <Link to="/commissioning" className="mt-2 inline-flex h-11 items-center rounded-lg border border-border px-3 text-sm">Open the commissioning sequence</Link>
      </Panel>
      <Panel title="System readiness">
        <ul className="grid gap-1 text-sm">
          {state.readiness.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2">
              <span aria-hidden className={s.done ? "text-ok" : "text-warn"}>{s.done ? "✓" : "○"}</span>
              <span className="min-w-0"><b>{s.label}.</b> <span className="text-muted">{s.detail}</span> {s.done ? null : <Link to={s.page} className="underline">Go</Link>}</span>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title="Capability register">
        <p className="text-sm text-muted">{state.statement}</p>
        <ul aria-label="State meanings" className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
          {state.states.map((s) => <li key={s}><b className={badge[s]}>{s}</b> ({state.count[s]}): {legend[s]}</li>)}
        </ul>
        {message ? <p role="status" className={`mt-2 text-sm ${message.tone === "ok" ? "text-ok" : "text-bad"}`}>{message.text}</p> : null}
        {areas.map((area) => (
          <section key={area} aria-label={area} className="mt-3">
            <h3 className="text-sm font-medium">{area}</h3>
            <ul className="mt-1 grid gap-2">
              {state.capabilities.filter((c) => c.area === area).map((c) => (
                <li key={c.id} className="min-w-0 rounded-md border border-border p-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 break-words font-medium">{c.name}</span>
                    <span className={`text-xs ${badge[c.state]}`}>{c.state}</span>
                  </div>
                  <p className="text-xs text-muted">{c.summary}</p>
                  <p className="text-xs text-subtle">To switch on: {c.enable} · since {c.since} · {c.evidence}</p>
                  {c.commissionable ? (
                    <>
                      <Button className="mt-2" variant="ghost" onClick={() => { setOpen(open === c.id ? "" : c.id); setConfirm(""); }} aria-expanded={open === c.id}>{open === c.id ? "Hide commissioning" : "Commissioning"}</Button>
                      {open === c.id ? (
                        <div className="mt-2 grid gap-2 rounded-md border border-border p-2">
                          <p className="text-xs text-muted">Review each prerequisite yourself, switch the capability on separately, then record your approval. Recording an approval switches nothing on.</p>
                          <ul className="grid gap-1">
                            {c.prerequisites.map((p, i) => (
                              <li key={p} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span className="min-w-0">{c.progress.acknowledged.includes(i) ? "✓ " : "○ "}{p}</span>
                                {c.progress.acknowledged.includes(i) ? null : <Button disabled={busy} onClick={() => void act("Prerequisite reviewed.", () => call(`commissioning/${c.id}/prerequisites`, "POST", { index: i }))}>I reviewed this</Button>}
                              </li>
                            ))}
                          </ul>
                          {c.gate && !c.gate.canApprove ? <ul className="list-disc pl-5 text-xs text-warn">{c.gate.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
                          {c.progress.approved ? (
                            <Button disabled={busy} onClick={() => void act("Approval revoked.", () => call(`commissioning/${c.id}/revoke`, "POST", {}))}>Revoke approval</Button>
                          ) : (
                            <div className="flex flex-wrap items-end gap-2">
                              <label className="grid min-w-0 gap-1 text-xs">Type {c.confirmation} to approve<input className={field} value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
                              <Button disabled={busy || !c.gate?.canApprove || confirm !== c.confirmation} onClick={() => void act("Commissioning approval recorded. Nothing was switched on.", () => call(`commissioning/${c.id}/approve`, "POST", { confirm }))}>Record approval</Button>
                            </div>
                          )}
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </Panel>
    </div>
  );
}
