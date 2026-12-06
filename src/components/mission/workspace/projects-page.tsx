import { Link } from "@tanstack/react-router";
import { FolderOpen, MessageSquarePlus, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { ApiError, refreshChats, useChatList, ws, type ChatSummary, type Project } from "@/lib/mission/workspace/client";

type Memory = { id: string; scope: "personal" | "project"; projectId: string | null; text: string; enabled: boolean };

/** Projects keep their own chats, instructions and memory. A project's chats cannot see other projects unless it allows that. */
export function ProjectsPage() {
  const { projects } = useChatList();
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const current = projects.find((p) => p.id === selected) ?? null;
  useEffect(() => { if (!selected && projects[0]) setSelected(projects[0].id); }, [projects, selected]);

  const create = async () => {
    setError(null);
    try {
      const r = await ws<{ project: Project }>("POST", "projects", { name: name.trim() });
      await refreshChats();
      setSelected(r.project.id);
      setCreating(false);
      setName("");
    } catch (e) { setError(e instanceof ApiError ? e.message : "Not created."); }
  };

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-tight">Projects</h1>
          <p className="text-sm text-muted">Each project has its own instructions, conversations and memory. Chats in one project cannot see another project unless you allow it.</p>
        </div>
        <button type="button" onClick={() => setCreating(true)} className="inline-flex h-10 items-center gap-2 rounded-lg bg-accent-fill px-4 text-sm text-accent-fg"><Plus className="size-4" />New project</button>
      </div>
      {creating && (
        <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) void create(); }} className="mb-6 flex flex-wrap gap-2 rounded-xl border border-border bg-surface p-3">
          <label className="sr-only" htmlFor="project-name">Project name</label>
          <input id="project-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Project name" className="h-10 min-w-56 flex-1 rounded-lg border border-border bg-bg px-3 text-sm" />
          <button type="submit" className="h-10 rounded-lg bg-accent-fill px-4 text-sm text-accent-fg">Create</button>
          <button type="button" onClick={() => setCreating(false)} className="h-10 rounded-lg px-4 text-sm hover:bg-surface-2">Cancel</button>
        </form>
      )}
      {error && <p role="alert" className="mb-4 text-sm text-bad">{error}</p>}
      {projects.length === 0 ? (
        <p className="rounded-xl border border-border bg-surface px-4 py-6 text-center text-sm text-muted">No projects yet. Create one to keep related chats, instructions and memory together.</p>
      ) : (
        <div className="grid gap-6 md:grid-cols-[14rem_1fr]">
          <nav aria-label="Projects" className="flex flex-col gap-1">
            {projects.map((p) => (
              <button key={p.id} type="button" onClick={() => setSelected(p.id)} aria-current={p.id === selected ? "true" : undefined}
                className={cn("flex h-10 items-center gap-2 rounded-lg px-3 text-left text-sm", p.id === selected ? "bg-nav-active text-fg" : "text-muted hover:bg-surface-2")}>
                <FolderOpen className="size-4 shrink-0" /><span className="truncate">{p.name}</span>
              </button>
            ))}
          </nav>
          {current && <ProjectDetail key={current.id} project={current} />}
        </div>
      )}
    </div>
  );
}

function ProjectDetail({ project }: { project: Project }) {
  const [name, setName] = useState(project.name);
  const [instructions, setInstructions] = useState(project.instructions);
  const [cross, setCross] = useState(project.crossProject);
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [newMemory, setNewMemory] = useState("");
  const load = () => ws<{ chats: ChatSummary[]; memories: Memory[] }>("GET", `projects/${project.id}`).then((r) => { setChats(r.chats); setMemories(r.memories); }).catch(() => setChats([]));
  useEffect(() => { void load(); }, [project.id]);

  const save = async () => {
    setNote(null);
    try { await ws("PUT", `projects/${project.id}`, { name: name.trim() || project.name, instructions, crossProject: cross }); await refreshChats(); setNote("Saved."); } catch (e) { setNote(e instanceof ApiError ? e.message : "Not saved."); }
  };
  const addMemory = async () => {
    setNote(null);
    try { await ws("POST", "memories", { scope: "project", projectId: project.id, text: newMemory.trim() }); setNewMemory(""); await load(); } catch (e) { setNote(e instanceof ApiError ? e.message : "Not saved."); }
  };
  const archive = async () => {
    if (!window.confirm(`Archive “${project.name}”? Its chats stay, but the project leaves this list.`)) return;
    await ws("DELETE", `projects/${project.id}`);
    await refreshChats();
  };

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="sr-only" htmlFor="pname">Name</label>
          <input id="pname" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className="h-10 min-w-0 flex-1 bg-transparent text-lg font-medium outline-none" />
          <Link to="/" search={{ project: project.id }} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm hover:bg-surface-2"><MessageSquarePlus className="size-4" />New chat in this project</Link>
        </div>
        <label className="mt-3 block text-sm font-medium" htmlFor="pinstr">Instructions</label>
        <p className="text-xs text-muted">Every chat in this project starts with these. Plain words work best: who it is for, the tone, what to avoid.</p>
        <textarea id="pinstr" value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={8000} rows={6} className="mt-2 w-full rounded-lg border border-border bg-bg p-3 text-sm" />
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input type="checkbox" checked={cross} onChange={(e) => setCross(e.target.checked)} className="mt-1" />
          <span>Let chats in this project recall conversations from outside it<span className="block text-xs text-muted">Off by default. When off, recall only searches this project.</span></span>
        </label>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void save()} className="h-9 rounded-lg bg-accent-fill px-4 text-sm text-accent-fg">Save project</button>
          <button type="button" onClick={() => void archive()} className="h-9 rounded-lg px-3 text-sm text-muted hover:bg-surface-2">Archive</button>
          {note && <span role="status" className="text-xs text-muted">{note}</span>}
        </div>
      </section>
      <section>
        <h2 className="mb-2 text-sm font-semibold">Conversations</h2>
        {chats === null ? <p className="text-sm text-muted">Loading…</p> : chats.length === 0 ? <p className="text-sm text-muted">No chats in this project yet.</p> : (
          <ul className="flex flex-col gap-1">
            {chats.map((c) => <li key={c.id}><Link to="/c/$chatId" params={{ chatId: c.id }} className="block truncate rounded-lg px-3 py-2 text-sm hover:bg-surface-2">{c.title}</Link></li>)}
          </ul>
        )}
      </section>
      <section>
        <h2 className="mb-1 text-sm font-semibold">Project memory</h2>
        <p className="mb-2 text-xs text-muted">Facts every chat in this project is given. They are context, not verified truth. Manage all memory on the <Link to="/memory" className="underline">Memory page</Link>.</p>
        <ul className="mb-2 flex flex-col gap-1">
          {memories.map((m) => <li key={m.id} className={cn("rounded-lg bg-surface-2 px-3 py-2 text-sm", !m.enabled && "opacity-50")}>{m.text}</li>)}
        </ul>
        <form onSubmit={(e) => { e.preventDefault(); if (newMemory.trim()) void addMemory(); }} className="flex gap-2">
          <label className="sr-only" htmlFor="pmem">Add a project memory</label>
          <input id="pmem" value={newMemory} onChange={(e) => setNewMemory(e.target.value)} maxLength={1000} placeholder="Add something this project should always know" className="h-10 flex-1 rounded-lg border border-border bg-surface px-3 text-sm" />
          <button type="submit" className="h-10 rounded-lg border border-border px-3 text-sm hover:bg-surface-2">Add</button>
        </form>
      </section>
    </div>
  );
}
