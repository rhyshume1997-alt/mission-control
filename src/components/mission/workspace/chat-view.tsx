import { VoiceControls, ReadAloud } from "../characters/voice-controls";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowUp, BookMarked, ClipboardPaste, ExternalLink, FileText, Rocket, Brain, Check, ChevronLeft, ChevronRight, Copy, FolderOpen, Globe, Hand, History, Lock, Paperclip, Pencil, RefreshCw, Square, Users, X } from "lucide-react";
import { briefFrom, handoffProviders } from "@/lib/mission/workspace/handoff";
import { getSessionGeneration, onSessionChange } from "@/lib/mission/workspace/session-generation";
import { useSyncExternalStore, Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { isPlainYes, parseForward, parseNamedTool } from "@/lib/mission/workspace/relay";
import { ReplyRelay } from "./reply-relay";
import { HandoffInfo, type HandoffView } from "./handoff-info";
import { ManualCard, type ManualView } from "./manual-card";
import { parseManual } from "@/lib/mission/workspace/manual";
import { HopCard, type HopView } from "./hop-card";
import { CreativeCard, type CreativeView } from "./creative-card";
import { detectCreative } from "@/lib/mission/workspace/creative";
import { NewWorkForm, OzoApprovalCard, OzoDraftCard, OzoModeChip, SavedNotes, type Submitted } from "./ozo-route-card";
import { looksLikeRelay } from "@/lib/mission/workspace/ozo-route";
import type { Draft } from "@/lib/mission/workspace/ozo-draft";
import { cn } from "@/lib/utils";
import { ApiError, estimateTokens, follow, portrait, refreshChats, usd, useChatList, ws, type Chat, type Choice, type Message, type ModelOption, type Settings } from "@/lib/mission/workspace/client";
import { Markdown } from "./markdown";
import { usePlatformSession } from "@/lib/mission/platform/client";
import { authorOptions, canUseChat, chatGptProblem, reviewerOptions, toolLabel, visibleHop } from "@/lib/mission/workspace/chat-gates";

type ModelsState = { models: ModelOption[]; status: Record<string, { state: string; detail: string }>; preferences: Settings["models"] } | null;

/** Conversation path from the first message to the head, following parent links. */
function threadTo(all: Message[], head: string | null): Message[] {
  const byId = new Map(all.map((m) => [m.id, m]));
  const out: Message[] = [];
  let at = head ? byId.get(head) : undefined;
  const seen = new Set<string>();
  while (at && !seen.has(at.id)) { seen.add(at.id); out.push(at); at = at.parentId ? byId.get(at.parentId) : undefined; }
  return out.reverse();
}
function latestLeaf(all: Message[], from: string): string {
  let id = from;
  for (let g = 0; g < 5000; g++) {
    const kids = all.filter((m) => m.parentId === id).sort((a, b) => b.createdAt - a.createdAt);
    if (!kids[0]) return id;
    id = kids[0].id;
  }
  return id;
}

const choiceKey = (c: Choice) => (c.kind === "model" ? `${c.adapter}|${c.model}` : c.kind);
const choiceFrom = (key: string): Choice => (key === "auto" || key === "local" ? { kind: key } : { kind: "model", adapter: key.split("|")[0]!, model: key.split("|").slice(1).join("|") });

export function useModels() {
  const [state, setState] = useState<ModelsState>(null);
  useEffect(() => {
    let live = true;
    ws<NonNullable<ModelsState>>("GET", "models").then((s) => { if (live) setState(s); }).catch(() => { if (live) setState({ models: [], status: {}, preferences: { everyday: "", deep: "", local: "" } }); });
    return () => { live = false; };
  }, []);
  return state;
}

export type SendOptions = { choice: Choice; webSearch: boolean; recall: boolean; deep: boolean; artefactIds: string[] };

/** Where delegated work can go, as the server reports it. */
export type DelegateTargets = { agentId: string | null; repos: { id: string; project: string }[]; develop?: boolean; installed: string[] };
export type DelegateOptions = { author: string; reviewer: string; repo: string | null; profile: "read_only" | "research" | "develop" };
type ArtefactPick = { id: string; title: string; version: number };

/** The message box. Enter sends, Shift+Enter adds a line. Text files can be attached; their text goes into the message. */
export function Composer({ voiceChat, onSend, busy, onStop, models, initialChoice, projectPicker, placeholder, autoFocus, initialArtefact, delegate, handoff }: {
  voiceChat?: string;
  onSend: (text: string, opts: SendOptions) => void; busy: boolean; onStop?: () => void; models: ModelsState; initialChoice: Choice;
  projectPicker?: React.ReactNode; placeholder?: string; autoFocus?: boolean; initialArtefact?: string;
  /** Present when the host can hand work to the desktop agents. */
  delegate?: { targets: DelegateTargets; onDelegate: (text: string, opts: DelegateOptions) => void; onPropose?: (text: string, repo: string | null) => void };
  /** Present when a manual handoff (Muse) is offered: Mission Control writes a brief, the owner copies it across. */
  handoff?: { onHandoff: (text: string) => void };
}) {
  const [attached, setAttached] = useState<ArtefactPick[]>([]);
  const [picking, setPicking] = useState<ArtefactPick[] | null>(null);
  useEffect(() => {
    if (!initialArtefact) return;
    void ws<{ artefact: ArtefactPick }>("GET", `artefacts/${initialArtefact}`).then((r) => setAttached([{ id: r.artefact.id, title: r.artefact.title, version: r.artefact.version }])).catch(() => {});
  }, [initialArtefact]);
  const openPicker = async () => {
    if (picking) { setPicking(null); return; }
    try { setPicking((await ws<{ artefacts: ArtefactPick[] }>("GET", "artefacts")).artefacts); } catch { setPicking([]); }
  };
  const [text, setText] = useState("");
  const [choice, setChoice] = useState<Choice>(initialChoice);
  const [webSearch, setWebSearch] = useState(false);
  const [recall, setRecall] = useState(false);
  const [deep, setDeep] = useState(false);
  const [agents, setAgents] = useState(false);
  const [muse, setMuse] = useState(false);
  const [plan, setPlan] = useState<DelegateOptions>({ author: "claude_code", reviewer: "codex", repo: null, profile: "read_only" });
  const installed = delegate?.targets.installed ?? [];
  const canDelegate = !!delegate?.targets.agentId && installed.length >= 2;
  const handingOff = muse && !!handoff;
  const delegating = agents && canDelegate && !handingOff;
  const planProblem = !delegating ? null
    : plan.author === plan.reviewer ? "Choose a different tool to review the work."
    : chatGptProblem(plan) ? chatGptProblem(plan)
    : !installed.includes(plan.author) || !installed.includes(plan.reviewer) ? "That tool is not installed on an online desktop worker."
    : plan.profile === "develop" && !plan.repo ? "Making changes needs a repository; the work then happens on its own branch."
    : null;
  const [files, setFiles] = useState<{ name: string; text: string }[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => setChoice(initialChoice), [choiceKey(initialChoice)]);
  useEffect(() => { const el = area.current; if (!el) return; el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 320)}px`; }, [text]);

  const list = models?.models ?? [];
  const picked = choice.kind === "model" ? list.find((m) => m.adapter === choice.adapter && m.model === choice.model) : null;
  const auto = choice.kind === "auto" ? list.find((m) => !m.local && m.model === (deep ? models?.preferences.deep : models?.preferences.everyday)) ?? list.find((m) => m.local) : null;
  const effective = choice.kind === "local" ? list.find((m) => m.local) : picked ?? auto;
  const cloud = effective && !effective.local ? effective : null;
  const searchable = !!cloud && cloud.adapter === "anthropic";
  const body = () => [text.trim(), ...files.map((f) => `<attachment name="${f.name.replace(/"/g, "'")}">\n${f.text}\n</attachment>`)].filter(Boolean).join("\n\n");
  const estimate = cloud?.price ? Math.ceil(estimateTokens(body()) * cloud.price.inputPerM + 8000 * cloud.price.outputPerM + (webSearch && searchable ? 50_000 : 0)) : null;

  const submit = () => {
    const content = body() || (attached.length ? "Please look at the attached artefact." : "");
    if (!content || busy) return;
    if (handingOff) {
      handoff!.onHandoff(content);
      setText("");
      setFiles([]);
      setAttached([]);
      return;
    }
    if (delegating) {
      if (planProblem || content.length < 10) return;
      delegate!.onDelegate(content, plan);
      setText("");
      setFiles([]);
      setAttached([]);
      return;
    }
    onSend(content, { choice, webSearch: webSearch && searchable, recall, deep, artefactIds: attached.map((a) => a.id) });
    setText("");
    setFiles([]);
    setAttached([]);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
  };
  const attach = async (list: FileList | null) => {
    setNote(null);
    for (const f of Array.from(list ?? [])) {
      if (f.size > 400_000) { setNote(`${f.name} is too large (400 KB at most).`); continue; }
      if (!/\.(txt|md|markdown|csv|json|ts|tsx|js|py|html|css|yml|yaml|log|xml)$/i.test(f.name) && !f.type.startsWith("text/")) { setNote(`${f.name}: only text files can be attached for now. Images and PDFs are not supported yet.`); continue; }
      const t = await f.text();
      setFiles((was) => [...was, { name: f.name, text: t }]);
    }
  };

  const toggle = (on: boolean, set: (v: boolean) => void, label: string, Icon: typeof Globe, title: string, disabled = false) => (
    <button type="button" aria-pressed={on} disabled={disabled} title={title} onClick={() => set(!on)}
      className={cn("inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors disabled:opacity-45", on ? "border-accent bg-accent-fill text-accent-fg" : "border-border bg-surface text-muted hover:text-fg")}>
      <Icon className="size-3.5" />{label}
    </button>
  );

  return (
    <div className="rounded-2xl border border-border-strong bg-surface shadow-card focus-within:border-accent">
      {(files.length > 0 || attached.length > 0) && (
        <div className="flex flex-wrap gap-2 px-4 pt-3">
          {attached.map((a) => (
            <span key={a.id} className="inline-flex items-center gap-1 rounded-lg bg-surface-2 px-2 py-1 text-xs" title="The whole artefact is given to the model as a reference">
              <FileText className="size-3" />{a.title} (v{a.version})
              <button type="button" aria-label={`Remove ${a.title}`} onClick={() => setAttached((was) => was.filter((x) => x.id !== a.id))}><X className="size-3" /></button>
            </span>
          ))}
          {files.map((f, i) => (
            <span key={i} className="inline-flex items-center gap-1 rounded-lg bg-surface-2 px-2 py-1 text-xs">
              <Paperclip className="size-3" />{f.name}
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((was) => was.filter((_, n) => n !== i))}><X className="size-3" /></button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={area}
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        rows={1}
        placeholder={placeholder ?? "Ask anything, or describe the work you want done"}
        aria-label="Message"
        data-voice-chat={voiceChat}
        data-voice-generation={voiceChat ? getSessionGeneration() : undefined}
        className="block max-h-80 w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[15px] leading-6 outline-none placeholder:text-subtle"
      />
      <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
        <VoiceControls setText={setText} disabled={busy} />
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { void attach(e.target.files); e.target.value = ""; }} />
        <button type="button" title="Attach text files" aria-label="Attach text files" onClick={() => fileInput.current?.click()} className="inline-flex size-8 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"><Paperclip className="size-4" /></button>
        <span className="relative">
          <button type="button" title="Use an artefact" aria-label="Use an artefact" aria-expanded={!!picking} onClick={() => void openPicker()} className="inline-flex size-8 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"><FileText className="size-4" /></button>
          {picking && (
            <div role="menu" className="absolute bottom-full left-0 z-40 mb-2 max-h-72 w-72 overflow-y-auto rounded-xl border border-border bg-surface p-1 shadow-raised">
              {picking.length === 0 && <p className="px-3 py-2 text-xs text-muted">No artefacts yet.</p>}
              {picking.map((a) => (
                <button key={a.id} type="button" role="menuitem" onClick={() => { setAttached((was) => (was.some((x) => x.id === a.id) || was.length >= 5 ? was : [...was, a])); setPicking(null); }} className="block w-full truncate rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-2">{a.title} <span className="text-[11px] text-subtle">v{a.version}</span></button>
              ))}
            </div>
          )}
        </span>
        <label className="sr-only" htmlFor="ws-model">Model</label>
        <select id="ws-model" value={choiceKey(choice)} onChange={(e) => setChoice(choiceFrom(e.target.value))}
          className="h-8 max-w-56 rounded-full border border-border bg-surface px-3 text-xs text-fg">
          <option value="auto">Auto{auto ? ` (${auto.label})` : ""}</option>
          <option value="local">Local only</option>
          {list.map((m) => <option key={`${m.adapter}|${m.model}`} value={`${m.adapter}|${m.model}`}>{m.label}{m.local ? " · local" : ""}</option>)}
        </select>
        {toggle(webSearch && searchable, setWebSearch, "Research", Globe, searchable ? "Let Claude search and read the web, with sources" : "Web research needs a connected Claude model", !searchable)}
        {toggle(recall, setRecall, "Recall", History, "Search your other conversations and artefacts for relevant context")}
        {toggle(deep, setDeep, "Deep", Brain, "Use the deep-reasoning model for this message (costs more)")}
        {handoff && toggle(handingOff, (v) => { setMuse(v); if (v) setAgents(false); }, "Muse", Hand, "Hand this to Muse, Meta's free agent, yourself: Mission Control writes a brief to copy, and you paste Muse's reply back. Mission Control never contacts Muse.")}
        {delegate && toggle(delegating, (v) => { setAgents(v); if (v) setMuse(false); }, "Agents", Users, canDelegate ? "Hand this to the coding agents on your desktop: one does the work, another reviews it, and the result comes back here" : "Needs an online desktop worker with at least two coding tools installed", !canDelegate)}
        {projectPicker}
        <span className="ml-auto text-[11px] text-subtle tabular-nums" title="The most this reply could cost; the actual cost is usually much lower.">
          {handingOff ? "manual · Muse's free allowance" : delegating ? "your plan allowances" : effective ? (cloud ? (estimate !== null ? `up to ${usd(estimate)}` : "") : "local · free") : models ? "no model connected" : ""}
        </span>
        {busy && onStop ? (
          <button type="button" onClick={onStop} aria-label="Stop" className="inline-flex size-9 items-center justify-center rounded-full bg-fg text-bg"><Square className="size-3.5" /></button>
        ) : (
          <button type="button" onClick={submit} disabled={busy || !!planProblem || !(text.trim() || files.length || attached.length)} aria-label={handingOff ? "Write the brief for Muse" : delegating ? "Hand to the agents" : "Send"} className="inline-flex size-9 items-center justify-center rounded-full bg-accent-fill text-accent-fg disabled:opacity-40"><ArrowUp className="size-4" /></button>
        )}
      </div>
      {delegating && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2.5 text-xs text-muted">
          {select("ws-agent-author", "Work by", plan.author, (v) => setPlan((p) => ({ ...p, author: v })), authorOptions(installed))}
          {select("ws-agent-reviewer", "reviewed by", plan.reviewer, (v) => setPlan((p) => ({ ...p, reviewer: v })), reviewerOptions(installed))}
          {select("ws-agent-repo", "in", plan.repo ?? "", (v) => setPlan((p) => ({ ...p, repo: v || null, profile: v || p.profile !== "develop" ? p.profile : "read_only" })), [{ value: "", label: "No repository" }, ...delegate!.targets.repos.map((r) => ({ value: r.id, label: r.id }))])}
          {select("ws-agent-profile", "access", plan.profile, (v) => setPlan((p) => ({ ...p, profile: v as DelegateOptions["profile"] })), [{ value: "read_only", label: "Read only" }, { value: "research", label: "Research: web, no file changes" }, { value: "develop", label: delegate!.targets.develop ? "Change files on a new branch" : "Change files (switched off on this server)", disabled: !plan.repo || !delegate!.targets.develop }])}
          {delegate!.onPropose && (
            <button type="button" disabled={busy || body().length < 10} onClick={() => { delegate!.onPropose!(body(), plan.repo); setText(""); setFiles([]); setAttached([]); }}
              title="Ozo suggests which agents take each part (a numbered list runs as separate parts). Nothing starts until you approve the plan."
              className="ml-auto inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-3 text-xs text-fg hover:bg-surface-2 disabled:opacity-40">Ask Ozo for a plan</button>
          )}
          {planProblem && <span role="status" className="w-full text-warn">{planProblem}</span>}
        </div>
      )}
      {note && <p role="status" className="px-4 pb-3 text-xs text-warn">{note}</p>}
    </div>
  );
}

function select(id: string, label: string, value: string, onChange: (v: string) => void, options: { value: string; label: string; disabled?: boolean }[]) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="h-7 rounded-full border border-border bg-surface px-2 text-xs text-fg">
        {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}{o.disabled && o.value !== "develop" && o.value !== "chatgpt" ? " (not installed)" : ""}</option>)}
      </select>
    </span>
  );
}

