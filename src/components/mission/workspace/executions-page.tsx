import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, CircleStop, MessageSquare, TerminalSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ApiError, portrait, ws } from "@/lib/mission/workspace/client";
import { Markdown } from "./markdown";

type Tool = "claude_code" | "codex" | "gemini" | "grok" | "chatgpt" | "opencode";
type ExecutionRow = {
  id: string; chatId: string; replyId: string | null; rootTaskId: string; objective: string; project: string; repo: string | null; profile: "read_only" | "research" | "develop";
  author: Tool; reviewer: Tool | "none"; state: "running" | "delivered" | "stopped"; createdAt: number; updatedAt: number;
  review?: string | null; steps?: { taskId: string; title: string; tool: Tool | null; state: string; startedAt: number | null; finishedAt: number | null }[];
};
type Step = {
  taskId: string; title: string; providerId: string; tool: Tool | null; state: string; note: string; createdAt: number; startedAt: number | null; finishedAt: number | null;
  output: string | null; tokens: number | null; costBasis: string | null; reservedTokens?: number | null; reservationBasis?: string | null; sessions: { tool: Tool; id: string }[]; activity: { attempt: number; line: string; at: number }[];
  /** Why the step is not moving, when the desktop side explains it (no worker online, the tool missing, the worker gone quiet). */
  waiting?: string | null;
};
type Detail = { execution: ExecutionRow; review: { id: string; state: string; phase: string; revisions: number; note: string; verdict: unknown; history: { at: number; taskId: string; step: string; detail: string }[] } | null; steps: Step[] };

export const toolLabel: Record<Tool, string> = { claude_code: "Claude Code", codex: "Codex", gemini: "Gemini (Antigravity)", grok: "Grok Build", chatgpt: "ChatGPT", opencode: "OpenCode (local Qwen)" };
export const toolCharacter: Record<Tool, string> = { claude_code: "claude", codex: "chatgpt", gemini: "gemini", grok: "grok", chatgpt: "chatgpt", opencode: "qwen" };
const stateLabel: Record<string, string> = { queued: "Waiting for the desktop", running: "Working", succeeded: "Done", done: "Done", failed: "Failed", cancelled: "Stopped", timed_out: "Timed out", delivered: "Delivered to the chat", stopped: "Stopped" };
const tone = (s: string) => (s === "succeeded" || s === "done" || s === "delivered" ? "text-ok" : s === "failed" || s === "timed_out" ? "text-bad" : s === "running" ? "text-accent" : "text-muted");
const reviewLabel: Record<string, string> = { in_progress: "In progress", accepted: "Accepted by the reviewer", awaiting_owner: "Needs your decision", owner_accepted: "You accepted it", owner_rejected: "You rejected it" };
const roleOf = (s: Step, i: number) => (i === 0 ? "Work" : /^Revision \d+:/.test(s.title) ? "Revision" : /^Review/.test(s.title) ? "Independent review" : "Step");
const clock = (t: number) => new Date(t).toLocaleTimeString();

/** The Execution Centre: every delegated run, each agent session, its live activity, the hand-offs and the finished work. */
export function ExecutionsPage({ executionId, task }: { executionId?: string; task?: string }) {
  const [rows, setRows] = useState<ExecutionRow[] | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    if (!task || executionId || !rows) return;
    const hit = rows.find((e) => e.rootTaskId === task || (e.steps ?? []).some((s) => s.taskId === task));
    if (hit) void navigate({ to: "/executions/$executionId", params: { executionId: hit.id }, replace: true });
  }, [task, executionId, rows, navigate]);
  const [error, setError] = useState<string | null>(null);
  const load = () => ws<{ executions: ExecutionRow[] }>("GET", "executions").then((r) => { setRows(r.executions); setError(null); }).catch((e: unknown) => setError(e instanceof ApiError && e.code === "not_available" ? e.message : "Could not load executions."));
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(t);
  }, []);
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[20rem_1fr] [&>*]:min-w-0">
      <div className="flex flex-col gap-4">
        <div>
          <h1 className="text-2xl font-medium tracking-tight">Execution</h1>
          <p className="text-sm text-muted">Work your chats handed to the coding agents on your desktop. One does the work, a tool from another company reviews it, and the result goes back to the chat. Start one from any chat by turning on “Agents”.</p>
        </div>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <nav aria-label="Executions" className="flex flex-col gap-1">
          {rows === null && !error && <p className="text-sm text-muted">Loading…</p>}
          {rows?.length === 0 && <p className="text-sm text-muted">Nothing has been handed over yet.</p>}
          {rows?.map((e) => (
            <Link key={e.id} to="/executions/$executionId" params={{ executionId: e.id }} aria-current={e.id === executionId ? "page" : undefined}
              className={cn("rounded-lg px-3 py-2", e.id === executionId ? "bg-nav-active" : "hover:bg-surface-2")}>
              <span className="block truncate text-sm">{e.objective}</span>
              <span className="flex items-center gap-1 text-[11px]">
                {(e.steps ?? []).map((s) => s.tool && <img key={s.taskId} src={portrait(toolCharacter[s.tool])} alt={toolLabel[s.tool]} title={`${toolLabel[s.tool]}: ${stateLabel[s.state] ?? s.state}`} className={cn("size-4 rounded-full object-cover object-top", s.state === "running" && "ring-2 ring-accent")} />)}
                <span className={cn("ml-1", tone(e.state))}>{e.state === "running" ? (e.steps?.some((s) => s.state === "running") ? "Working" : "Waiting") : stateLabel[e.state]}</span>
                <span className="text-subtle"> · {new Date(e.createdAt).toLocaleString()}</span>
              </span>
            </Link>
          ))}
        </nav>
      </div>
      <div className="min-w-0">{executionId ? <ExecutionDetail key={executionId} id={executionId} onChanged={() => void load()} /> : <p className="mt-16 text-center text-sm text-muted">Choose a run to watch it.</p>}</div>
    </div>
  );
}

function ExecutionDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const [note, setNote] = useState("");
  const [noteState, setNoteState] = useState<string | null>(null);
  const term = useRef<HTMLPreElement>(null);
  const load = () => ws<Detail>("GET", `executions/${id}`).then((r) => { setD(r); setError(null); }).catch((e: unknown) => setError(e instanceof ApiError && e.status === 404 ? "This run does not exist." : "Could not load the run."));
  useEffect(() => { void load(); }, [id]);
  useEffect(() => {
    if (!d || d.execution.state !== "running") return;
    const t = window.setTimeout(() => void load(), 1500);
    return () => window.clearTimeout(t);
  }, [d]);
  // Follow the agent that is working now, unless the owner picked a session by hand.
  const running = d?.steps.find((s) => s.state === "running") ?? null;
  const shown = d?.steps.find((s) => s.taskId === tab) ?? (follow ? running : null) ?? d?.steps[d.steps.length - 1] ?? null;
  useEffect(() => { if (term.current) term.current.scrollTop = term.current.scrollHeight; }, [shown?.activity.length, shown?.taskId]);
  if (error) return <p role="alert" className="text-sm text-bad">{error}</p>;
  if (!d) return <p className="text-sm text-muted">Loading…</p>;
  const e = d.execution;
  const stop = async () => {
    if (!window.confirm("Stop this run? The agent working now is stopped; finished steps are kept.")) return;
    await ws("POST", `executions/${id}/cancel`, {});
    await load();
    onChanged();
  };
  const sendNote = async () => {
    setNoteState("Sending…");
    try {
      const r = await ws<{ next: "review" | "revision" }>("POST", `executions/${id}/note`, { text: note });
      setNote("");
      setNoteState(`Added. The ${r.next === "review" ? "reviewer" : "next revision"} will read it as part of your brief.`);
      await load();
    } catch (err) {
      setNoteState(err instanceof ApiError && err.message ? err.message : "Could not add the note.");
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <header className="rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-medium break-words">{e.objective}</h2>
            <p className={cn("text-sm", tone(e.state))}>{stateLabel[e.state]}{d.review ? ` · ${reviewLabel[d.review.state] ?? d.review.state}` : ""}</p>
          </div>
          <div className="flex gap-2">
            <Link to="/c/$chatId" params={{ chatId: e.chatId }} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm hover:bg-surface-2"><MessageSquare className="size-4" />Open the chat</Link>
            {e.state === "running" && <button type="button" onClick={() => void stop()} className="inline-flex h-9 items-center gap-2 rounded-lg border border-bad px-3 text-sm text-bad"><CircleStop className="size-4" />Stop</button>}
          </div>
        </div>
        <p className="mt-2 text-xs text-subtle">
          {e.profile === "read_only" ? "Read-only: the agents may read and search files, nothing else." : e.profile === "research" ? "Research: the agents may search and read the web and read files. No edits, no commands, no browser control." : "Development: edits are allowed only inside this run's own git branch. Nothing is pushed."}
          {e.repo ? ` Repository: ${e.repo}.` : ""} Uses your Claude and ChatGPT plan sign-ins on the desktop; no API charge is recorded.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <AgentChip tool={e.author} role="does the work" />
          {e.reviewer !== "none" && <><ArrowRight className="size-3 text-subtle" /><AgentChip tool={e.reviewer} role="reviews independently" /></>}
          <ArrowRight className="size-3 text-subtle" />
          <ArrowRight className="size-3 text-subtle" />
          <span className="rounded-lg bg-surface-2 px-2 py-1.5">Result back to the chat</span>
        </div>
        {e.state === "running" && (
          <form className="mt-3 flex flex-col gap-2" onSubmit={(ev) => { ev.preventDefault(); void sendNote(); }}>
            <label htmlFor="exec-note" className="text-xs font-medium">Note for the next agent</label>
            <div className="flex flex-wrap gap-2">
              <input id="exec-note" value={note} onChange={(ev) => setNote(ev.target.value)} maxLength={1000} placeholder="For example: only use sources from 2026" className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 text-sm" />
              <button type="submit" disabled={note.trim().length < 3} className="inline-flex h-9 items-center rounded-lg border border-border px-3 text-sm hover:bg-surface-2 disabled:opacity-50">Add note</button>
            </div>
            <p className="text-xs text-subtle" aria-live="polite">{noteState ?? "The agent working now cannot read it. The next step (the review, or a revision) gets it as part of your brief. To change course now, stop and start again."}</p>
          </form>
        )}
      </header>

      <section aria-label="Sessions">
        <div role="tablist" aria-label="Agent sessions" className="flex flex-wrap gap-1">
          {d.steps.map((s, i) => (
            <button key={s.taskId} type="button" role="tab" aria-selected={shown?.taskId === s.taskId} onClick={() => { setTab(s.taskId); setFollow(false); }}
              className={cn("inline-flex items-center gap-2 rounded-t-lg border border-b-0 px-3 py-1.5 text-xs", shown?.taskId === s.taskId ? "border-border bg-surface" : "border-transparent text-muted hover:bg-surface-2")}>
              {s.tool && <img src={portrait(toolCharacter[s.tool])} alt="" className="size-5 rounded-full object-cover object-top" />}
              <span>{s.tool ? toolLabel[s.tool] : s.providerId} · {roleOf(s, i)}</span>
              <span className={tone(s.state)}>{s.state === "running" ? "●" : ""}</span>
            </button>
          ))}
          {tab && <button type="button" onClick={() => { setTab(null); setFollow(true); }} className="ml-auto text-xs text-muted underline">Follow the active agent</button>}
        </div>
        {shown && (
          <div className="rounded-b-xl rounded-tr-xl border border-border bg-surface p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-subtle tabular-nums">
              <span>
                <span className={tone(shown.state)}>{stateLabel[shown.state] ?? shown.state}</span>
                {shown.sessions.map((x) => <span key={x.id}> · session <code>{x.id}</code></span>)}
                {shown.startedAt ? ` · started ${clock(shown.startedAt)}` : ""}{shown.finishedAt ? ` · finished ${clock(shown.finishedAt)}` : ""}
                {shown.tokens !== null ? ` · ${shown.tokens.toLocaleString("en-GB")} tokens used` : ""}
                {shown.reservedTokens != null ? <span title={shown.reservationBasis ?? "Set by the owner"}> · {shown.reservedTokens.toLocaleString("en-GB")} reserved{shown.reservationBasis?.includes("measured:") ? " (from measured runs)" : shown.reservationBasis ? " (estimated)" : ""}</span> : null}
              </span>
              <span>task {shown.taskId}</span>
            </div>
            {shown.waiting && <p role="status" className="mb-2 rounded-lg border border-border px-3 py-2 text-xs text-warn">{shown.waiting}</p>}
            <div className="mb-1 flex items-center gap-1 text-xs font-medium"><TerminalSquare className="size-3.5" />Live activity</div>
            <pre ref={term} aria-live="polite" className="max-h-80 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
              {shown.activity.length === 0 ? (shown.state === "queued" ? "Waiting for the desktop worker to pick this up. It starts when the desktop has enough free memory." : "No activity recorded.") : shown.activity.map((a) => `${clock(a.at)}  ${a.line}`).join("\n")}
            </pre>
            {shown.output && (
              <div className="mt-3">
                <h4 className="mb-1 text-xs font-medium">{shown.tool ? toolLabel[shown.tool] : "Agent"} finished with</h4>
                <div className="rounded-lg border border-border p-3 text-sm"><Markdown text={shown.output} /></div>
              </div>
            )}
            {!shown.output && shown.note && <p className="mt-2 text-xs text-bad">{shown.note}</p>}
          </div>
        )}
      </section>

      {d.review && (
        <section aria-label="Hand-offs between agents">
          <h3 className="mb-2 text-sm font-semibold">Hand-offs between agents</h3>
          <ol className="flex flex-col gap-1 text-xs text-muted">
            {d.review.history.map((h, i) => <li key={i}><span className="tabular-nums text-subtle">{clock(h.at)}</span> · {h.step === "owner_note" ? <><strong>Your note:</strong> {h.detail}</> : h.detail}</li>)}
          </ol>
        </section>
      )}
    </div>
  );
}

function AgentChip({ tool, role }: { tool: Tool; role: string }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-lg bg-surface-2 px-2 py-1.5">
      <img src={portrait(toolCharacter[tool])} alt="" className="size-6 rounded-full object-cover object-top" />
      <span><span className="font-medium">{toolLabel[tool]}</span> <span className="text-muted">{role}</span></span>
    </span>
  );
}
