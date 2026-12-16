import { ReadAloud } from "../characters/voice-controls";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { CharacterManifest, CharacterId } from "@/lib/mission/characters/manifest";
import { cast } from "@/lib/mission/characters/cast";
import { characterForRoute, usageFor, type CharacterStatus, type OfficeSnapshot } from "@/lib/mission/characters/office-state";
import { executorOfficeWords } from "@/lib/mission/workers/protocol";
import { CharacterSprite } from "./sprite";
import { CharacterActions } from "./office-actions";
import { SysMonitoring } from "./office-sys-monitoring";
import { SysWindowsSecurity } from "./office-sys-windows-security";
import { SysIncidents } from "./office-sys-incidents";

const vendorOf: Partial<Record<CharacterId, string>> = { claude: "claude", chatgpt: "chatgpt", gemini: "gemini", qwen: "qwen", meta: "meta" };
export const presenceText = { live: "Live", available: "Available", disconnected: "Disconnected", not_connected: "Not connected" } as const;
export const presenceClass = { live: "text-ok", available: "text-fg", disconnected: "text-warn", not_connected: "text-muted" } as const;
const statusText = { demonstrated: "Demonstrated", ready: "Ready", blocked: "Blocked", manual: "By hand only", not_offered: "Not offered" } as const;
const capabilityText = { chat: "Chat", coding_agent: "Coding agent", code_review: "Code review", image_generation: "Images", research: "Research", multimodal_input: "Images and files in", private_local: "Private, local" } as const;
const gb = (b: number | null | undefined) => (b == null ? "unknown" : `${(b / 1024 ** 3).toFixed(1)} GB`);
/** Work done by a coding tool on the desktop worker has a live session view in the Execution Centre. */
const onWorker = (providerId: string) => providerId.startsWith("worker-");
const desktopTool: Partial<Record<CharacterId, { id: string; label: string }>> = { claude: { id: "claude_code", label: "Claude Code" }, chatgpt: { id: "codex", label: "Codex" }, gemini: { id: "gemini", label: "Gemini (Antigravity)" }, grok: { id: "grok", label: "Grok Build" } };
const time = (t: number | null) => (t === null ? "" : new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));

