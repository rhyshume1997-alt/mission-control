import { Link, useNavigate } from "@tanstack/react-router";
import { Download, FileText, MessageSquarePlus, Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { ApiError, refreshChats, ws, type Chat } from "@/lib/mission/workspace/client";
import { Markdown } from "./markdown";

type Meta = { id: string; title: string; kind: string; version: number; previousId: string | null; createdAt: number; missionId: string | null; chatId: string | null; projectId: string | null };
type Full = Meta & { content: string };

/** Artefacts: documents produced by missions or saved from chats. Each edit makes a new version; old versions are kept. */
export function ArtefactsPage({ artefactId }: { artefactId?: string }) {
  const [list, setList] = useState<Meta[] | null>(null);
  useEffect(() => { void ws<{ artefacts: Meta[] }>("GET", "artefacts").then((r) => setList(r.artefacts)).catch(() => setList([])); }, [artefactId]);
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[18rem_1fr] [&>*]:min-w-0">
      <div>
        <h1 className="text-2xl font-medium tracking-tight">Artefacts</h1>
        <p className="mb-4 text-sm text-muted">Documents from missions and chats. Use one in a new chat, or switch on Recall and refer to it.</p>
        <nav aria-label="Artefacts" className="flex flex-col gap-1">
          {list === null && <p className="text-sm text-muted">Loading…</p>}
          {list?.length === 0 && <p className="text-sm text-muted">No artefacts yet. Missions save their deliverables here.</p>}
          {list?.map((a) => (
            <Link key={a.id} to="/artefacts/$artefactId" params={{ artefactId: a.id }} aria-current={a.id === artefactId ? "page" : undefined} className={cn("flex items-start gap-2 rounded-lg px-3 py-2", a.id === artefactId ? "bg-nav-active" : "hover:bg-surface-2")}>
              <FileText className="mt-0.5 size-4 shrink-0 text-muted" />
              <span className="min-w-0"><span className="block truncate text-sm">{a.title}</span><span className="text-[11px] text-subtle">v{a.version} · {new Date(a.createdAt).toLocaleDateString()}{a.missionId ? " · from a mission" : ""}</span></span>
            </Link>
          ))}
        </nav>
      </div>
      <div className="min-w-0">{artefactId ? <ArtefactView key={artefactId} id={artefactId} /> : <p className="mt-16 text-center text-sm text-muted">Choose an artefact.</p>}</div>
    </div>
  );
}

function ArtefactView({ id }: { id: string }) {
  const navigate = useNavigate();
  const [data, setData] = useState<{ artefact: Full; versions: Meta[]; latestId: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const load = () => ws<{ artefact: Full; versions: Meta[]; latestId: string }>("GET", `artefacts/${id}`).then((r) => { setData(r); setTitle(r.artefact.title); setContent(r.artefact.content); }).catch(() => setNote("Could not load this artefact."));
  useEffect(() => { void load(); }, [id]);
  if (!data) return <p className="text-sm text-muted">{note ?? "Loading…"}</p>;
  const a = data.artefact;
  const latest = data.latestId === a.id;
  const save = async () => {
    setNote(null);
    try {
      const r = await ws<{ artefact: Full }>("PUT", `artefacts/${a.id}`, { title: title.trim(), ...(content !== a.content ? { content } : {}) });
      setEditing(false);
      await navigate({ to: "/artefacts/$artefactId", params: { artefactId: r.artefact.id } });
    } catch (e) { setNote(e instanceof ApiError ? e.message : "Not saved."); }
  };
  const openInChat = async () => {
    const { chat } = await ws<{ chat: Chat }>("POST", "chats", { projectId: a.projectId });
    await refreshChats();
    await navigate({ to: "/c/$chatId", params: { chatId: chat.id }, search: { attach: a.id } });
  };
  return (
    <article className="rounded-xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          {editing ? <><label className="sr-only" htmlFor="a-title">Title</label><input id="a-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} className="h-9 w-full rounded-lg border border-border bg-bg px-2 text-lg" /></> : <h2 className="text-lg font-medium">{a.title}</h2>}
          <p className="text-xs text-subtle">Version {a.version}{latest ? " (latest)" : ""} · {new Date(a.createdAt).toLocaleString()} · {a.kind}
            {a.missionId && <> · <Link to="/missions/$missionId" params={{ missionId: a.missionId }} className="underline">from a mission</Link></>}
            {a.chatId && <> · <Link to="/c/$chatId" params={{ chatId: a.chatId }} className="underline">from a chat</Link></>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void openInChat()} className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent-fill px-3 text-sm text-accent-fg"><MessageSquarePlus className="size-4" />Use in a new chat</button>
          {latest && !editing && <button type="button" onClick={() => setEditing(true)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm hover:bg-surface-2"><Pencil className="size-4" />Edit</button>}
          <a href={`/api/v1/workspace/artefacts/${a.id}/download`} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm hover:bg-surface-2"><Download className="size-4" />Download</a>
        </div>
      </div>
      {data.versions.length > 1 && (
        <p className="mt-2 flex flex-wrap gap-1 text-xs">Versions:
          {data.versions.map((v) => <Link key={v.id} to="/artefacts/$artefactId" params={{ artefactId: v.id }} className={cn("rounded px-1.5", v.id === a.id ? "bg-nav-active" : "underline")}>v{v.version}</Link>)}
        </p>
      )}
      {note && <p role="alert" className="mt-2 text-sm text-bad">{note}</p>}
      <div className="mt-4">
        {editing ? (
          <>
            <label className="sr-only" htmlFor="a-content">Content</label>
            <textarea id="a-content" value={content} onChange={(e) => setContent(e.target.value)} rows={24} className="w-full rounded-lg border border-border bg-bg p-3 font-mono text-xs" />
            <div className="mt-2 flex gap-2"><button type="button" onClick={() => void save()} className="h-9 rounded-lg bg-accent-fill px-3 text-sm text-accent-fg">Save as version {a.version + 1}</button><button type="button" onClick={() => { setEditing(false); setTitle(a.title); setContent(a.content); }} className="h-9 rounded-lg px-3 text-sm hover:bg-surface-2">Cancel</button></div>
          </>
        ) : a.kind === "markdown" ? <Markdown text={a.content} /> : <pre className="ws-code">{a.content}</pre>}
      </div>
    </article>
  );
}
