import { useCallback, useEffect, useRef, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";
import { executorUnverifiedNote } from "@/lib/mission/workers/protocol";

/**
 * The desktop worker: enrol it with a single-use token, see whether it is online and what it reports, read job logs and
 * revoke it. The worker pulls approved jobs; nothing here starts a job or grants it anything.
 */
type Worker = {
  id: string; name: string; createdAt: number; revokedAt: number | null; lastSeen: number | null; online: boolean; upgradeNeeded?: boolean;
  resources: { ramFreeBytes: number; ramTotalBytes: number; vramFreeBytes: number | null; vramTotalBytes: number | null; gpuUtil: number | null; mode: string } | null;
  executors: { id: string; version: string | null; verified: boolean; reason?: string; models: string[] }[] | null;
  leases: { leaseId: string; taskId: string; attempt: number; executor: string; expiresAt: number }[];
};

async function workersApi<T>(path: string, method = "GET"): Promise<T> {
  const response = await fetch(`/api/v1/workers${path}`, { method, credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });
  const parsed = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(parsed.error ?? "failed");
  return parsed;
}
const gb = (b: number | null) => (b === null ? "unknown" : `${(b / 1024 ** 3).toFixed(1)} GB`);

export function WorkersPanel() {
  const session = usePlatformSession();
  const allowed = session.role === "operator" && moduleVisible("agents", session.modules);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [token, setToken] = useState<{ token: string; expiresAt: number } | null>(null);
  const [logs, setLogs] = useState<{ taskId: string; lines: { attempt: number; line: string }[] } | null>(null);
  const [error, setError] = useState("");
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await workersApi<{ workers: Worker[] }>("");
      if (alive.current) { setWorkers(next.workers); setError(""); }
    } catch { if (alive.current) setError("Could not load the workers."); }
  }, []);
  useEffect(() => {
    alive.current = true;
    if (!allowed) return;
    void load();
    const timer = setInterval(() => void load(), 15_000);
    return () => { alive.current = false; clearInterval(timer); };
  }, [allowed, load]);
  if (!allowed) return null;

  const enrol = async () => {
    try { setToken(await workersApi<{ token: string; expiresAt: number }>("/enrolment", "POST")); } catch { setError("Could not create an enrolment token."); }
  };
  const revoke = async (id: string) => {
    if (!window.confirm("Revoke this worker? Its credential stops working at once and its jobs go back to the queue.")) return;
    try { await workersApi(`/${id}/revoke`, "POST"); await load(); } catch { setError("Could not revoke the worker."); }
  };
  const showLogs = async (taskId: string) => {
    try { setLogs(await workersApi<{ taskId: string; lines: { attempt: number; line: string }[] }>(`/jobs/${taskId}/logs`)); } catch { setError("Could not load the log."); }
  };

  return (
    <Panel title="Desktop worker">
      <p className="text-sm text-muted">
        The desktop pulls approved jobs from here over Tailscale. Claude Code and Codex only run tasks you started yourself. Jobs need the
        execute gate and the host switch <code>MC_AGENTS_WORKER_LIVE</code>.
      </p>
      {error && <p role="alert" className="mt-2 text-sm text-bad">{error}</p>}
      <ul className="mt-3 space-y-3">
        {workers.length === 0 && <li className="text-sm text-muted">No worker enrolled yet.</li>}
        {workers.map((w) => (
          <li key={w.id} className="rounded-md border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{w.name} <span className="text-xs text-muted">{w.id}</span></span>
              <span className={`text-sm ${w.revokedAt ? "text-bad" : w.online ? "text-ok" : "text-warn"}`}>{w.revokedAt ? "Revoked" : w.online ? "Online" : "Offline"}</span>
            </div>
            {w.upgradeNeeded && !w.revokedAt && (
              <p role="status" className="mt-1 text-sm text-warn">This worker is out of date: it does not check with Mission Control just before it starts a tool, so it is given no jobs. Update it to the current version.</p>
            )}
            {w.resources && (
              <p className="mt-1 text-sm text-muted">
                {w.resources.mode} mode · RAM free {gb(w.resources.ramFreeBytes)} of {gb(w.resources.ramTotalBytes)} · graphics memory free {gb(w.resources.vramFreeBytes)} · GPU {w.resources.gpuUtil ?? "unknown"}%
              </p>
            )}
            {w.executors && w.executors.length > 0 && (
              <p className="mt-1 text-sm text-muted">Executors: {w.executors.map((e) => `${e.id}${executorUnverifiedNote(e)}`).join(", ")}</p>
            )}
            {w.leases.map((l) => (
              <p key={l.leaseId} className="mt-1 text-sm">
                Running {l.executor} for task {l.taskId} (attempt {l.attempt}){" "}
                <Button type="button" variant="ghost" onClick={() => void showLogs(l.taskId)}>Log</Button>
              </p>
            ))}
            {!w.revokedAt && <Button type="button" variant="ghost" className="mt-2" onClick={() => void revoke(w.id)}>Revoke</Button>}
          </li>
        ))}
      </ul>
      <div className="mt-3">
        <Button type="button" onClick={() => void enrol()}>Create enrolment token</Button>
        {token && (
          <p className="mt-2 break-all text-sm">
            Single use, valid until {new Date(token.expiresAt).toLocaleTimeString()}: <code>{token.token}</code>. Paste it into the worker's
            <code> enrol</code> command on the desktop. It is not shown again.
          </p>
        )}
      </div>
      {logs && (
        <div className="mt-3">
          <p className="text-sm font-medium">Log for {logs.taskId} (worker output, untrusted)</p>
          <pre className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border p-2 text-xs">{logs.lines.map((l) => `[${l.attempt}] ${l.line}`).join("\n") || "No lines yet."}</pre>
        </div>
      )}
    </Panel>
  );
}
