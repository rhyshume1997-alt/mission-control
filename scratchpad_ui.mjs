import fs from "node:fs";
const p = "src/components/mission/workspace/chat-view.tsx";
let s = fs.readFileSync(p, "utf8");
const must = (a, b) => { if (!s.includes(a)) throw new Error("missing: " + a.slice(0, 60)); s = s.replace(a, b); };
must('import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";',
  'import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";\nimport { parseNamedTool, relayLabel, relayTools, type RelayTool } from "@/lib/mission/workspace/relay";');
must('const [execs, setExecs] = useState<{ executions: { id: string; replyId: string | null; state: string; author: string; reviewer: string }[]; targets: DelegateTargets } | null>(null);',
  'const [execs, setExecs] = useState<{ executions: { id: string; replyId: string | null; state: string; author: string; reviewer: string }[]; targets: DelegateTargets } | null>(null);');
must(`        {thread.map((m) => (
          <MessageItem key={m.id} m={m} all={messages} editing={editing === m.id} onEdit={() => setEditing(m.id)} onCancelEdit={() => setEditing(null)}
            onSubmitEdit={(text) => { setEditing(null); void send({ content: text, parentId: m.parentId, choice: chat.choice }); }}
            onRegenerate={() => void send({ regenerateOf: m.id, choice: chat.choice })} onSwitch={(id) => void switchTo(id)} onPaste={(t) => void paste(t)} />
        ))}`,
`        {thread.map((m) => {
          const ran = m.adapter === "execution" ? execs?.executions.find((x) => x.replyId === m.id) : undefined;
          return (
            <Fragment key={m.id}>
              <MessageItem m={m} all={messages} editing={editing === m.id} onEdit={() => setEditing(m.id)} onCancelEdit={() => setEditing(null)}
                onSubmitEdit={(text) => { setEditing(null); void send({ content: text, parentId: m.parentId, choice: chat.choice }); }}
                onRegenerate={() => void send({ regenerateOf: m.id, choice: chat.choice })} onSwitch={(id) => void switchTo(id)} onPaste={(t) => void paste(t)} />
              {ran && ran.state !== "running" && <ReplyRelay exec={ran} installed={execs?.targets.installed ?? []} onStarted={() => { stick.current = true; void Promise.all([load(), loadExecs()]); void refreshChats(); }} onError={setError} />}
            </Fragment>
          );
        })}`);
must('          onSend={(content, o) => void send({ content,',
  '          onSend={(content, o) => (execs && parseNamedTool(content) ? void relaySend(content) : void send({ content,');
must("...(o.artefactIds.length ? { artefactIds: o.artefactIds } : {}) })} />\n        <p className=\"mt-1.5 hidden",
  "...(o.artefactIds.length ? { artefactIds: o.artefactIds } : {}) }))} />\n        <p className=\"mt-1.5 hidden");
must('  const handOff = async (objective: string) => {',
`  // The owner named a tool ("hand this to Codex: ..."): their own words go straight to it. Ozo only carries them.
  const relaySend = async (text: string) => {
    setError(null);
    stick.current = true;
    try {
      await ws("POST", "relay/send", { chatId, text, repo: null, profile: "read_only" });
      await Promise.all([load(), loadExecs()]);
      void refreshChats();
    } catch (e) { setError(e instanceof ApiError ? e.message : "The work was not handed over."); void load(); }
  };
  const handOff = async (objective: string) => {`);
