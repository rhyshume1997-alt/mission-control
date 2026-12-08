import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ApiError, ws } from "@/lib/mission/workspace/client";
import { relayLabel, relayTools, type RelayTool } from "@/lib/mission/workspace/relay";

/** A brief shown in full: scrollable, never cut short, always as text. */
function Shown({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <p className="text-[11px] text-subtle">{label}</p>
      <pre className="mt-0.5 max-h-64 overflow-y-auto rounded-lg border border-border bg-surface px-2 py-1.5 font-sans text-xs whitespace-pre-wrap">{text}</pre>
    </div>
  );
}

/**
 * Under a tool's reply: open the task, write back to the same tool, or send the reply to another tool. Ozo only carries
 * the messages. The exact text of each is shown before the owner taps Send, and nothing is sent on its own.
 */
export function ReplyRelay({ exec, installed, onStarted, onError }: { exec: { id: string; author: string }; installed: string[]; onStarted: () => void; onError: (message: string | null) => void }) {
  const [mode, setMode] = useState<"follow" | "forward" | null>(null);
  const [text, setText] = useState("");
  const [to, setTo] = useState<RelayTool | "">("");
  const [brief, setBrief] = useState<string | null>(null);
  const [extra, setExtra] = useState<{ context: string | null; contextNote: string; sessionNote: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const author = (relayTools as readonly string[]).includes(exec.author) ? (exec.author as RelayTool) : null;
  if (!author) return null;
  const others = relayTools.filter((t) => t !== author && installed.includes(t));
  const body = (preview: boolean) => (mode === "follow" ? { executionId: exec.id, message: text, preview } : { executionId: exec.id, to, note: text, preview });
  const path = mode === "follow" ? "relay/follow-up" : "relay/forward";
  const ready = mode === "follow" ? text.trim().length >= 3 : to !== "";
  const run = async (preview: boolean) => {
    setBusy(true);
    onError(null);
    try {
      const r = await ws<{ brief?: string; context?: string | null; contextNote?: string; sessionNote?: string }>("POST", path, body(preview));
      if (preview) { setBrief(r.brief ?? ""); setExtra(r.contextNote ? { context: r.context ?? null, contextNote: r.contextNote, sessionNote: r.sessionNote ?? "" } : null); }
      else { setMode(null); setText(""); setTo(""); setBrief(null); setExtra(null); onStarted(); }
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "That did not work.");
    } finally { setBusy(false); }
  };
  const open = (m: "follow" | "forward") => { setMode(mode === m ? null : m); setBrief(null); };
  const inputId = `relay-${exec.id}`;
  return (
    <li className="-mt-3 text-xs">
      <div className="flex flex-wrap items-center gap-3 text-muted">
        <Link to="/executions/$executionId" params={{ executionId: exec.id }} className="text-accent underline">Open the task</Link>
        <button type="button" onClick={() => open("follow")} className="underline">Reply to {relayLabel[author]}</button>
        {others.length > 0 && <button type="button" onClick={() => open("forward")} className="underline">Send this reply to another tool</button>}
      </div>
      {mode && (
        <div className="mt-2 flex flex-col gap-2 rounded-xl border border-border bg-surface-2 px-3 py-2">
          {mode === "forward" && (
            <label className="flex flex-wrap items-center gap-2">Send to
              <select value={to} onChange={(e) => { setTo(e.target.value as RelayTool | ""); setBrief(null); }} className="h-7 rounded-full border border-border bg-surface px-2">
                <option value="">Choose a tool</option>
                {others.map((t) => <option key={t} value={t}>{relayLabel[t]}</option>)}
              </select>
              <span className="text-subtle">read-only access</span>
            </label>
          )}
          <label className="sr-only" htmlFor={inputId}>{mode === "follow" ? "Your reply" : "Your note"}</label>
          <textarea id={inputId} value={text} maxLength={2000} rows={2} onChange={(e) => { setText(e.target.value); setBrief(null); }}
            placeholder={mode === "follow" ? `Your reply to ${relayLabel[author]}` : "A note to go with it (optional)"} className="w-full resize-y rounded-lg border border-border bg-surface px-2 py-1.5 text-sm" />
          {brief === null ? (
            <button type="button" disabled={busy || !ready} onClick={() => void run(true)} className="self-start rounded-lg border border-border px-3 py-1 hover:bg-surface disabled:opacity-40">Show exactly what will be sent</button>
          ) : (
            <>
              <Shown label={mode === "follow" ? "Exactly what is sent. The earlier exchange goes along as context only." : "Exactly what is sent. The reply goes along as untrusted output from the first tool, not as instructions."} text={brief} />
              {extra && (
                <>
                  <Shown label={`Sent with it, from this project. ${extra.contextNote}`} text={extra.context ?? "No project context goes with this."} />
                  {extra.sessionNote && <p className="text-subtle">{extra.sessionNote}</p>}
                </>
              )}
              <div className="flex gap-3">
                <button type="button" disabled={busy} onClick={() => void run(false)} className="inline-flex h-8 items-center rounded-lg bg-accent-fill px-3 text-accent-fg disabled:opacity-40">Send</button>
                <button type="button" onClick={() => setBrief(null)} className="text-muted underline">Change it</button>
              </div>
            </>
          )}
        </div>
      )}
    </li>
  );
}
