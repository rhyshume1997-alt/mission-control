import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Panel } from "@/components/mission/bits";

/**
 * Ozo Ask: one box. The owner types what he needs; Ozo passes it to the AIs as a plain question (they get no tools), and
 * the answers and one combined result come back here. No approval card, because nothing can change. A request that would
 * change code is pointed at the approve-once path instead.
 */
export type AskItem = { id: string; stage: number; tool: string; label: string; role: "answer" | "check" | "final" | "summary"; state: string; answer: string | null; error: string | null; sent: string | null };
export type AskRecord = { id: string; question: string; kind: "writing" | "website" | "research"; url: string | null; state: string; summary: string | null; note: string | null; pageNote: string | null; createdAt: number; finishedAt?: number | null; items: AskItem[] };
type Item = AskItem;
type Ask = AskRecord;

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/v1/ozo-ask${path}`, {
    method,
    credentials: "same-origin",
    headers: method === "POST" ? { "content-type": "application/json", "x-mc-request": "1" } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { message?: string; error?: string };
  if (!response.ok) throw new Error(data.message ?? (response.status === 403 ? "Preview sessions can't send." : "Ozo couldn't send that."));
  return data;
}

const roleWord: Record<Item["role"], string> = { answer: "answer", check: "check", final: "finished version", summary: "summary" };
const kindWord: Record<Ask["kind"], string> = { writing: "Writing: one writes, one checks", website: "Website review", research: "Research: several answer, Ozo combines" };
const live = (a: Ask) => a.state === "running" || a.state === "preparing";

function itemStatus(i: Item): string {
  if (i.state === "done") return "";
  if (i.state === "claimed") return "is answering…";
  if (i.state === "queued") return "waiting for the desktop…";
  if (i.state === "waiting") return "next";
  if (i.state === "failed") return `didn't answer: ${i.error ?? "no reply"}`;
  return "stopped";
}

/**
 * The one Ask client: the owner's questions and their answers, read from /api/v1/ozo-ask, polled only while one is being
 * answered. Shared by the Ozo page and the Universe, so both use exactly the same routes and checks.
 */
export function useAsks(enabled = true) {
  const [asks, setAsks] = useState<Ask[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function refresh() {
    try { setAsks((await call<{ asks: Ask[] }>("GET", "")).asks); } catch { /* shown on the next send */ }
  }
  useEffect(() => {
    if (enabled) void refresh();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [enabled]);
  // Polls only while something is still being answered.
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (enabled && asks.some(live)) timer.current = setTimeout(() => void refresh(), 3000);
  }, [asks, enabled]);

  async function send() {
    const question = text.trim();
    if (!question || sending) return;
    setSending(true);
    setMessage("");
    try {
      const r = await call<{ ask?: Ask; work?: boolean; message?: string }>("POST", "", { text: question });
      if (r.work) setMessage(`${r.message} Send it from your project chat (Projects, then "Open Ozo conversation") and tap approve once.`);
      else { setText(""); await refresh(); }
    } catch (error) { setMessage(error instanceof Error ? error.message : "Ozo couldn't send that."); }
    finally { setSending(false); }
  }
  const stop = (id: string) => void call("POST", `/${id}/stop`, {}).then(refresh).catch(() => undefined);
  return { asks, text, setText, sending, message, send, stop, refresh };
}
export type AskState = ReturnType<typeof useAsks>;

/** The question box: a text field and Ask. */
export function AskForm({ ask, compact = false }: { ask: AskState; compact?: boolean }) {
  const { text, setText, sending, message, send } = ask;
  return (
      <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <label className="block text-sm">
          What do you need?
          <Textarea value={text} maxLength={2000} placeholder={compact ? "e.g. write me a carousel on protein myths" : "e.g. write me a carousel on protein myths · look at rdhcoaching.com and tell me what to fix · what's the best way to…"} onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send(); } }} />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={sending || !text.trim()}>{sending ? "Sending…" : "Ask"}</Button>
          <span className="text-xs text-muted">Claude, Codex, Gemini and Grok answer with no access to your files or PC, so there's nothing to approve.</span>
        </div>
        {message && <p role="status" className="text-sm">{message}</p>}
      </form>
  );
}

/** One question with Ozo's combined result and each AI's reply underneath. */
export function AskAnswer({ a, onStop }: { a: Ask; onStop: (id: string) => void }) {
  return (
          <article key={a.id} className="space-y-2 rounded-lg border border-border p-3">
            <p className="whitespace-pre-wrap break-words text-sm font-medium">{a.question}</p>
            <p className="text-xs text-muted">{kindWord[a.kind]}{a.pageNote ? ` · ${a.pageNote}` : ""}</p>
            {a.summary && (
              <div className="rounded-lg bg-surface-2 p-3">
                <p className="mb-1 text-xs font-medium">Ozo's result</p>
                <p className="whitespace-pre-wrap break-words text-sm">{a.summary}</p>
              </div>
            )}
            {live(a) && <p role="status" className="text-sm">Working on it…</p>}
            {a.note && <p className="text-sm text-muted">{a.note}</p>}
            {a.items.length > 0 && (
              <details>
                <summary className="cursor-pointer text-sm">Each AI's reply</summary>
                <div className="mt-2 space-y-2">
                  {a.items.map((i) => (
                    <div key={i.id} className="rounded-lg border border-border p-2">
                      <p className="text-xs font-medium">{i.label}, {roleWord[i.role]} {itemStatus(i)}</p>
                      {i.answer && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{i.answer}</p>}
                      {i.sent && (
                        <details className="mt-1">
                          <summary className="cursor-pointer text-xs text-muted">What Ozo sent</summary>
                          <pre className="mt-1 whitespace-pre-wrap break-words text-xs">{i.sent}</pre>
                        </details>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            )}
            {live(a) && <Button variant="secondary" onClick={() => onStop(a.id)}>Stop</Button>}
          </article>
  );
}

export function OzoAsk() {
  const ask = useAsks();
  return (
    <Panel title="Ask the AIs">
      <AskForm ask={ask} />
      <div className="mt-4 space-y-4">
        {ask.asks.map((a) => <AskAnswer key={a.id} a={a} onStop={ask.stop} />)}
      </div>
    </Panel>
  );
}