/** One conversation. Replies keep being written on the server if this page is closed; reopening picks them up again. */
/** What a viewer login sees instead of a chat: the workspace is the owner's, and its calls would only be refused. */
function NotForViewers() {
  const session = usePlatformSession();
  if (!session.authenticated) return null;
  return <p className="mx-auto mt-16 max-w-xl text-center text-sm text-muted" role="status">Chat is available to the owner's login only. This login can view, not send.</p>;
}

/** A chat, for the owner only. Nothing is fetched until the session is known to be the owner's. */
export function ChatView(props: { chatId: string; attach?: string }) {
  const session = usePlatformSession();
  const generation = useSyncExternalStore(onSessionChange, getSessionGeneration, getSessionGeneration);
  return canUseChat(session) ? <OwnerChatView key={generation} {...props} /> : <NotForViewers />;
}

function OwnerChatView({ chatId, attach }: { chatId: string; attach?: string }) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [suggest, setSuggest] = useState<{ reasons: string[]; text: string } | null>(null);
  const navigate = useNavigate();
  const [editing, setEditing] = useState<string | null>(null);
  const models = useModels();
  const following = useRef(new Map<string, AbortController>());
  const bottom = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const { projects } = useChatList();
  const [execs, setExecs] = useState<{ executions: { id: string; replyId: string | null; state: string; author: string; reviewer: string }[]; targets: DelegateTargets } | null>(null);
  const loadExecs = useCallback(async () => {
    try { setExecs(await ws("GET", `executions?chatId=${encodeURIComponent(chatId)}`)); } catch { setExecs(null); }
  }, [chatId]);
  useEffect(() => { void loadExecs(); }, [loadExecs]);
  // What went with each hand-off, and the manual hand-overs (Muse, ChatGPT image) in this chat.
  const [handoffs, setHandoffs] = useState<HandoffView[]>([]);
  const [manuals, setManuals] = useState<ManualView[]>([]);
  const loadHandoffs = useCallback(async () => {
    try { setHandoffs((await ws<{ handoffs: HandoffView[] }>("GET", `relay/handoffs?chatId=${encodeURIComponent(chatId)}`)).handoffs); } catch { setHandoffs([]); }
    try { setManuals((await ws<{ items: ManualView[] }>("GET", `manual?chatId=${encodeURIComponent(chatId)}`)).items); } catch { setManuals([]); }
  }, [chatId]);
  useEffect(() => { void loadHandoffs(); }, [loadHandoffs, execs]);
  const [askProject, setAskProject] = useState<{ text: string; candidates: { id: string; name: string }[] } | null>(null);
  // Ozo-led hand-offs: after a relay reply Ozo may propose passing it on. Nothing is sent until the owner approves that proposal.
  const [hop, setHop] = useState<HopView | null>(null);
  const [hopNote, setHopNote] = useState<string | null>(null);
  // Creative hand-offs to the owner's video project: always an explicit tap, never a plain yes.
  const [creative, setCreative] = useState<CreativeView | null>(null);
  const loadCreative = useCallback(async () => {
    try { setCreative((await ws<{ creative: CreativeView | null }>("GET", `relay/creative-pending?chatId=${encodeURIComponent(chatId)}`)).creative); } catch { setCreative(null); }
  }, [chatId]);
  useEffect(() => { void loadCreative(); }, [loadCreative]);
  // An approved hand-off waiting for a render to end is started by the server; look again now and then.
  useEffect(() => {
    if (creative?.state !== "queued") return;
    const t = setInterval(() => { void loadCreative(); void loadExecs(); }, 15_000);
    return () => clearInterval(t);
  }, [creative?.state, loadCreative, loadExecs]);
  const decideCreative = async (action: "approve" | "approve-renders" | "decline") => {
    if (!creative) return;
    setError(null);
    try {
      if (action === "decline") await ws("POST", "relay/creative-decline", { id: creative.id });
      else await ws("POST", "relay/creative-approve", { id: creative.id, digest: creative.digest, renders: action === "approve-renders" });
      stick.current = true;
      await Promise.all([loadCreative(), load(), loadExecs()]);
      void refreshChats();
    } catch (e) { setError(e instanceof ApiError ? e.message : "That was not approved."); void loadCreative(); }
  };
  const asked = useRef("");
  useEffect(() => {
    const latest = execs?.executions[0];
    if (!latest || latest.state !== "delivered" || asked.current === latest.id) return;
    asked.current = latest.id;
    ws<{ hop: HopView | null; why: string | null }>("POST", "relay/hop-suggest", { chatId }).then((r) => { setHop(r.hop); setHopNote(r.why); }).catch(() => undefined);
  }, [execs, chatId]);
  const [plans, setPlans] = useState<AgentPlan[]>([]);
  const loadPlans = useCallback(async () => {
    try { setPlans((await ws<{ plans: AgentPlan[] }>("GET", `plans?chatId=${encodeURIComponent(chatId)}`)).plans); } catch { setPlans([]); }
  }, [chatId]);
  useEffect(() => { void loadPlans(); }, [loadPlans]);

  const upsert = useCallback((m: Message) => setMessages((was) => (was.some((x) => x.id === m.id) ? was.map((x) => (x.id === m.id ? { ...x, ...m } : x)) : [...was, m])), []);

  const watch = useCallback((reply: Message) => {
    if (following.current.has(reply.id)) return;
    const ctrl = new AbortController();
    following.current.set(reply.id, ctrl);
    void follow(reply.id, (e) => {
      if (e.type === "snapshot") upsert({ ...e.message, content: e.content, status: e.message.status === "pending" && e.content ? "streaming" : e.message.status });
      else if (e.type === "route") setMessages((was) => was.map((x) => (x.id === reply.id ? { ...x, adapter: e.adapter, model: e.model, routeReason: e.reason, refs: e.refs, character: e.character } : x)));
      else if (e.type === "delta") setMessages((was) => was.map((x) => (x.id === reply.id ? { ...x, content: x.content + e.text, status: "streaming" } : x)));
      else if (e.type === "done" && e.message) { upsert({ ...e.message, live: false }); void refreshChats(); }
    }, ctrl.signal).catch(() => { /* stopped watching */ }).finally(() => following.current.delete(reply.id));
  }, [upsert]);

  const load = useCallback(async () => {
    try {
      const r = await ws<{ chat: Chat; messages: Message[] }>("GET", `chats/${chatId}`);
      setChat(r.chat);
      setMessages(r.messages);
      setError(null);
      for (const m of r.messages) if (m.live || m.status === "pending" || m.status === "streaming") watch(m);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? "This conversation does not exist or was deleted." : "Could not load this conversation.");
    }
  }, [chatId, watch]);

  useEffect(() => {
    void load();
    const map = following.current;
    return () => { for (const c of map.values()) c.abort(); map.clear(); };
  }, [load]);

  const thread = useMemo(() => threadTo(messages, chat?.headId ?? null), [messages, chat?.headId]);
  // Ozo's suggestion belongs to the latest tool reply in the thread as shown; for any other reply there is no card and no plain yes.
  const shownHop = visibleHop(hop, thread, execs?.executions ?? []);
  const busy = thread.some((m) => m.status === "pending" || m.status === "streaming");
  const running = execs?.executions.find((e) => e.state === "running") ?? null;
  const runningPlan = plans.find((p) => p.state === "running") ?? null;
  // The plan to show: one waiting for approval, else the latest unless the owner discarded it (a blocked proposal is shown).
  const shownPlan = plans.find((p) => p.state === "proposed") ?? (plans[0] && (plans[0].state !== "discarded" || plans[0].notes.some((n) => n.startsWith("Blocked:"))) ? plans[0] : null);
  // Delegated work is written by the server as the agents progress, not streamed: look again every few seconds while it runs.
  useEffect(() => {
    if (!running && !runningPlan) return;
    const t = setInterval(() => { void load(); void loadExecs(); void loadPlans(); }, 3000);
    return () => clearInterval(t);
  }, [running?.id, runningPlan?.id, load, loadExecs, loadPlans]);
  useEffect(() => { if (stick.current) bottom.current?.scrollIntoView({ block: "end" }); }, [thread.length, thread[thread.length - 1]?.content.length]);
  useEffect(() => {
    const onScroll = () => { stick.current = window.innerHeight + window.scrollY >= document.body.scrollHeight - 120; };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const send = async (body: Record<string, unknown>) => {
    setError(null);
    stick.current = true;
    try {
      const r = await ws<{ user: Message; reply: Message; suggestMission: string[] | null }>("POST", `chats/${chatId}/messages`, body);
      setMessages((was) => [...was.filter((m) => m.id !== r.user.id), r.user, r.reply]);
      setChat((c) => (c ? { ...c, headId: r.reply.id } : c));
      setSuggest(r.suggestMission && typeof body.content === "string" ? { reasons: r.suggestMission, text: body.content } : null);
      watch(r.reply);
      void refreshChats();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The message was not sent.");
    }
  };
  const runMission = async (objective: string) => {
    try {
      const r = await ws<{ mission: { id: string } }>("POST", "missions", { objective: objective.slice(0, 4000), chatId, projectId: chat?.projectId ?? null, localOnly: chat?.localOnly ?? false });
      await navigate({ to: "/missions/$missionId", params: { missionId: r.mission.id } });
    } catch (e) { setError(e instanceof ApiError ? e.message : "The mission did not start."); }
  };
  const handOver = async (objective: string, o: DelegateOptions) => {
    setError(null);
    stick.current = true;
    try {
      await ws("POST", "executions", { chatId, objective, repo: o.repo, profile: o.profile, author: o.author, reviewer: o.reviewer });
      await Promise.all([load(), loadExecs(), loadCreative()]);
      void refreshChats();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The work was not handed over.");
      void load();
    }
  };
  // The owner named a tool ("hand this to Codex: ..."): their own words go straight to it. Ozo only carries them.
  const afterHop = async () => { setHop(null); setHopNote(null); stick.current = true; await Promise.all([load(), loadExecs()]); void refreshChats(); };
  const decideHop = async (action: "approve" | "decline" | "change", to?: string) => {
    if (!shownHop) return;
    setError(null);
    try {
      if (action === "approve") { await ws("POST", "relay/hop-approve", { hopId: shownHop.id, digest: shownHop.digest }); await afterHop(); }
      else if (action === "decline") { await ws("POST", "relay/hop-decline", { hopId: shownHop.id }); setHop(null); }
      else setHop((await ws<{ hop: HopView }>("POST", "relay/hop-change", { hopId: shownHop.id, to })).hop);
    } catch (e) { setError(e instanceof ApiError ? e.message : "That did not work."); }
  };
  // A plain "yes" typed while a proposal is showing approves that proposal only, as shown (its id and digest go with it).
  const sayYes = async (text: string) => {
    if (!shownHop) return;
    setError(null);
    try {
      const r = await ws<{ approved: boolean; reason: string | null }>("POST", "relay/hop-yes", { chatId, text, proposalId: shownHop.id, digest: shownHop.digest });
      if (r.approved) await afterHop(); else setError(r.reason ?? "Your yes was not used.");
    } catch (e) { setError(e instanceof ApiError ? e.message : "That did not work."); }
  };
  /** "Forward that to Gemini": the latest tool reply in this chat goes to the named tool through the ordinary forward. */
  const forwardLast = async (to: string, note: string) => {
    setError(null);
    stick.current = true;
    try {
      await ws("POST", "relay/forward-last", { chatId, to, note });
      await Promise.all([load(), loadExecs()]);
      void refreshChats();
    } catch (e) { setError(e instanceof ApiError ? e.message : "That was not forwarded."); }
  };
  /** `creativeOnly`: the words look like creative work but name no tool; the server answers "not_creative" unless this project is a creative one. */
  const relaySend = async (text: string, projectId?: string, creativeOnly = false, otherwise?: () => void) => {
    setError(null);
    stick.current = true;
    try {
      const r = await ws<{ kind: string; candidates?: { id: string; name: string }[]; chatId?: string; moved?: boolean }>("POST", "relay/send", { chatId, text, repo: null, profile: "read_only", ...(creativeOnly ? { creativeOnly: true } : {}), ...(projectId ? { projectId } : {}) });
      if (r.kind === "not_creative") { otherwise?.(); return; }
      // Two projects named in one message: ask which, rather than guess.
      if (r.kind === "ask") { setAskProject({ text, candidates: r.candidates ?? [] }); return; }
      setAskProject(null);
      // A project named in the message sends it in that project's Ozo conversation.
      if (r.moved && r.chatId) { void navigate({ to: "/c/$chatId", params: { chatId: r.chatId } }); void refreshChats(); return; }
      await Promise.all([load(), loadExecs()]);
      void refreshChats();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The work was not handed over.");
      void load();
    }
  };
  /** Unnamed text that reads like a hand-off: Ozo's language endpoint returns a work draft, a note draft or a question. It never creates an approval or starts anything. */
  const [ozoDone, setOzoDone] = useState<string | null>(null);
  const [ozoDraft, setOzoDraft] = useState<{ content: string; draft: Draft; plain: () => void } | null>(null);
  const [ozoApproval, setOzoApproval] = useState<Submitted | null>(null);
  const draftSeq = useRef(0);
  const [notesTick, setNotesTick] = useState(0);
  const askOzo = async (content: string, plain: () => void, pick?: { clarificationId: string; value: string }) => {
    setError(null);
    setOzoDraft(null);
    setOzoApproval(null);
    const mine = ++draftSeq.current; // only the newest request may show a draft: an older answer that arrives late is dropped
    try {
      const draft = await ws<Draft>("POST", pick ? "relay/draft-choose" : "relay/draft", pick ? pick : { chatId, text: content });
      if (mine !== draftSeq.current) return;
      setOzoDraft({ content, draft, plain });
    } catch (e) { if (mine === draftSeq.current) setError(e instanceof ApiError ? e.message : "Ozo could not read that."); }
  };
  /**
   * The owner's tap on the approval card, which exists only after they submitted the structured form. The card carries only the id of the approval the server
   * recorded; the server builds the work from its own record. There is no fallback to the manual hand-off.
   */
  const approveOzo = async (proposalId: string) => {
    setOzoDone(null);
    setError(null);
    stick.current = true;
    try {
      const r = await ws<{ chatId: string; action: string; duplicate: boolean }>("POST", "relay/ozo-approve", { proposalId, chatId });
      setOzoApproval(null);
      if (r.action === "create_task") setNotesTick((n) => n + 1);
      setOzoDone(r.action === "create_task" ? "Note saved. Nothing was started." : r.duplicate ? "That was already started." : null);
      if (r.chatId && r.chatId !== chatId) void navigate({ to: "/c/$chatId", params: { chatId: r.chatId } });
      await Promise.all([load(), loadExecs()]);
      void refreshChats();
    } catch (e) { setError(e instanceof ApiError ? e.message : "That was not started."); }
  };
  const manualCreate = async (text: string) => {
    setError(null);
    try { await ws("POST", "manual", { chatId, text }); await loadHandoffs(); stick.current = true; } catch (e) { setError(e instanceof ApiError ? e.message : "That was not prepared."); }
  };
  const handOff = async (objective: string) => {
    setError(null);
    stick.current = true;
    try {
      await ws("POST", "handoffs", { chatId, provider: "muse", objective });
      await load();
      void refreshChats();
    } catch (e) { setError(e instanceof ApiError ? e.message : "The brief was not written."); }
  };
  const propose = async (objective: string, repo: string | null) => {
    setError(null);
    try {
      await ws("POST", "plans", { chatId, objective, repo });
      await loadPlans();
    } catch (e) { setError(e instanceof ApiError ? e.message : "Ozo could not propose a plan."); }
  };
  const decidePlan = async (p: AgentPlan, action: "approve" | "discard" | "cancel") => {
    setError(null);
    stick.current = true;
    try {
      await ws("POST", `plans/${p.id}/${action}`, action === "approve" ? { digest: p.digest } : {});
      await Promise.all([load(), loadExecs(), loadPlans()]);
      void refreshChats();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "That did not work.");
      void loadPlans();
    }
  };
  const paste = async (content: string) => {
    setError(null);
    stick.current = true;
    try {
      await ws("POST", "handoffs/paste", { chatId, provider: "muse", content });
      await load();
    } catch (e) { setError(e instanceof ApiError ? e.message : "The reply was not added."); }
  };
  const stop = () => {
    if (runningPlan) { void decidePlan(runningPlan, "cancel"); return; }
    if (running) { void ws("POST", `executions/${running.id}/cancel`, {}).then(() => Promise.all([load(), loadExecs()])); return; }
    for (const m of thread) if (m.status === "pending" || m.status === "streaming") void ws("POST", `messages/${m.id}/cancel`, {}); };
  const switchTo = async (id: string) => {
    const head = latestLeaf(messages, id);
    const r = await ws<{ chat: Chat }>("PATCH", `chats/${chatId}`, { headId: head });
    setChat(r.chat);
  };
  const setProject = async (projectId: string | null) => {
    const r = await ws<{ chat: Chat }>("PATCH", `chats/${chatId}`, { projectId });
    setChat(r.chat);
    void refreshChats();
  };

  if (error && !chat) return <p role="alert" className="mx-auto mt-16 max-w-xl text-center text-muted">{error} <Link to="/" className="text-accent underline">Start a new chat</Link></p>;
  if (!chat) return <p className="mx-auto mt-16 max-w-xl text-center text-sm text-muted" role="status">Loading the conversation…</p>;
  if (chat.source === "station") {
    const model = chat.choice.kind === "model" ? chat.choice.model : "";
    const target = /^llama/i.test(model) ? "meta" : "qwen";
    return <section className="mx-auto max-w-3xl space-y-6 py-6">
      <h1 className="text-lg font-medium">Local only · {model}</h1>
      <ol aria-label="Messages" aria-live="polite" className="space-y-5">
        {thread.map(message => <li key={message.id} className="rounded-xl border border-border p-4">
          <strong>{message.role === "user" ? "You" : model}</strong>
          <p className="mt-2 whitespace-pre-wrap break-words">{message.content || message.status}</p>
        </li>)}
      </ol>
      {error && <p role="alert">{error}</p>}
      {busy ? <button type="button" onClick={stop}>Stop reply</button>
        : <a className="underline" href={"/?home=classic&ask=" + target}>Ask another question</a>}
    </section>;
  }
  const project = projects.find((p) => p.id === chat.projectId);

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-9rem)] max-w-3xl flex-col">
      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-muted">
        <FolderOpen className="size-3.5" />
        <label className="sr-only" htmlFor="ws-chat-project">Project</label>
        <select id="ws-chat-project" value={chat.projectId ?? ""} onChange={(e) => void setProject(e.target.value || null)} className="h-7 rounded-full border border-border bg-surface px-2 text-xs" title="Moving a chat changes which project's memory it can see and which chats can see it.">
          <option value="">No project</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {chat.localOnly && <span className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5"><Lock className="size-3" />Local only</span>}
        {project && <span className="text-subtle">Uses {project.name}'s instructions and memory</span>}
      </div>
      <ol className="flex flex-1 flex-col gap-6" aria-label="Messages" aria-live="polite">
        {thread.map((m) => {
          const ran = m.adapter === "execution" ? execs?.executions.find((x) => x.replyId === m.id) : undefined;
          return (
            <Fragment key={m.id}>
              <MessageItem m={m} all={messages} editing={editing === m.id} onEdit={() => setEditing(m.id)} onCancelEdit={() => setEditing(null)}
                onSubmitEdit={(text) => { setEditing(null); void send({ content: text, parentId: m.parentId, choice: chat.choice }); }}
                onRegenerate={() => void send({ regenerateOf: m.id, choice: chat.choice })} onSwitch={(id) => void switchTo(id)} onPaste={(t) => void paste(t)} />
              {ran && ran.state !== "running" && <HandoffInfo handoff={handoffs.find((h) => h.executionId === ran.id)} executionId={ran.id} label={toolLabel(ran.author)} />}
              {ran && ran.state !== "running" && <ReplyRelay exec={ran} installed={execs?.targets.installed ?? []} onError={setError} onStarted={() => { stick.current = true; void Promise.all([load(), loadExecs()]); void refreshChats(); }} />}
            </Fragment>
          );
        })}
      </ol>
      {suggest && (
        <div className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
          <p>This looks like substantial work ({suggest.reasons.join(", ")}). The chosen model is answering here. A mission would instead search public sources, draft with citations, get a review and save an artefact, in the background.</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => void runMission(suggest.text)} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent-fill px-3 text-xs text-accent-fg"><Rocket className="size-3.5" />Run as a mission</button>
            <button type="button" className="text-xs text-muted underline" onClick={() => setSuggest(null)}>Dismiss</button>
          </div>
        </div>
      )}
      {running && (
        <p className="mt-4 flex items-center gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
          <Users className="size-4 text-accent" />
          The agents are working on this. The result will appear here.
          <Link to="/executions/$executionId" params={{ executionId: running.id }} className="ml-auto text-accent underline">Watch them live</Link>
        </p>
      )}
      {askProject && (
        <section aria-label="Which project" className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
          <p>That names more than one project. Which one is it for?</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {askProject.candidates.map((c) => <button key={c.id} type="button" onClick={() => void relaySend(askProject.text, c.id)} className="h-8 rounded-lg border border-border bg-surface px-3 text-xs hover:bg-surface-2">{c.name}</button>)}
            <button type="button" onClick={() => setAskProject(null)} className="text-xs text-muted underline">Cancel</button>
          </div>
        </section>
      )}
      {manuals.length > 0 && <ol className="mt-4 flex flex-col gap-3" aria-label="Manual hand-overs">{manuals.map((m) => <ManualCard key={m.id} item={m} installed={execs?.targets.installed ?? []} onChanged={() => { void load(); void loadHandoffs(); }} onStarted={() => { void Promise.all([load(), loadExecs()]); }} />)}</ol>}
      {creative && (creative.state === "proposed" || creative.state === "queued") && <CreativeCard item={creative} onDecide={(a) => void decideCreative(a)} />}
      {shownHop && <HopCard hop={shownHop} installed={execs?.targets.installed ?? []} onDecide={(a, to) => void decideHop(a, to)} />}
      {!hop && hopNote && <p role="status" className="mt-3 text-xs text-muted">{hopNote}</p>}
      {shownPlan && <PlanCard p={shownPlan} onDecide={(a) => void decidePlan(shownPlan, a)} />}
      {ozoDone && <p role="status" className="mt-4 text-sm text-muted">{ozoDone}</p>}
      {ozoDraft && !ozoApproval && <OzoDraftCard key={JSON.stringify(ozoDraft.draft)} draft={ozoDraft.draft} chatId={chatId} onSubmitted={(p) => { draftSeq.current++; setOzoApproval(p); setOzoDraft(null); }} onChoose={(choose) => { const o = ozoDraft; void askOzo(o.content, o.plain, choose); }} onPrompt={() => { const o = ozoDraft; setOzoDraft(null); void manualCreate(parseManual(o.content) ? o.content : `Make an image of ${o.content}`); }} onPlain={() => { const p = ozoDraft.plain; setOzoDraft(null); p(); }} onClose={() => setOzoDraft(null)} />}
      {ozoApproval && <OzoApprovalCard proposal={ozoApproval} onApprove={(id) => approveOzo(id)} onClose={() => setOzoApproval(null)} />}
      {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
      <div ref={bottom} className="h-4" />
      <div className="sticky bottom-20 mt-2 bg-bg/95 pt-2 pb-3 backdrop-blur-sm md:bottom-0">
        <Composer key={chatId} voiceChat={chat.id === chatId ? chatId : undefined} models={models} busy={busy} onStop={stop} initialChoice={chat.choice}
          initialArtefact={attach}
          delegate={execs ? { targets: execs.targets, onDelegate: (text, o) => void handOver(text, o), onPropose: (text, repo) => void propose(text, repo) } : undefined}
          handoff={chat.localOnly ? undefined : { onHandoff: (text) => void handOff(text) }}
          onSend={(content, o) => {
            const plain = () => void send({ content, choice: o.choice, webSearch: o.webSearch, recall: o.recall, deep: o.deep, ...(o.artefactIds.length ? { artefactIds: o.artefactIds } : {}) });
            if (shownHop && isPlainYes(content)) void sayYes(content);
            else if (parseManual(content)) void manualCreate(content);
            else if (execs && parseForward(content)) void askOzo(content, plain);
            else if (execs && detectCreative(content, { creativeProject: true }) && !parseNamedTool(content)) void relaySend(content, undefined, true, plain);
            else if (execs && parseNamedTool(content)) void askOzo(content, plain);
            else if (execs && looksLikeRelay(content)) void askOzo(content, plain);
            else plain();
          }} />
        {execs && <SavedNotes refresh={notesTick} />}
        {execs && <NewWorkForm chatId={chatId} onSubmitted={(p) => { draftSeq.current++; setError(null); setOzoDone(null); setOzoDraft(null); setOzoApproval(p); }} />}
        <OzoModeChip />
        <p className="mt-1.5 hidden text-center text-[11px] text-subtle md:block">Replies can be wrong. Each reply shows which model wrote it and what it cost.</p>
      </div>
    </div>
  );
}

