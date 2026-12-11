import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { Archive, MoreHorizontal, Pencil, Pin, PinOff, Search, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { ApiError, refreshChats, useChatList, ws, type ChatSummary } from "@/lib/mission/workspace/client";
import { cacheKey } from "@/lib/mission/workspace/chat-gates";
import { getSessionGeneration } from "@/lib/mission/workspace/session-generation";
import { usePlatformSession } from "@/lib/mission/platform/client";

const groupOrder = ["Pinned", "Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older"];

/** Conversations in the sidebar, grouped by date, with rename, pin, archive and delete. */
export function ChatList({ onNavigate }: { onNavigate?: () => void }) {
  const { chats, loaded, error } = useChatList();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const activeId = /^\/c\/([^/]+)/.exec(pathname)?.[1];
  if (error === "not_found" || error === "forbidden") return null;
  if (!loaded) return <p className="px-3 text-xs text-subtle">Loading chats…</p>;
  if (error) return <p className="px-3 text-xs text-subtle">Chats are unavailable right now.</p>;
  if (!chats.length) return <p className="px-3 text-xs text-subtle">No conversations yet. Your chats will appear here.</p>;
  const groups = new Map<string, ChatSummary[]>();
  for (const c of chats) {
    const g = c.pinned ? "Pinned" : c.group;
    groups.set(g, [...(groups.get(g) ?? []), c]);
  }
  const ordered = [...groups.keys()].sort((a, b) => (groupOrder.indexOf(a) + 1 || 99) - (groupOrder.indexOf(b) + 1 || 99));
  return (
    <div className="flex flex-col gap-3">
      {ordered.map((g) => (
        <section key={g} aria-label={g} className="flex flex-col gap-0.5">
          <p className="px-3 pb-0.5 text-[11px] font-semibold text-subtle">{g}</p>
          {groups.get(g)!.map((c) => <ChatRow key={c.id} chat={c} active={c.id === activeId} onNavigate={onNavigate} />)}
        </section>
      ))}
    </div>
  );
}

function ChatRow({ chat, active, onNavigate }: { chat: ChatSummary; active: boolean; onNavigate?: () => void }) {
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(chat.title);
  const [confirm, setConfirm] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setMenu(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", key); };
  }, [menu]);

  const patch = async (body: Record<string, unknown>) => {
    setProblem(null);
    try { await ws("PATCH", `chats/${chat.id}`, body); await refreshChats(); } catch (e) { setProblem(e instanceof ApiError ? e.message : "Not saved."); }
  };
  const remove = async () => {
    try {
      await ws("DELETE", `chats/${chat.id}`, { confirm: true });
      setConfirm(false);
      await refreshChats();
      if (active) await navigate({ to: "/" });
    } catch (e) { setProblem(e instanceof ApiError ? e.message : "Not deleted."); }
  };

  if (renaming) {
    return (
      <form className="px-1" onSubmit={(e) => { e.preventDefault(); setRenaming(false); if (title.trim() && title.trim() !== chat.title) void patch({ title: title.trim().slice(0, 120) }); }}>
        <label className="sr-only" htmlFor={`rename-${chat.id}`}>Chat title</label>
        <input id={`rename-${chat.id}`} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => setRenaming(false)}
          className="h-9 w-full rounded-lg border border-accent bg-surface px-2 text-sm outline-none" />
      </form>
    );
  }
  return (
    <div ref={box} className="group relative">
      <Link to="/c/$chatId" params={{ chatId: chat.id }} onClick={onNavigate} aria-current={active ? "page" : undefined} title={chat.title}
        className={cn("flex h-9 items-center rounded-lg pr-8 pl-3 text-sm", active ? "bg-nav-active text-fg" : "text-muted hover:bg-nav-active/60 hover:text-fg")}>
        <span className="truncate">{chat.title}</span>
      </Link>
      <button type="button" aria-label={`Options for ${chat.title}`} aria-expanded={menu} onClick={() => setMenu(!menu)}
        className={cn("absolute top-1/2 right-1 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-fg", !active && !menu && "opacity-0 group-hover:opacity-100 focus:opacity-100 max-md:opacity-100")}>
        <MoreHorizontal className="size-4" />
      </button>
      {menu && (
        <div role="menu" className="absolute top-full right-1 z-40 mt-1 w-44 rounded-xl border border-border bg-surface p-1 shadow-raised">
          <MenuItem icon={Pencil} label="Rename" onClick={() => { setMenu(false); setTitle(chat.title); setRenaming(true); }} />
          <MenuItem icon={chat.pinned ? PinOff : Pin} label={chat.pinned ? "Unpin" : "Pin"} onClick={() => { setMenu(false); void patch({ pinned: !chat.pinned }); }} />
          <MenuItem icon={Archive} label="Archive" onClick={() => { setMenu(false); void patch({ archived: true }); if (active) void navigate({ to: "/" }); }} />
          <MenuItem icon={Trash2} label="Delete…" danger onClick={() => { setMenu(false); setConfirm(true); }} />
        </div>
      )}
      {problem && <p role="alert" className="px-3 text-[11px] text-bad">{problem}</p>}
      <Dialog open={confirm} onOpenChange={setConfirm} title="Delete this conversation?">
        <p className="text-sm text-muted">“{chat.title}” and every reply in it will be deleted from Mission Control, and it will no longer be used as context. This cannot be undone. Archive it instead if you might want it later.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => setConfirm(false)} className="h-10 rounded-lg px-4 text-sm hover:bg-surface-2">Keep it</button>
          <button type="button" onClick={() => void remove()} className="h-10 rounded-lg bg-bad px-4 text-sm text-accent-fg">Delete for good</button>
        </div>
      </Dialog>
    </div>
  );
}