/** A character's profile. Every figure comes from the office snapshot; anything missing says unknown. */
export function OfficeProfile({ manifest, status, snapshot, reducedMotion, onClose }: { manifest: CharacterManifest; status: CharacterStatus; snapshot: OfficeSnapshot | null; reducedMotion: boolean; onClose: () => void }) {
  const c = manifest.characters[status.id]!;
  const member = cast[status.id];
  const sheetRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    sheetRef.current?.querySelector<HTMLButtonElement>("[data-close]")?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); previous?.focus?.(); };
  }, [onClose]);

  const tasks = snapshot ? snapshot.tasks.filter((t) => characterForRoute(t.providerId, t.modelId) === status.id).slice(0, 10) : [];
  const current = snapshot && status.taskId ? snapshot.tasks.find((t) => t.id === status.taskId) : undefined;
  const vendor = vendorOf[status.id];
  const capabilities = snapshot && vendor ? snapshot.capabilities.filter((x) => x.vendor === vendor) : [];
  const usage = snapshot ? usageFor(status.id, snapshot) : null;
  const tool = desktopTool[status.id];
  const desktop = !!tool || status.id === "qwen";
  const worker = snapshot?.workers.find((w) => w.online) ?? snapshot?.workers[0];
  const models = status.id === "qwen"
    ? [...new Set([...(snapshot?.workers.flatMap((w) => w.executors.filter((e) => e.id === "ollama").flatMap((e) => e.models)) ?? []), ...(snapshot?.localModels ?? [])])].filter((m) => m.toLowerCase().startsWith("qwen"))
    : status.id === "ozo" ? (snapshot?.ozo?.warmModel ? [`${snapshot.ozo.warmModel} (loaded)`] : [])
    : tool ? (snapshot?.workers.flatMap((w) => w.executors.filter((e) => e.id === tool.id).map((e) => `${tool.label}: ${executorOfficeWords(e)}`)) ?? [])
    : [];

  return (
    <>
      <div className="office-sheet-backdrop" onClick={onClose} aria-hidden="true" />
      <aside ref={sheetRef} className="office-sheet border-l border-border bg-surface p-5" role="dialog" aria-modal="true" aria-labelledby="office-profile-name">
        <div className="flex items-start gap-3">
          <CharacterSprite manifest={manifest} id={status.id} state={status.state} size={96} pace={member.pace} options={{ reducedMotion }} label={`${c.name}: ${status.reason}`} showSignal={false} dimmed={status.presence === "not_connected"} />
          <div className="min-w-0 flex-1">
            <h2 id="office-profile-name" className="text-xl font-medium">{c.name}</h2>
            <p className="text-sm text-muted">{c.role}{c.designStatus.startsWith("proposed") ? " · proposed design" : ""}</p>
            <p className={`mt-1 text-sm font-medium ${presenceClass[status.presence]}`}>{presenceText[status.presence]}</p>
          </div>
          <Button data-close="" type="button" variant="ghost" onClick={onClose} aria-label={`Close ${c.name}'s profile`}>Close</Button>
        </div>
        <p className="mt-3 text-sm">{status.reason}</p>
        <p className="mt-1 text-xs text-muted">{member.temperament} Personality is presentation only; it grants nothing.</p>

        <section className="mt-4">
          <h3 className="text-sm font-medium">Now</h3>
          {current ? (
            <p className="mt-1 text-sm">{current.title} <span className="text-muted">({current.state.replaceAll("_", " ")}{current.startedAt ? `, since ${time(current.startedAt)}` : ""})</span>
              {onWorker(current.providerId) && <Link to="/executions" search={{ task: current.id }} className="ml-2 text-accent underline">Watch the session</Link>}</p>
          ) : <p className="mt-1 text-sm text-muted">No task.</p>}
          {status.counts.queued + status.counts.waiting > 0 && <p className="text-xs text-muted">{status.counts.queued} queued, {status.counts.waiting} awaiting approval.</p>}
        </section>

        {status.id === "sys" && <SysIncidents signal={snapshot?.sys} />}
        {status.id === "sys" && <SysMonitoring view={snapshot?.monitoring} />}
        {status.id === "sys" && <SysWindowsSecurity view={snapshot?.windowsSecurity} />}

        <ReadAloud key={status.id} character={status.id} text={status.reason} />
        <CharacterActions manifest={manifest} status={status} />

        <section className="mt-4">
          <h3 className="text-sm font-medium">Recent tasks</h3>
          {tasks.length === 0 ? <p className="mt-1 text-sm text-muted">None recorded for {c.name}.</p> : (
            <ul className="mt-1 space-y-1 text-sm">
              {tasks.map((t) => <li key={t.id} className="flex justify-between gap-2">{onWorker(t.providerId) ? <Link to="/executions" search={{ task: t.id }} className="min-w-0 truncate underline decoration-border hover:text-accent">{t.title}</Link> : <span className="min-w-0 truncate">{t.title}</span>}<span className="shrink-0 text-muted">{t.state.replaceAll("_", " ")} {time(t.finishedAt ?? t.startedAt ?? t.createdAt)}</span></li>)}
            </ul>
          )}
        </section>

        <section className="mt-4">
          <h3 className="text-sm font-medium">Capabilities</h3>
          <p className="text-xs text-muted">Shown only from evidence on this host: a tool that reported in, an installed model, approved API costs, or a run that succeeded.</p>
          {status.id === "ozo" ? <p className="mt-1 text-sm">Read-only coordinator: summarises and recommends. Cannot run commands or change anything.</p>
            : status.id === "grok" && !capabilities.length ? <p className="mt-1 text-sm">{models.length ? "Grok Build, xAI's official coding CLI, is installed on the desktop worker. It works once you sign in to it there." : "No authorised integration yet."}</p>
            : (
              <ul className="mt-1 space-y-1 text-sm">
                {capabilities.map((x) => (
                  <li key={x.capability}><span className="font-medium">{capabilityText[x.capability]}</span>: <span className={x.status === "ready" || x.status === "demonstrated" ? "text-ok" : "text-muted"}>{statusText[x.status]}</span>{x.channel !== "none" && <span className="text-muted"> · {x.channel}</span>}
                    {x.detail.length > 0 && x.status !== "not_offered" && <span className="block text-xs text-muted">{x.detail.slice(0, 2).join("; ")}</span>}
                  </li>
                ))}
              </ul>
            )}
        </section>

        <section className="mt-4">
          <h3 className="text-sm font-medium">Models and tools</h3>
          {models.length ? <ul className="mt-1 text-sm">{models.map((m) => <li key={m}>{m}</li>)}</ul> : <p className="mt-1 text-sm text-muted">None reported.</p>}
          <p className="mt-1 text-xs text-muted">{member.channel}</p>
        </section>

        <section className="mt-4">
          <h3 className="text-sm font-medium">Resources and spend</h3>
          {desktop && (worker?.resources ? (
            <p className="mt-1 text-sm">Desktop ({worker.online ? "online" : "offline"}, {worker.resources.mode} mode): RAM free {gb(worker.resources.ramFreeBytes)} of {gb(worker.resources.ramTotalBytes)}, graphics memory free {gb(worker.resources.vramFreeBytes)}, GPU {worker.resources.gpuUtil ?? "unknown"}%.</p>
          ) : <p className="mt-1 text-sm text-muted">The desktop worker has not reported resources.</p>)}
          {(status.id === "ozo" || status.id === "qwen") && <p className="mt-1 text-sm">Shared local model: {snapshot?.inferenceBusy ? "in use" : "free"}.</p>}
          {usage && (
            <p className="mt-1 text-sm">Last 24 hours: {usage.runs} run{usage.runs === 1 ? "" : "s"}, {usage.tokens === null ? "tokens unknown" : `${usage.tokens.toLocaleString()} tokens${usage.tokensPartial ? " (some runs did not report)" : ""}`}, API spend ${usage.apiUsd.toFixed(4)}.</p>
          )}
        </section>
      </aside>
    </>
  );
}