/** A plan Ozo proposed for this chat, as the server holds it. */
type AgentPlan = {
  id: string; state: "proposed" | "running" | "finished" | "cancelled" | "discarded"; maxParallel: number; digest: string; notes: string[];
  steps: { idx: number; objective: string; authorLabel: string; reviewerLabel: string; profile: string; repo: string | null; after: number[]; reasons: string[]; state: string; outcome: string; briefs?: { author: string; reviewer: string; revision: string } | null }[];
};
const profileLabel: Record<string, string> = { read_only: "read only", research: "research: web, no file changes", develop: "changes on a new branch" };
const stepState: Record<string, string> = { waiting: "waiting", running: "running", done: "finished", skipped: "not started", stopped: "stopped" };
const planTitle = (p: AgentPlan) => p.state === "proposed" ? "Ozo's plan: waiting for your approval" : p.state === "running" ? "Plan running"
  : p.notes.some((n) => n.startsWith("Blocked:")) ? "Ozo could not plan this now" : p.state === "finished" ? "Plan finished" : p.state === "cancelled" ? "Plan stopped" : "Plan discarded";
/** A brief shown in full: scrollable, never cut short. */
function FullText({ label, text }: { label: string; text: string }) {
  return (
    <div className="mt-1">
      <p className="text-[11px] text-subtle">{label}</p>
      <pre className="mt-0.5 max-h-64 overflow-y-auto rounded-lg border border-border bg-surface px-2 py-1.5 font-sans text-xs whitespace-pre-wrap">{text}</pre>
    </div>
  );
}

