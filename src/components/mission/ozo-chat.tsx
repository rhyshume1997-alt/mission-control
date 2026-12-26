import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";

/**
 * Chat with one AI: the owner's messages and that AI's replies, kept on the host (so a reload keeps them), with a button
 * that brings the other AIs in for two rounds and Ozo's summing up. Every reply is written with no tools, as in Ask, so
 * there is nothing to approve. Every line shown comes from the host's records; nothing here makes a reply up.
 */
export type ChatTool = "claude_code" | "codex" | "gemini" | "grok";
export type ChatEntry = { id: string; kind: "owner" | "reply" | "round" | "summary" | "note"; author: string; label: string; round: number | null; state: "waiting" | "answering" | "done" | "failed" | "stopped"; text: string | null; error: string | null; at: number };
export type ChatRecord = { id: string; tool: ChatTool; label: string; busy: boolean; entries: ChatEntry[] };
type Availability = { ok: boolean; why: string | null };

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/v1/ozo-chat${path}`, {
    method,
    credentials: "same-origin",
    headers: method === "POST" ? { "content-type": "application/json", "x-mc-request": "1" } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { message?: string; error?: string };
  if (!response.ok) throw new Error(data.message ?? (response.status === 404 ? "Chat isn't available for this sign-in." : "Ozo couldn't send that."));
  return data;
}

export function useChat(tool: ChatTool | null) {
  const [chat, setChat] = useState<ChatRecord | null>(null);
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function refresh(id = chat?.id) {
    if (!tool) return;
    try {
      const r = id ? await call<{ chat: ChatRecord; availability: Availability }>("GET", `/${id}`) : await call<{ chat: ChatRecord | null; availability: Availability }>("GET", `?tool=${tool}`);
      setChat(r.chat);
      setAvailability(r.availability);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Ozo couldn't read the chat."); }
    finally { setLoaded(true); }
  }
  useEffect(() => {
    setChat(null);
    setAvailability(null);
    setMessage("");
    setLoaded(false);
    if (tool) void refresh(undefined);
    return () => { if (timer.current) clearTimeout(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);
  // Polls only while a reply is on its way.
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (tool && chat?.busy) timer.current = setTimeout(() => void refresh(), 2500);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat, tool]);

  async function act(run: () => Promise<void>) {
    if (sending) return;
    setSending(true);
    setMessage("");
    try { await run(); } catch (error) { setMessage(error instanceof Error ? error.message : "Ozo couldn't send that."); }
    finally { setSending(false); }
  }
  const ensure = async (): Promise<ChatRecord> => chat ?? (await call<{ chat: ChatRecord }>("POST", "", { tool })).chat;
  return {
    chat, availability, loaded, sending, message,
    send: (text: string) => act(async () => {
      const c = await ensure();
      const r = await call<{ chat?: ChatRecord; work?: boolean; message?: string }>("POST", `/${c.id}/message`, { text });
      if (r.work) { setChat(c); setMessage(`${r.message} Send it from your project chat (Projects, then "Open Ozo conversation") and tap approve once.`); return; }
      setChat(r.chat!);
    }),
    others: () => act(async () => { if (chat) setChat((await call<{ chat: ChatRecord }>("POST", `/${chat.id}/others`, {})).chat); }),
    stop: () => act(async () => { if (chat) setChat((await call<{ chat: ChatRecord }>("POST", `/${chat.id}/stop`, {})).chat); }),
    fresh: () => act(async () => { setChat((await call<{ chat: ChatRecord }>("POST", "", { tool })).chat); }),
  };
}
export type ChatState = ReturnType<typeof useChat>;

function stateLine(e: ChatEntry): string | null {
  if (e.state === "waiting") return "Waiting for the PC to pick this up…";
  if (e.state === "answering") return "Writing a reply…";
  if (e.state === "failed") return `Didn't answer: ${e.error ?? "no reply"}`;
  if (e.state === "stopped") return "Stopped.";
  return null;
}

/** The chat itself: the conversation, the message box, and Bring in the others / Stop / New chat. */
export function ChatBox({ chat: state, name, autoFocus = true }: { chat: ChatState; name: string; autoFocus?: boolean }) {
  const { chat, availability, loaded, sending, message } = state;
  const [text, setText] = useState("");
  const list = useRef<HTMLOListElement | null>(null);
  const entries = chat?.entries ?? [];
  const lastState = entries.at(-1)?.state;
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [entries.length, lastState]);
  const blocked = availability?.ok === false;
  const busy = chat?.busy ?? false;
  const said = entries.some((e) => e.kind === "owner");
  const submit = () => {
    const t = text.trim();
    if (!t || busy || blocked) return;
    void state.send(t).then(() => setText(""));
  };
  return (
    <div className="grid min-h-0 gap-2" data-testid="chat-box">
      <p className="text-xs text-muted">{name} answers with no tools: it can't open your files, use your PC or change anything, so there's nothing to approve.</p>
      {availability?.why && <p role="note" data-testid="chat-availability" className={`rounded-xl border px-3 py-2 text-xs ${blocked ? "border-warn text-warn" : "border-border text-muted"}`}>{availability.why}</p>}
      <ol ref={list} aria-label={`Chat with ${name}`} aria-live="polite" className="grid max-h-[42dvh] min-h-0 content-start gap-2 overflow-y-auto pr-1" data-testid="chat-entries">
        {!loaded && <li className="text-sm text-muted">Reading the chat…</li>}
        {loaded && !entries.length && <li className="text-sm text-muted">No messages yet. Say hello to {name}.</li>}
        {entries.map((e) => {
          const line = stateLine(e);
          return (
            <li key={e.id} data-kind={e.kind} data-author={e.author} data-state={e.state}
              className={`grid gap-0.5 rounded-2xl px-3 py-2 text-sm ${e.kind === "owner" ? "ml-6 bg-accent/15" : e.kind === "summary" ? "border border-accent bg-surface" : e.kind === "note" ? "text-xs text-muted" : "mr-6 bg-surface"}`}>
              <span className="text-xs font-semibold text-muted">{e.label}</span>
              {e.text && <span className="whitespace-pre-wrap break-words">{e.text}</span>}
              {line && <span className={`text-xs ${e.state === "failed" ? "text-warn" : "text-muted"}`}>{line}</span>}
            </li>
          );
        })}
      </ol>
      {message && <p role="alert" className="rounded-xl border border-warn px-3 py-2 text-xs text-warn">{message}</p>}
      <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <label className="sr-only" htmlFor="chat-text">Message to {name}</label>
        <Textarea id="chat-text" data-testid="chat-input" autoFocus={autoFocus} value={text} maxLength={2000} rows={2} disabled={blocked} placeholder={blocked ? `${name} can't answer right now` : `Message ${name}…`}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" data-testid="chat-send" disabled={sending || busy || blocked || !text.trim()}>Send</Button>
          {busy
            ? <Button type="button" variant="secondary" data-testid="chat-stop" onClick={() => void state.stop()}>Stop</Button>
            : <Button type="button" variant="secondary" data-testid="chat-others" disabled={sending || !said} title={said ? undefined : "Say something first"} onClick={() => void state.others()}>Bring in the others</Button>}
          {chat && entries.length > 0 && !busy && <Button type="button" variant="ghost" onClick={() => void state.fresh()}>New chat</Button>}
        </div>
        <p className="text-xs text-muted">"Bring in the others" lets the other AIs read this chat and reply to it and to each other for two rounds, then Ozo sums up.</p>
      </form>
    </div>
  );
}
