import { Link } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { ApiError, useChatList, ws } from "@/lib/mission/workspace/client";
import { ImportSection } from "./import-section";

type Memory = { id: string; scope: "personal" | "project"; projectId: string | null; text: string; sourceChat: string | null; enabled: boolean; cloud: boolean; createdAt: number; updatedAt: number };

/** Everything Mission Control remembers. Each item can be corrected, switched off or deleted. Memory is context, not verified truth. */
export function MemoryPage() {
  const { projects } = useChatList();
  const [memories, setMemories] = useState<Memory[] | null>(null);
  const [text, setText] = useState("");
  const [cloud, setCloud] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const load = () => ws<{ memories: Memory[] }>("GET", "memories").then((r) => setMemories(r.memories)).catch(() => setMemories([]));
  useEffect(() => { void load(); }, []);

  const save = async (m: Partial<Memory> & { scope: Memory["scope"]; text: string }, id?: string) => {
    setNote(null);
    try {
      await ws(id ? "PUT" : "POST", id ? `memories/${id}` : "memories", { scope: m.scope, projectId: m.projectId ?? null, text: m.text, enabled: m.enabled ?? true, cloud: m.cloud ?? false });
      await load();
      return true;
    } catch (e) { setNote(e instanceof ApiError ? e.message : "Not saved."); return false; }
  };
  const remove = async (m: Memory) => {
    if (!window.confirm("Delete this memory? It will no longer be given to any model.")) return;
    await ws("DELETE", `memories/${m.id}`);
    await load();
  };
  const projectName = (id: string | null) => projects.find((p) => p.id === id)?.name ?? "a project";

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-2xl font-medium tracking-tight">Memory</h1>
      <p className="mt-1 text-sm text-muted">Short facts given to the model at the start of a chat. Personal memory applies everywhere; project memory only inside that project. Memory is context, not verified truth: correct anything that is wrong.</p>
      <p className="mt-1 text-sm text-muted">Each memory is <strong>local only</strong> (given to models on this server, such as Qwen) unless you allow cloud models to use it. Allow it only for things like writing preferences or business context you are happy to send to Claude or another provider. Imported conversations are never shared.</p>
      <p className="mt-1 text-sm text-muted">Separately, the <strong>Recall</strong> switch in a chat searches your earlier conversations by keyword and shows which ones it used.</p>
      <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) void save({ scope: "personal", text: text.trim(), cloud }).then((ok) => { if (ok) { setText(""); setCloud(false); } }); }} className="mt-5 flex gap-2">
        <label className="sr-only" htmlFor="mem-new">New personal memory</label>
        <input id="mem-new" value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} placeholder="Something to remember, for example: I write in British English" className="h-10 flex-1 rounded-lg border border-border bg-surface px-3 text-sm" />
        <button type="submit" className="h-10 rounded-lg bg-accent-fill px-4 text-sm text-accent-fg">Remember</button>
      </form>
      <label className="mt-2 flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={cloud} onChange={(e) => setCloud(e.target.checked)} /> Cloud models may use this</label>
      {note && <p role="alert" className="mt-2 text-sm text-bad">{note}</p>}
      <ul className="mt-5 flex flex-col gap-2">
        {memories === null && <li className="text-sm text-muted">Loading…</li>}
        {memories?.length === 0 && <li className="text-sm text-muted">Nothing remembered yet. Use “Remember” on a reply, or add a fact above.</li>}
        {memories?.map((m) => <MemoryRow key={m.id} m={m} where={m.scope === "personal" ? "Personal" : `Project: ${projectName(m.projectId)}`} onSave={(patch) => save({ ...m, ...patch }, m.id)} onDelete={() => void remove(m)} />)}
      </ul>
      <ImportSection />
    </div>
  );
}

function MemoryRow({ m, where, onSave, onDelete }: { m: Memory; where: string; onSave: (patch: Partial<Memory>) => Promise<boolean>; onDelete: () => void }) {
  const [text, setText] = useState(m.text);
  const changed = text.trim() !== m.text;
  return (
    <li className={cn("rounded-xl border border-border bg-surface p-3", !m.enabled && "opacity-60")}>
      <label className="sr-only" htmlFor={`mem-${m.id}`}>Memory text</label>
      <textarea id={`mem-${m.id}`} value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={1000} className="w-full resize-y bg-transparent text-sm outline-none" />
      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-subtle">
        <span>{where}</span>
        <span>· {m.cloud ? "Cloud models may use this" : "Local only"}</span>
        <span>· updated {new Date(m.updatedAt).toLocaleDateString()}</span>
        {m.sourceChat && <Link to="/c/$chatId" params={{ chatId: m.sourceChat }} className="underline">from a chat</Link>}
        <span className="ml-auto flex items-center gap-1">
          {changed && <button type="button" onClick={() => void onSave({ text: text.trim() })} className="h-7 rounded-md bg-accent-fill px-2 text-accent-fg">Save</button>}
          <button type="button" onClick={() => void onSave({ cloud: !m.cloud })} className="h-7 rounded-md px-2 hover:bg-surface-2">{m.cloud ? "Keep local only" : "Allow cloud models"}</button>
          <button type="button" onClick={() => void onSave({ enabled: !m.enabled })} className="h-7 rounded-md px-2 hover:bg-surface-2">{m.enabled ? "Switch off" : "Switch on"}</button>
          <button type="button" aria-label="Delete memory" onClick={onDelete} className="inline-flex size-7 items-center justify-center rounded-md hover:bg-surface-2 hover:text-bad"><Trash2 className="size-3.5" /></button>
        </span>
      </div>
    </li>
  );
}