/** Ozo's proposal, or the plan's progress once approved. Nothing runs until the owner presses Approve. */
function PlanCard({ p, onDecide }: { p: AgentPlan; onDecide: (a: "approve" | "discard" | "cancel") => void }) {
  return (
    <section aria-label="Ozo's plan" className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
      <h3 className="font-medium">{planTitle(p)}</h3>
      <ol className="mt-2 flex flex-col gap-2">
        {p.steps.map((s) => {
          return (
            <li key={s.idx}>
              <p className="text-muted">Part {s.idx + 1}{s.after.length ? `, after part ${s.after.map((i) => i + 1).join(", ")}` : ""}</p>
              {p.state === "proposed" && s.briefs ? (
                <>
                  <FullText label={`Exactly what ${s.authorLabel} receives`} text={s.briefs.author} />
                  <FullText label={`Exactly what ${s.reviewerLabel} receives to review it (the work goes where marked)`} text={s.briefs.reviewer} />
                  <FullText label={`What ${s.authorLabel} receives if the reviewer asks for a revision (its previous work and the reviewer's findings go where marked, as data)`} text={s.briefs.revision} />
                  <p className="text-[11px] text-subtle">Approving covers these texts and where they go. The marked places are filled only with the tools' own output, the reviewer's findings and any note you add while it runs; nothing else is added, and a step whose text or destination changes is not sent.</p>
                </>
              ) : <FullText label="The brief for this part" text={s.objective} />}
              <p className="text-xs text-muted">{s.authorLabel}, reviewed by {s.reviewerLabel} · {profileLabel[s.profile] ?? s.profile}{s.repo ? ` · ${s.repo}` : ""}{p.state !== "proposed" ? ` · ${stepState[s.state] ?? s.state}${s.outcome && s.state !== "running" ? ` (${s.outcome.replaceAll("_", " ")})` : ""}` : ""}</p>
              {p.state === "proposed" && s.reasons.length > 0 && <ul className="mt-0.5 list-disc pl-5 text-[11px] text-subtle">{s.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
            </li>
          );
        })}
      </ol>
      <ul className="mt-2 flex flex-col gap-0.5 text-xs text-muted">{p.notes.map((n, i) => <li key={i} className={n.startsWith("Blocked:") ? "text-warn" : undefined}>{n}</li>)}</ul>
      {p.state === "proposed" && (
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={() => onDecide("approve")} className="inline-flex h-8 items-center rounded-lg bg-accent-fill px-3 text-xs text-accent-fg">Approve this plan and start</button>
          <button type="button" onClick={() => onDecide("discard")} className="text-xs text-muted underline">Discard</button>
        </div>
      )}
      {p.state === "running" && <button type="button" onClick={() => onDecide("cancel")} className="mt-3 text-xs text-muted underline">Stop the plan</button>}
    </section>
  );
}

function MessageItem({ m, all, editing, onEdit, onCancelEdit, onSubmitEdit, onRegenerate, onSwitch, onPaste }: {
  m: Message; all: Message[]; editing: boolean; onEdit: () => void; onCancelEdit: () => void; onSubmitEdit: (t: string) => void; onRegenerate: () => void; onSwitch: (id: string) => void; onPaste?: (t: string) => void;
}) {
  const [pasting, setPasting] = useState("");
  const [briefCopied, setBriefCopied] = useState(false);
  const handoffBrief = m.adapter === "handoff" ? briefFrom(m.content) : null;
  const [draft, setDraft] = useState(m.content);
  const [copied, setCopied] = useState(false);
  const [remembered, setRemembered] = useState<string | null>(null);
  const sibs = all.filter((x) => x.parentId === m.parentId && x.role === m.role).sort((a, b) => a.createdAt - b.createdAt);
  const at = sibs.findIndex((x) => x.id === m.id);
  const branch = sibs.length > 1 && (
    <span className="inline-flex items-center gap-0.5 text-[11px] text-subtle tabular-nums">
      <button type="button" aria-label="Previous version" disabled={at <= 0} onClick={() => onSwitch(sibs[at - 1]!.id)} className="rounded p-0.5 hover:bg-surface-2 disabled:opacity-30"><ChevronLeft className="size-3.5" /></button>
      {at + 1} of {sibs.length}
      <button type="button" aria-label="Next version" disabled={at >= sibs.length - 1} onClick={() => onSwitch(sibs[at + 1]!.id)} className="rounded p-0.5 hover:bg-surface-2 disabled:opacity-30"><ChevronRight className="size-3.5" /></button>
    </span>
  );
  const copy = async () => { await navigator.clipboard.writeText(m.content); setCopied(true); setTimeout(() => setCopied(false), 1500); };
  const [saved, setSaved] = useState<string | null>(null);
  const saveArtefact = async () => {
    const first = m.content.split("\n").find((l) => l.trim())?.replace(/^#+\s*/, "").trim() ?? "Saved reply";
    try {
      const r = await ws<{ artefact: { id: string } }>("POST", "artefacts", { title: first.slice(0, 80), kind: "markdown", content: m.content, chatId: m.chatId, fromMessage: m.id });
      setSaved(r.artefact.id);
    } catch (e) { setRemembered(e instanceof ApiError ? e.message : "Not saved."); }
  };
  const remember = async () => {
    const text = window.prompt("Save to memory (edit if you like):", m.content.slice(0, 300));
    if (!text) return;
    try { await ws("POST", `messages/${m.id}/remember`, { text, scope: "personal" }); setRemembered("Saved to memory, local models only. Allow cloud models on the Memory page."); } catch (e) { setRemembered(e instanceof ApiError ? e.message : "Not saved."); }
  };

  if (m.role === "user") {
    return (
      <li className="group flex flex-col items-end gap-1">
        {editing ? (
          <div className="w-full max-w-[85%] rounded-2xl border border-accent bg-surface p-3">
            <label className="sr-only" htmlFor={`edit-${m.id}`}>Edit message</label>
            <textarea id={`edit-${m.id}`} value={draft} onChange={(e) => setDraft(e.target.value)} rows={4} className="w-full resize-y bg-transparent text-[15px] outline-none" />
            <div className="mt-2 flex justify-end gap-2">
              <button type="button" onClick={onCancelEdit} className="h-8 rounded-full px-3 text-sm text-muted hover:bg-surface-2">Cancel</button>
              <button type="button" onClick={() => draft.trim() && onSubmitEdit(draft.trim())} className="h-8 rounded-full bg-accent-fill px-3 text-sm text-accent-fg">Send edited</button>
            </div>
          </div>
        ) : (
          <div className="max-w-[85%] rounded-2xl rounded-br-md bg-nav-active px-4 py-2.5 text-[15px] leading-6 whitespace-pre-wrap">{m.content.replace(/<attachment name="([^"]*)">[\s\S]*?<\/attachment>/g, "📎 $1")}</div>
        )}
        <div className="flex items-center gap-2 opacity-70 group-hover:opacity-100">
          {branch}
          {!editing && <button type="button" onClick={onEdit} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-2"><Pencil className="size-3" />Edit</button>}
        </div>
      </li>
    );
  }

  const writing = m.status === "pending" || m.status === "streaming";
  // A delegated reply's "model" is the author and reviewer, such as claude_code+codex.
  const label = m.adapter === "execution" ? (m.model ?? "").split("+").map(toolLabel).join(" + ") : m.model ?? "";
  return (
    <li className="flex gap-3">
      <img src={portrait(m.character)} alt="" className="mt-0.5 size-8 shrink-0 rounded-full border border-border bg-surface-2 object-cover object-top" />
      <div className="min-w-0 flex-1">
        <p className="mb-1 flex flex-wrap items-center gap-x-2 text-xs text-muted">
          <span className="font-medium text-fg">{label || (writing ? "Choosing a model…" : "No model")}</span>
          {m.routeReason && <span className="text-subtle">{m.routeReason}</span>}
        </p>
        {m.content ? <Markdown text={m.content} /> : writing ? <p className="text-sm text-muted" role="status">Thinking…</p> : null}
        {m.status === "complete" && m.content && <ReadAloud character={m.character} text={m.content} />}
        {writing && m.content && <span className="ws-caret" aria-hidden="true" />}
        {m.status === "failed" && <p role="alert" className="mt-2 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{m.error ?? "The reply failed."}</p>}
        {m.status === "interrupted" && <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{m.error ?? "This reply was interrupted."}</p>}
        {m.status === "cancelled" && <p className="mt-2 text-xs text-muted">Stopped.</p>}
        {handoffBrief !== null && (
          <div className="mt-3 rounded-xl border border-border bg-surface-2 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => { void navigator.clipboard.writeText(handoffBrief).then(() => { setBriefCopied(true); setTimeout(() => setBriefCopied(false), 1500); }); }} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent-fill px-3 text-xs text-accent-fg">{briefCopied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}{briefCopied ? "Copied" : "Copy brief"}</button>
              <a href={handoffProviders.muse.url} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs"><ExternalLink className="size-3.5" />Open Muse</a>
            </div>
            <label htmlFor={`paste-${m.id}`} className="mt-3 block text-xs text-muted">Paste Muse's reply</label>
            <textarea id={`paste-${m.id}`} value={pasting} onChange={(e) => setPasting(e.target.value)} rows={4} placeholder="Paste Muse's answer here" className="mt-1 w-full resize-y rounded-lg border border-border bg-surface p-2 text-sm outline-none focus:border-accent" />
            <button type="button" disabled={!pasting.trim() || !onPaste} onClick={() => { onPaste?.(pasting.trim()); setPasting(""); }} className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs disabled:opacity-40"><ClipboardPaste className="size-3.5" />Add the reply to this conversation</button>
          </div>
        )}
        {m.refs.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Context and sources used">
            {m.refs.map((r) => r.kind === "chat" ? (
              <Link key={r.kind + r.id} to="/c/$chatId" params={{ chatId: r.chatId ?? r.id }} className="inline-flex max-w-64 items-center gap-1 truncate rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] text-muted hover:text-fg"><History className="size-3 shrink-0" />{r.title}</Link>
            ) : r.kind === "artefact" ? (
              <Link key={r.kind + r.id} to="/artefacts/$artefactId" params={{ artefactId: r.id }} className="inline-flex max-w-64 items-center gap-1 truncate rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] text-muted hover:text-fg"><FileText className="size-3 shrink-0" />Artefact: {r.title}</Link>
            ) : r.kind === "source" ? (
              <a key={r.kind + r.id} href={r.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex max-w-64 items-center gap-1 truncate rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] text-muted hover:text-fg"><Globe className="size-3 shrink-0" />{r.title}</a>
            ) : (
              <span key={r.kind + r.id} className="inline-flex max-w-64 items-center gap-1 truncate rounded-full border border-border bg-surface-2 px-2.5 py-1 text-[11px] text-muted"><BookMarked className="size-3 shrink-0" />{r.kind === "memory" ? "Memory: " : r.kind === "import" ? "Imported, " : "Artefact: "}{r.title}</span>
            ))}
          </div>
        )}
        {!writing && (
          <div className="mt-2 flex flex-wrap items-center gap-1 text-[11px] text-subtle">
            {branch}
            <button type="button" onClick={() => void copy()} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-surface-2 hover:text-fg">{copied ? <Check className="size-3" /> : <Copy className="size-3" />}{copied ? "Copied" : "Copy"}</button>
            {m.adapter !== "handoff" && <button type="button" onClick={onRegenerate} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-surface-2 hover:text-fg"><RefreshCw className="size-3" />Regenerate</button>}
            {m.status === "complete" && <button type="button" onClick={() => void remember()} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-surface-2 hover:text-fg"><BookMarked className="size-3" />Remember</button>}
            {m.status === "complete" && (saved ? <Link to="/artefacts/$artefactId" params={{ artefactId: saved }} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 underline"><FileText className="size-3" />Saved as an artefact</Link>
              : <button type="button" onClick={() => void saveArtefact()} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-surface-2 hover:text-fg"><FileText className="size-3" />Save as artefact</button>)}
            {(m.inputTokens !== null || m.outputTokens !== null) && <span className="ml-1 tabular-nums" title="Tokens in and out">{m.inputTokens ?? "?"} in · {m.outputTokens ?? "?"} out</span>}
            <span className="tabular-nums">{m.adapter === "ollama" ? "· local, no charge" : m.costMicro ? `· ${usd(m.costMicro)}` : ""}</span>
            {remembered && <span role="status" className="ml-2">{remembered}</span>}
          </div>
        )}
      </div>
    </li>
  );
}

/** The start page: greeting, the message box front and centre, and a project picker. Sending creates the chat. */
export function NewChat(props: { projectId?: string | null }) {
  const session = usePlatformSession();
  return canUseChat(session) ? <OwnerNewChat {...props} /> : <NotForViewers />;
}

function OwnerNewChat({ projectId: initialProject }: { projectId?: string | null }) {
  const navigate = useNavigate();
  const models = useModels();
  const { projects } = useChatList();
  const [projectId, setProjectId] = useState<string | null>(initialProject ?? null);
  const [localOnly, setLocalOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const connected = models ? models.models.length > 0 : true;
  const [targets, setTargets] = useState<DelegateTargets | null>(null);
  useEffect(() => { void ws<{ targets: DelegateTargets }>("GET", "executions").then((r) => setTargets(r.targets)).catch(() => setTargets(null)); }, []);

  const handOver = async (objective: string, o: DelegateOptions) => {
    setSending(true);
    setError(null);
    try {
      const { chat } = await ws<{ chat: Chat }>("POST", "chats", { projectId, localOnly });
      await ws("POST", "executions", { chatId: chat.id, objective, repo: o.repo, profile: o.profile, author: o.author, reviewer: o.reviewer });
      void refreshChats();
      await navigate({ to: "/c/$chatId", params: { chatId: chat.id } });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The work was not handed over.");
      setSending(false);
    }
  };

  const handOff = async (objective: string) => {
    setSending(true);
    setError(null);
    try {
      const { chat } = await ws<{ chat: Chat }>("POST", "chats", { projectId, localOnly });
      await ws("POST", "handoffs", { chatId: chat.id, provider: "muse", objective });
      void refreshChats();
      await navigate({ to: "/c/$chatId", params: { chatId: chat.id } });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The brief was not written.");
      setSending(false);
    }
  };

  const start = async (content: string, o: SendOptions) => {
    setError(null);
    // "forward that to Gemini" needs an earlier reply, and a new chat has none.
    // Ozo never hands work over by itself, so a first message that names a tool cannot start anything: start the chat, then ask again to get a card to approve.
    if (targets && parseNamedTool(content)) { setError("Start the chat first, then ask again there. Ozo will show a card, and nothing is sent to the tool until you approve it."); return; }
    if (targets && parseForward(content)) { setError("Which reply do you mean? A new chat has no reply to pass on yet. Open the reply you want and choose \"Send this reply to another tool\"."); return; }
    setSending(true);
    try {
      const { chat } = await ws<{ chat: Chat }>("POST", "chats", { projectId, choice: o.choice, localOnly });
      await ws("POST", `chats/${chat.id}/messages`, { content, choice: o.choice, webSearch: o.webSearch, recall: o.recall, deep: o.deep });
      void refreshChats();
      await navigate({ to: "/c/$chatId", params: { chatId: chat.id } });
    } catch (e) {
      setError(e instanceof ApiError ? (e.code === "not_found" ? "The assistant module is switched off. Turn it on in Settings." : e.message) : "Could not start the chat.");
      setSending(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-10rem)] max-w-3xl flex-col justify-center gap-6">
      <div className="flex items-center gap-3">
        <img src={portrait("ozo")} alt="" className="size-12 rounded-full border border-border bg-surface-2 object-cover object-top" />
        <div>
          <h1 className="text-2xl font-medium tracking-tight">{greeting}. What do you want done?</h1>
          <p className="text-sm text-muted">Ask a question or describe a piece of work. Mission Control picks a suitable model, or you can choose.</p>
        </div>
      </div>
      <Composer models={models} busy={sending} initialChoice={{ kind: "auto" }} autoFocus onSend={(c, o) => void start(c, o)}
        delegate={targets ? { targets, onDelegate: (c, o) => void handOver(c, o) } : undefined}
        handoff={localOnly ? undefined : { onHandoff: (c) => void handOff(c) }}
        projectPicker={
          <>
            <label className="sr-only" htmlFor="ws-new-project">Project</label>
            <select id="ws-new-project" value={projectId ?? ""} onChange={(e) => setProjectId(e.target.value || null)} className="h-8 max-w-40 rounded-full border border-border bg-surface px-3 text-xs" title="A project's instructions and memory apply to its chats">
              <option value="">No project</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <button type="button" aria-pressed={localOnly} onClick={() => setLocalOnly(!localOnly)} title="Keep this whole conversation on your own computer"
              className={cn("inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs", localOnly ? "border-accent bg-accent-fill text-accent-fg" : "border-border bg-surface text-muted hover:text-fg")}><Lock className="size-3.5" />Private</button>
          </>
        } />
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {models && !connected && (
        <p className="rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
          No model is connected yet. <Link to="/connections" className="text-accent underline">Open Connections</Link> to add your Claude API key or check your local models.
        </p>
      )}
    </div>
  );
}
