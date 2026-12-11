import { useCallback, useEffect, useState } from "react";
import { agentsApi } from "../agent-api";
import { ApiError, ws } from "@/lib/mission/workspace/client";
import { modes } from "@/lib/mission/agents/modes";
import { policyProjects, type Executor } from "@/lib/mission/workspace/ozo-policy";
import { compatibleTools, workKindLabel, workKindsForForm, type Alternative, type ClarificationDraft, type Draft, type NoteDraft, type WorkDraft, type WorkKindForm } from "@/lib/mission/workspace/ozo-draft";

const toolNames: Record<string, string> = { claude: "Claude Code", codex: "Codex", gemini: "Gemini", grok: "Grok" };
/** The approval the server recorded from an explicit submission. It carries the exact words and nothing else the owner has not seen. */
export type Submitted = { id: string; expiresAt: number; project: string; summary: string; operation: "delegate" | "note"; text: string };

/** A question, with its fixed options. Nothing is prepared or recorded until the owner opens the form and submits it. */
export function OzoClarificationCard({ draft, onChoose, onFill, onPrompt, onPlain, onClose }: { draft: ClarificationDraft; onChoose: (pick: { clarificationId: string; value: string }) => void; onFill: () => void; onPrompt: () => void; onPlain: () => void; onClose: () => void }) {
  const c = draft.clarify;
  return (
    <section aria-label="Ozo's question" className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
      <h3 className="font-medium">Ozo needs to know</h3>
      <p className="mt-1">{draft.question}</p>
      {c && c.options.length > 0 && c.id && (
        <div role="group" aria-label={c.missing === "executor" ? "Choose a tool" : "Choose a project"} className="mt-3 flex flex-wrap gap-2 text-xs">
          {c.options.map((o) => <button key={o.value} type="button" onClick={() => onChoose({ clarificationId: c.id!, value: o.value })} className="inline-flex h-8 items-center rounded-lg border border-border px-3">{o.label}</button>)}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
        {draft.prefill && <button type="button" onClick={onFill} className="inline-flex h-8 items-center rounded-lg border border-border px-3">Fill in the form myself</button>}
        {draft.localPrompt && <button type="button" onClick={onPrompt} className="inline-flex h-8 items-center rounded-lg bg-accent-fill px-3 text-accent-fg">Prepare a prompt to copy</button>}
        <button type="button" onClick={onPlain} className="text-muted underline">Send it as an ordinary message</button>
        <button type="button" onClick={onClose} className="text-muted underline">Dismiss</button>
      </div>
    </section>
  );
}

/** The card for a recorded approval. This is the only Approve button: it carries the proposal id and nothing else. */
export function OzoApprovalCard({ proposal, onApprove, onClose }: { proposal: Submitted; onApprove: (id: string) => void; onClose: () => void }) {
  return (
    <section aria-label="Ozo's approval" className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
      <h3 className="font-medium">Waiting for your approval</h3>
      <p className="mt-1">{proposal.summary}</p>
      <p className="mt-1 text-xs text-muted">This was recorded when you submitted the form. It can be approved once and expires after ten minutes. {proposal.operation === "note" ? "A note starts nothing and schedules no reminder." : "Read-only access."}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
        <button type="button" onClick={() => onApprove(proposal.id)} className="inline-flex h-8 items-center rounded-lg bg-accent-fill px-3 text-accent-fg">Approve</button>
        <button type="button" onClick={onClose} className="text-muted underline">Dismiss</button>
      </div>
    </section>
  );
}

type Initial = { operation: "work" | "note"; project: string; workKind: WorkKindForm | ""; executor: string; description: string; forwardedExecutionId: string | null; unavailable: string | null; alternatives: Alternative[] };
const initialOf = (d: WorkDraft | NoteDraft | null, prefill?: ClarificationDraft["prefill"]): Initial => {
  if (d?.kind === "note_draft") return { operation: "note", project: d.project, workKind: "", executor: "", description: d.description, forwardedExecutionId: null, unavailable: null, alternatives: [] };
  if (d?.kind === "work_draft") return { operation: "work", project: d.project ?? "", workKind: d.workKind ?? "", executor: d.executor ?? "", description: d.description, forwardedExecutionId: d.forwardedExecutionId, unavailable: d.unavailable, alternatives: d.alternatives };
  return { operation: "work", project: prefill?.project ?? "", workKind: prefill?.workKind ?? "", executor: prefill?.executor ?? "", description: prefill?.description ?? "", forwardedExecutionId: null, unavailable: null, alternatives: [] };
};

/**
 * The editable work draft (also the permanent "New work" form, with nothing prefilled). Fields are chosen from lists; the description is free text and is judged
 * again on the server. Nothing is submitted until the owner presses the button, and nothing starts until they approve the card that comes back.
 */
export function OzoDraftForm({ chatId, draft, prefill, open, onSubmitted, onPlain, onClose }: { chatId: string; draft: WorkDraft | NoteDraft | null; prefill?: ClarificationDraft["prefill"]; open?: boolean; onSubmitted: (p: Submitted) => void; onPlain?: () => void; onClose?: () => void }) {
  const start = initialOf(draft, prefill);
  const [operation, setOperation] = useState(start.operation);
  const [project, setProject] = useState(start.project);
  const [workKind, setWorkKind] = useState<WorkKindForm | "">(start.workKind);
  const [executor, setExecutor] = useState(start.executor);
  const [description, setDescription] = useState(start.description);
  const [err, setErr] = useState<string | null>(null);
  const [held, setHeld] = useState<Record<string, string>>({});
  useEffect(() => { ws<{ restricted: Record<string, string> }>("GET", "relay/clearance").then((r) => setHeld(r.restricted), () => setHeld({})); }, []);
  const compatible = workKind ? compatibleTools(workKind) : [];
  const chosen = compatible.includes(executor as Executor) ? executor : "";
  const unavailable = operation === "work" && chosen && held[chosen] ? `Submission unavailable: ${held[chosen]}` : operation === "work" && draft?.kind === "work_draft" && draft.unavailable && chosen === draft.executor ? draft.unavailable : null;
  const alternatives: Alternative[] = unavailable ? workKindsForForm.filter((k) => k !== workKind).flatMap((k) => compatibleTools(k).filter((e) => !held[e]).map((e) => ({ workKind: k, executor: e, label: `${workKindLabel[k]} with ${toolNames[e]}` }))) : [];
  const minLength = operation === "note" ? 3 : start.forwardedExecutionId ? 0 : 10;
  const reason = !project ? "Choose a project." : operation === "work" && !workKind ? "Choose the kind of work." : operation === "work" && !chosen ? "Choose a tool." : unavailable ?? (description.trim().length < minLength ? "Say what you want in a little more detail." : null);
  const submit = () => {
    setErr(null);
    const body = operation === "note" ? { operation, chatId, project, description, access: "read_only" } : { operation, chatId, project, workKind, executor: chosen, description, access: "read_only", ...(start.forwardedExecutionId ? { forwardedExecutionId: start.forwardedExecutionId } : {}) };
    ws<{ id: string; expiresAt: number; project: string; summary: string; operation: "delegate" | "note"; text: string }>("POST", "relay/submit-work", body).then((p) => { onSubmitted(p); }, (e) => setErr(e instanceof ApiError ? e.message : "That was not accepted. Check each choice and try again."));
  };
  const field = "h-9 rounded-lg border border-border bg-surface px-2 text-sm";
  const form = (
    <form className="mt-3 grid gap-3" onSubmit={(e) => { e.preventDefault(); if (!reason) submit(); }}>
      <label className="grid gap-1 text-xs">What is it
        <select value={operation} onChange={(e) => setOperation(e.target.value as "work" | "note")} className={field}><option value="work">Work for a tool (read only)</option><option value="note">A personal note</option></select>
      </label>
      <label className="grid gap-1 text-xs">Project
        <select value={project} onChange={(e) => setProject(e.target.value)} className={field}><option value="">Choose a project</option>{policyProjects.map((p) => <option key={p} value={p}>{p}</option>)}</select>
      </label>
      {operation === "work" && (<>
        <label className="grid gap-1 text-xs">Kind of work
          <select value={workKind} onChange={(e) => setWorkKind(e.target.value as WorkKindForm | "")} className={field}><option value="">Choose the kind of work</option>{workKindsForForm.map((k) => <option key={k} value={k}>{workKindLabel[k]}</option>)}</select>
        </label>
        <label className="grid gap-1 text-xs">Tool
          <select value={chosen} onChange={(e) => setExecutor(e.target.value)} className={field}><option value="">Choose a tool</option>{compatible.map((e) => <option key={e} value={e}>{toolNames[e]}{held[e] ? " (not cleared)" : ""}</option>)}</select>
        </label>
      </>)}
      <label className="grid gap-1 text-xs">{operation === "note" ? "The note" : start.forwardedExecutionId ? "Your note to send with the last reply" : "What do you want done?"}
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={4000} className="rounded-lg border border-border bg-surface px-2 py-1.5 text-sm" />
      </label>
      <p className="text-xs text-muted">Access: read only. {operation === "note" ? "A note starts nothing." : "Ozo never edits files for you here."} Nothing starts until you approve the card that comes back.</p>
      {unavailable && <p role="alert" className="text-xs text-bad">{unavailable}</p>}
      {alternatives.length > 0 && (
        <div role="group" aria-label="Operations you can choose instead" className="flex flex-wrap gap-2 text-xs">
          {alternatives.map((a) => <button key={`${a.workKind}-${a.executor}`} type="button" onClick={() => { setWorkKind(a.workKind); setExecutor(a.executor); }} className="inline-flex h-8 items-center rounded-lg border border-border px-3">{a.label}</button>)}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <button type="submit" disabled={reason !== null} title={reason ?? undefined} className="inline-flex h-8 items-center rounded-lg bg-accent-fill px-3 text-accent-fg disabled:opacity-50">Submit for approval</button>
        {reason && <span className="text-muted">{reason}</span>}
        {onPlain && <button type="button" onClick={onPlain} className="text-muted underline">Send it as an ordinary message</button>}
        {onClose && <button type="button" onClick={onClose} className="text-muted underline">Dismiss</button>}
        {err && <span role="alert" className="text-bad">{err}</span>}
      </div>
    </form>
  );
  if (!draft && !prefill) return <details open={open} className="mt-3 rounded-xl border border-border px-4 py-3 text-sm"><summary className="cursor-pointer font-medium">New work</summary>{form}</details>;
  return (
    <section aria-label="Ozo's draft" className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
      <h3 className="font-medium">{draft?.kind === "note_draft" ? "Ozo has prepared a note draft." : "Ozo has prepared a work draft."} Nothing has been submitted or approved.</h3>
      <p className="mt-1 text-xs text-muted">{draft?.note ?? "Check each field, change what is wrong, then submit."}</p>
      {form}
    </section>
  );
}

/** What the language endpoint returned, as the right card. */
export function OzoDraftCard({ draft, chatId, onSubmitted, onChoose, onPrompt, onPlain, onClose }: { draft: Draft; chatId: string; onSubmitted: (p: Submitted) => void; onChoose: (pick: { clarificationId: string; value: string }) => void; onPrompt: () => void; onPlain: () => void; onClose: () => void }) {
  const [filling, setFilling] = useState(false);
  if (draft.kind === "clarification") {
    if (filling && draft.prefill) return <OzoDraftForm chatId={chatId} draft={null} prefill={draft.prefill} onSubmitted={onSubmitted} onPlain={onPlain} onClose={onClose} />;
    return <OzoClarificationCard draft={draft} onChoose={onChoose} onFill={() => setFilling(true)} onPrompt={onPrompt} onPlain={onPlain} onClose={onClose} />;
  }
  return <OzoDraftForm chatId={chatId} draft={draft} onSubmitted={onSubmitted} onPlain={onPlain} onClose={onClose} />;
}

type Local = { mode: string; modeName: string; allowed: boolean; loaded: boolean; message: string | null };
const choices: [string, string][] = [["balanced", "Normal"], ["editing", "Creative"], ["gaming", "Gaming"], ["low_resource", "Low resource"]];

/** The mode in plain words, with the switch. It is the agents' operating mode, so changing it here changes it everywhere. */
export function OzoModeChip() {
  const [s, setS] = useState<Local | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { ws<Local>("GET", "relay/local").then(setS).catch(() => setS(null)); }, []);
  useEffect(() => { load(); }, [load]);
  if (!s) return null;
  const known = choices.some(([id]) => id === s.mode);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted" aria-label="Ozo local model">
      <label className="flex items-center gap-1.5">Mode
        <select value={s.mode} onChange={(e) => { setErr(null); agentsApi("mode", "PUT", { mode: e.target.value }).then(load, () => setErr("The mode was not changed.")); }} className="h-7 rounded-full border border-border bg-surface px-2">
          {choices.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          {!known && <option value={s.mode}>{modes[s.mode as keyof typeof modes]?.label ?? s.mode}</option>}
        </select>
      </label>
      <span role="status">{s.allowed ? (s.loaded ? "Local model loaded (unloads after 30 seconds idle)." : "Local model ready: it loads only when needed.") : s.message}</span>
      {err && <span role="alert" className="text-bad">{err}</span>}
    </div>
  );
}

/** The permanent "New work" form: a blank draft. */
export function NewWorkForm({ chatId, onSubmitted }: { chatId: string; onSubmitted: (p: Submitted) => void }) {
  return <OzoDraftForm chatId={chatId} draft={null} onSubmitted={onSubmitted} />;
}
