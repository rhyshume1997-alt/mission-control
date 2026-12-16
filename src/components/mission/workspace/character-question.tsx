import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { ws, refreshChats, type Chat } from "@/lib/mission/workspace/client";
import { getSessionGeneration } from "@/lib/mission/workspace/session-generation";
import { matchingModels } from "@/lib/mission/workspace/character-models";
import type { ModelOption } from "@/lib/mission/workspace/client";
import { OzoApprovalCard, OzoDraftForm, type Submitted } from "./ozo-route-card";

export function CharacterQuestion({ target }: { target: "claude" | "qwen" | "meta" }) {
  const navigate = useNavigate();
  type Catalogue = { models: ModelOption[]; requestId: string };
  const [catalogue, load] = useState<Catalogue>();
  const sending = useRef(false);
  const models = target === "claude" ? [] : matchingModels(target, catalogue?.models ?? []);
  const [selected, select] = useState("");
  const model = models.find(m => m.model === selected);
  const [text, write] = useState("");
  const [error, warn] = useState("");
  const [busy, wait] = useState(false);
  const [draft, prepare] = useState<string>();
  const [proposal, review] = useState<Submitted>();
  const generation = useRef(getSessionGeneration());
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const current = () => mounted.current && generation.current === getSessionGeneration();
  useEffect(() => {
    if (target === "claude") return;
    let cancelled = false;
    void ws<Catalogue>("GET", "station-models").then(result => {
      if (!cancelled && current()) load(result);
    }).catch(() => { if (!cancelled && current()) warn("Local models unavailable."); });
    return () => { cancelled = true; };
  }, [target]);
  const open = async (chatId: string) => {
    if (!current()) return;
    void refreshChats();
    await navigate({ to: "/c/$chatId", params: { chatId } });
  };
  const name = target === "claude" ? "Claude Code" : target === "meta" ? "Llama" : "Qwen";
  async function send() {
    if (busy || !current() || !text.trim() || (target !== "claude" && !model)) return;
    if (sending.current) return;
    sending.current = true;
    wait(true);
    warn("");
    try {
      if (target === "claude") {
        const { chat } = await ws<{ chat: Chat }>("POST", "chats", { projectId: null, localOnly: false });
        if (current()) prepare(chat.id);
        return;
      }
      if (!model || !catalogue) return;
      const result = await ws<{ chatId: string }>("POST", "station-question", {
        requestId: catalogue.requestId, target, model: model.model, content: text.trim(),
      });
      await open(result.chatId);
    } catch { if (current()) warn("Could not confirm delivery. Check your chats before reloading this form."); }
    finally { sending.current = false; if (current()) wait(false); }
  }
  async function approve(proposalId: string) {
    if (!current() || !draft || busy) return;
    if (sending.current) return;
    sending.current = true;
    wait(true);
    try {
      const result = await ws<{ chatId: string }>("POST", "relay/ozo-approve", { proposalId, chatId: draft });
      await open(result.chatId || draft);
    } catch { if (current()) warn("Could not confirm approval. Check the conversation before trying again."); }
    finally { sending.current = false; if (current()) wait(false); }
  }
  return <section className="mx-auto max-w-xl space-y-4 p-6">
    <a className="text-sm underline" href={"/universe?renderer=real&focus=agent%3A" + target}>← Return to station</a>
    <h1 className="text-2xl font-semibold">Ask {name}</h1>
    {proposal ? <OzoApprovalCard proposal={proposal} onApprove={approve} onClose={() => review(undefined)} />
      : draft ? <OzoDraftForm chatId={draft} draft={null} prefill={{ project: null, workKind: "code_change", executor: "claude", description: text }} onSubmitted={value => { if (current()) review(value); }} />
      : <>
        {target === "claude" ? <p>Prepare a read-only request for suggested code changes in a new conversation. Ozo checks availability. You review and approve the request before work starts.</p>
          : !catalogue ? <p>Checking local models…</p>
          : !models.length ? <p>No matching local model is available. No other model will answer in its place.</p>
          : <label>Local model<select className="mt-2 block w-full rounded-lg border bg-surface p-3" disabled={busy} value={selected} onChange={e => select(e.target.value)}>
            <option value="">Choose an installed model</option>
            {models.map(m => <option key={m.model} value={m.model}>{m.model}</option>)}
          </select></label>}
        {(target === "claude" || !!model) && <>
          <textarea maxLength={4000} aria-label="Your question" className="block min-h-36 w-full rounded-xl border bg-surface p-3" disabled={busy} value={text} onChange={e => write(e.target.value)} />
          <button type="button" className="rounded-xl border px-4 py-2 disabled:opacity-50" disabled={!text.trim() || busy} onClick={send}>
            {busy ? "Please wait…" : target === "claude" ? "Prepare draft" : "Send to " + model?.model}
          </button>
        </>}
      </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