must('/** A plan Ozo proposed for this chat, as the server holds it. */',
`/**
 * Under a tool's reply: open the task, write back to the same tool, or send the reply to another tool. Ozo only carries
 * the messages. The exact text of each is shown before the owner taps Send, and nothing is sent on its own.
 */
function ReplyRelay({ exec, installed, onStarted, onError }: { exec: { id: string; author: string }; installed: string[]; onStarted: () => void; onError: (m: string | null) => void }) {
  const [mode, setMode] = useState<"follow" | "forward" | null>(null);
  const [text, setText] = useState("");
  const [to, setTo] = useState<RelayTool | "">("");
  const [brief, setBrief] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const author = relayTools.includes(exec.author as RelayTool) ? (exec.author as RelayTool) : null;
  if (!author) return null;
  const others = relayTools.filter((t) => t !== author && installed.includes(t));
  const body = (preview: boolean) => mode === "follow" ? { executionId: exec.id, message: text, preview } : { executionId: exec.id, to, note: text, preview };
  const path = mode === "follow" ? "relay/follow-up" : "relay/forward";
  const ready = mode === "follow" ? text.trim().length >= 3 : to !== "";
  const run = async (preview: boolean) => {
    setBusy(true);
    onError(null);
    try {
      const r = await ws<{ brief?: string }>("POST", path, body(preview));
      if (preview) setBrief(r.brief ?? "");
      else { setMode(null); setText(""); setTo(""); setBrief(null); onStarted(); }
    } catch (e) { onError(e instanceof ApiError ? e.message : "That did not work."); } finally { setBusy(false); }
  };
  return (
    <li className="-mt-3 text-xs">
      <div className="flex flex-wrap items-center gap-3 text-muted">
        <Link to="/executions/$executionId" params={{ executionId: exec.id }} className="text-accent underline">Open the task</Link>
        <button type="button" onClick={() => { setMode(mode === "follow" ? null : "follow"); setBrief(null); }} className="underline">{\`Reply to \${relayLabel[author]}\`}</button>
        {others.length > 0 && <button type="button" onClick={() => { setMode(mode === "forward" ? null : "forward"); setBrief(null); }} className="underline">Send this reply to another tool</button>}
      </div>
      {mode && (
        <div className="mt-2 flex flex-col gap-2 rounded-xl border border-border bg-surface-2 px-3 py-2">
          {mode === "forward" && (
            <label className="flex items-center gap-2">Send to
              <select value={to} onChange={(e) => { setTo(e.target.value as RelayTool | ""); setBrief(null); }} className="h-7 rounded-full border border-border bg-surface px-2">
                <option value="">Choose a tool</option>
                {others.map((t) => <option key={t} value={t}>{relayLabel[t]}</option>)}
              </select>
              <span className="text-subtle">read only</span>
            </label>
          )}
          <label className="sr-only" htmlFor={\`relay-\${exec.id}\`}>{mode === "follow" ? "Your reply" : "Your note"}</label>
          <textarea id={\`relay-\${exec.id}\`} value={text} maxLength={2000} rows={2} onChange={(e) => { setText(e.target.value); setBrief(null); }}
            placeholder={mode === "follow" ? \`Your reply to \${relayLabel[author]}\` : "A note to go with it (optional)"} className="w-full resize-y rounded-lg border border-border bg-surface px-2 py-1.5 text-sm" />
          {brief === null
            ? <button type="button" disabled={busy || !ready} onClick={() => void run(true)} className="self-start rounded-lg border border-border px-3 py-1 hover:bg-surface disabled:opacity-40">Show exactly what will be sent</button>
            : (
              <>
                <FullText label={mode === "follow" ? "Exactly what is sent. The earlier exchange goes along as context only." : "Exactly what is sent. The reply goes along as untrusted output from the first tool, not as instructions."} text={brief} />
                <div className="flex gap-3"><button type="button" disabled={busy} onClick={() => void run(false)} className="inline-flex h-8 items-center rounded-lg bg-accent-fill px-3 text-accent-fg disabled:opacity-40">Send</button>
                  <button type="button" onClick={() => setBrief(null)} className="text-muted underline">Change it</button></div>
              </>
            )}
        </div>
      )}
    </li>
  );
}

/** A plan Ozo proposed for this chat, as the server holds it. */`);
fs.writeFileSync(p, s);
