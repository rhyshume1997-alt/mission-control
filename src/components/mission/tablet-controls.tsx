import { useCallback, useEffect, useState } from "react";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";
import { agentsApi, undecidable, type AgentsState } from "./agent-api";

/** Large-target controls for the tablet: global stop, operating mode and approvals. Operator sessions only. */
export function TabletControls() {
  const session = usePlatformSession();
  const allowed = session.role === "operator" && moduleVisible("agents", session.modules);
  const [state, setState] = useState<AgentsState>();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setState(await agentsApi<AgentsState>("state")); } catch { setState(undefined); } }, []);
  useEffect(() => {
    if (!allowed) return;
    void load();
    const id = setInterval(() => void load(), 10_000);
    return () => clearInterval(id);
  }, [allowed, load]);
  if (!allowed) return <article className="rounded-3xl border border-border bg-surface p-4 sm:col-span-2"><p className="text-sm text-muted">Controls are available to the operator once signed in. Nothing here can be changed from a viewer session.</p></article>;
  if (!state) return <article className="rounded-3xl border border-border bg-surface p-4 sm:col-span-2"><p className="text-sm text-muted">Controls could not be reached. Nothing is shown rather than guessed.</p></article>;
  const act = async (text: string, fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); setNote(text); } catch { setNote("That did not work."); } finally { setBusy(false); await load(); } };
  const stop = state.control.globalStop;
  const pending = state.approvals.filter((a) => a.state === "pending");
  const btn = "min-h-14 rounded-2xl border border-border px-4 text-base disabled:opacity-50";
  return (
    <>
      <article className="rounded-3xl border border-border bg-surface p-4">
        <h2 className="text-lg font-medium">Global stop</h2>
        <p className="mt-1 text-sm text-muted">{stop.engaged ? "Engaged. No agent work can start." : "Not engaged."}</p>
        <button type="button" disabled={busy} className={`${btn} mt-3 w-full ${stop.engaged ? "" : "bg-accent-fill text-accent-fg"}`} onClick={() => void act(stop.engaged ? "Stop released. Nothing restarted." : "Stopped. Unfinished tasks were cancelled.", () => agentsApi("stop", "PUT", { engaged: !stop.engaged, reason: "Tablet" }))}>
          {stop.engaged ? "Release stop" : "Stop everything"}
        </button>
      </article>
      <article className="rounded-3xl border border-border bg-surface p-4">
        <h2 className="text-lg font-medium">Operating mode</h2>
        <p className="mt-1 text-sm text-muted">{state.modes[state.control.mode]?.note}</p>
        <div role="group" aria-label="Operating mode" className="mt-3 grid grid-cols-2 gap-2">
          {Object.entries(state.modes).map(([id, m]) => (
            <button key={id} type="button" aria-pressed={state.control.mode === id} disabled={busy} className={`${btn} ${state.control.mode === id ? "bg-accent-fill text-accent-fg" : ""}`} onClick={() => void act(`Mode set to ${m.label}.`, () => agentsApi("mode", "PUT", { mode: id }))}>{m.label}</button>
          ))}
        </div>
      </article>
      <article className="rounded-3xl border border-border bg-surface p-4 sm:col-span-2">
        <h2 className="text-lg font-medium">Approvals ({pending.length})</h2>
        {pending.length === 0 ? <p className="mt-1 text-sm text-muted">Nothing is waiting for you.</p> : (
          <ul className="mt-2 grid gap-2">{pending.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{a.action.replaceAll("_", " ")} · {a.taskId}</span>
              {undecidable(a) ? <span className="text-muted">{undecidable(a)}</span> : (
                <span className="flex gap-2"><button type="button" disabled={busy} className={btn} onClick={() => void act("Approved for one use.", () => agentsApi(`approvals/${a.id}/decide`, "POST", { grant: true }))}>Approve once</button><button type="button" disabled={busy} className={btn} onClick={() => void act("Denied.", () => agentsApi(`approvals/${a.id}/decide`, "POST", { grant: false }))}>Deny</button></span>
              )}
            </li>
          ))}</ul>
        )}
        {note ? <p role="status" className="mt-2 text-sm">{note}</p> : null}
      </article>
    </>
  );
}