function MenuItem({ icon: Icon, label, onClick, danger }: { icon: typeof Pin; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" role="menuitem" onClick={onClick} className={cn("flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-sm hover:bg-surface-2", danger ? "text-bad" : "text-fg")}>
      <Icon className="size-4" />{label}
    </button>
  );
}

type Hit = { kind: string; ref: string; chatId: string | null; title: string; snippet: string; at: number };

/** Search every conversation and artefact by keyword. Results open the conversation they came from. */
export function SearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  // Results are kept with the login they were fetched for, and shown only to that login.
  const who = cacheKey(usePlatformSession(), getSessionGeneration());
  const [found, setFound] = useState<{ who: string; hits: Hit[] } | null>(null);
  const hits = found && found.who === who ? found.hits : null;
  const [busy, setBusy] = useState(false);
  useEffect(() => { setFound(null); setQ(""); setBusy(false); }, [who]);
  useEffect(() => {
    if (!open) { setBusy(false); return; }
    const term = q.trim();
    if (term.length < 2) { setFound(null); setBusy(false); return; }
    let live = true;
    const t = window.setTimeout(() => {
      setBusy(true);
      ws<{ results: Hit[] }>("GET", `search?q=${encodeURIComponent(term)}`)
        .then((r) => { if (live) setFound({ who, hits: r.results }); })
        .catch(() => { if (live) setFound({ who, hits: [] }); })
        .finally(() => { if (live) setBusy(false); });
    }, 250);
    return () => { live = false; window.clearTimeout(t); };
  }, [q, open, who]);
  const seen = new Set<string>();
  const unique = (hits ?? []).filter((h) => { const k = `${h.kind}:${h.ref}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Search conversations">
      <label className="sr-only" htmlFor="ws-search">Search</label>
      <div className="flex items-center gap-2 rounded-xl border border-border-strong bg-surface px-3 focus-within:border-accent">
        <Search className="size-4 text-muted" />
        <input id="ws-search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Words from a chat or a reply" className="h-11 flex-1 bg-transparent text-sm outline-none" />
      </div>
      <div className="mt-3 flex max-h-[55dvh] flex-col gap-1 overflow-y-auto" aria-live="polite">
        {busy && <p className="px-1 text-xs text-subtle">Searching…</p>}
        {hits && !busy && unique.length === 0 && <p className="px-1 text-sm text-muted">Nothing found.</p>}
        {unique.map((h) => (
          <button key={`${h.kind}:${h.ref}`} type="button" disabled={!h.chatId}
            onClick={() => { if (!h.chatId) return; onOpenChange(false); void navigate({ to: "/c/$chatId", params: { chatId: h.chatId } }); }}
            className="rounded-lg px-3 py-2 text-left hover:bg-surface-2 disabled:opacity-60">
            <span className="block truncate text-sm font-medium">{h.title}</span>
            {h.snippet && <span className="line-clamp-2 block text-xs text-muted">{h.snippet}</span>}
            <span className="text-[11px] text-subtle">{h.kind === "chat" ? "Conversation" : h.kind === "message" ? "Message" : h.kind} · {new Date(h.at).toLocaleDateString()}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
