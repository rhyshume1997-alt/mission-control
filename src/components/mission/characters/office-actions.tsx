import { VoiceControls } from "../characters/voice-controls";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { CharacterId, CharacterManifest } from "@/lib/mission/characters/manifest";
import type { CharacterStatus } from "@/lib/mission/characters/office-state";
import { ApiError, refreshChats, ws, type Chat } from "@/lib/mission/workspace/client";
import type { DelegateTargets } from "@/components/mission/workspace/chat-view";

/**
 * What the owner can do from a character's profile: ask it something, open the conversation its current work came from,
 * and stop that work. Everything goes through the same workspace APIs as the chat page, so the same gates, budgets,
 * reviewers and global stop apply; nothing here gives a character more access.
 */

/** The desktop tool behind each character that can take delegated work. */
const toolOf: Partial<Record<CharacterId, { id: string; label: string }>> = {
  claude: { id: "claude_code", label: "Claude Code" }, chatgpt: { id: "codex", label: "Codex" }, gemini: { id: "gemini", label: "Gemini (Antigravity)" },
  grok: { id: "grok", label: "Grok Build" }, qwen: { id: "opencode", label: "OpenCode (local Qwen)" },
};
const reviewerOrder = ["codex", "claude_code", "gemini", "grok", "opencode"];
/** API errors in plain words; the same wording the chat page uses for a switched-off assistant. */
function explain(e: unknown, fallback: string): string {
  if (!(e instanceof ApiError)) return fallback;
  if (e.code === "not_found") return "The assistant module is switched off. Turn it on in Settings.";
  return e.message && e.message !== e.code ? e.message : fallback;
}
type ExecutionSummary = { id: string; chatId: string; rootTaskId: string; state: string; steps?: { taskId: string }[] };

export function CharacterActions({ manifest, status }: { manifest: CharacterManifest; status: CharacterStatus }) {
  const name = manifest.characters[status.id]!.name;
  const navigate = useNavigate();
  const tool = toolOf[status.id];
  const [data, setData] = useState<{ executions: ExecutionSummary[]; targets: DelegateTargets } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [profile, setProfile] = useState<"research" | "read_only">("research");
  const [repo, setRepo] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    let live = true;
    ws<{ executions: ExecutionSummary[]; targets: DelegateTargets }>("GET", "executions")
      .then((r) => { if (live) setData(r); })
      .catch((e: unknown) => { if (live) setLoadError(explain(e, "Delegated work is not available on this host.")); });
    return () => { live = false; };
  }, [status.taskId]);

  const execution = status.taskId ? data?.executions.find((e) => e.rootTaskId === status.taskId || (e.steps ?? []).some((s) => s.taskId === status.taskId)) : undefined;
  const installed = data?.targets.installed ?? [];
  const reviewer = tool ? reviewerOrder.find((r) => r !== tool.id && installed.includes(r)) : undefined;
  const ready = !!tool && !!data?.targets.agentId && installed.includes(tool.id) && !!reviewer;
  const why = !tool ? null
    : loadError ? loadError
    : !data ? "Checking what the desktop worker offers…"
    : !data.targets.agentId ? "Delegated work is not set up on this host (no agent is approved for it)."
    : !installed.includes(tool.id) ? `${tool.label} has not reported in from the desktop worker.`
    : !reviewer ? "No second tool is available to review the work, and work is never accepted unreviewed."
    : null;

  const send = async () => {
    const objective = text.trim();
    if (objective.length < 10) { setError("Write a little more: at least 10 characters."); return; }
    setBusy(true);
    setError(null);
    try {
      const { chat } = await ws<{ chat: Chat }>("POST", "chats", {});
      if (tool) await ws("POST", "executions", { chatId: chat.id, objective, repo: repo || null, profile: repo ? "read_only" : profile, author: tool.id, reviewer });
      else if (status.id === "meta") await ws("POST", "handoffs", { chatId: chat.id, provider: "muse", objective });
      else await ws("POST", `chats/${chat.id}/messages`, { content: objective });
      void refreshChats();
      await navigate({ to: "/c/$chatId", params: { chatId: chat.id } });
    } catch (e) {
      setError(explain(e, `${name} did not receive it.`));
      setBusy(false);
    }
  };

  const stop = async () => {
    if (!execution) return;
    setBusy(true);
    setError(null);
    try {
      await ws("POST", `executions/${execution.id}/cancel`, {});
      setStopped(true);
    } catch (e) {
      setError(explain(e, "The stop was not confirmed. Use the global stop if this is urgent."));
    } finally {
      setBusy(false);
      setConfirmStop(false);
    }
  };

  const canAsk = !loadError && (status.id === "ozo" || status.id === "meta" || ready);
  const hint = status.id === "ozo" ? "Opens a new conversation with Ozo, who answers from local models and can only summarise and recommend."
    : status.id === "meta" ? "Muse has no official way to take work, so this writes a brief for you to paste into Muse yourself."
    : tool && reviewer ? `${tool.label} does the work and ${reviewer === "claude_code" ? "Claude Code" : reviewer === "opencode" ? "OpenCode" : reviewer[0]!.toUpperCase() + reviewer.slice(1)} reviews it, in a new conversation. Research can search the web; nothing is edited.`
    : null;

  return (
    <section className="mt-4 space-y-3" aria-label={`Work with ${name}`}>
      {execution && execution.state === "running" && (
        <div className="rounded-lg border border-border bg-surface-2 p-3 text-sm">
          <p className="font-medium">Current work</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Link to="/c/$chatId" params={{ chatId: execution.chatId }} className="inline-flex h-8 items-center rounded-md border border-border px-3 hover:bg-surface">Open the conversation</Link>
            <Link to="/executions/$executionId" params={{ executionId: execution.id }} className="inline-flex h-8 items-center rounded-md border border-border px-3 hover:bg-surface">Watch the session</Link>
            {stopped ? <span className="self-center text-ok">Stopped.</span>
              : confirmStop ? (
                <>
                  <Button type="button" variant="danger" size="sm" onClick={() => void stop()} disabled={busy}>Confirm stop</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmStop(false)}>Keep going</Button>
                </>
              ) : <Button type="button" variant="secondary" size="sm" onClick={() => setConfirmStop(true)}>Stop this work</Button>}
          </div>
          {confirmStop && <p className="mt-2 text-xs text-muted">Stopping ends {name}'s run and every later step of this piece of work. Finished output is kept.</p>}
        </div>
      )}

      <VoiceControls key={status.id} setText={tool || status.id === "ozo" || status.id === "meta" ? setText : undefined} disabled={!canAsk || busy} />
      {(tool || status.id === "ozo" || status.id === "meta") && (
        <div>
          <label htmlFor={`ask-${status.id}`} className="text-sm font-medium">Ask {name}</label>
          <textarea
            id={`ask-${status.id}`}
            className="mt-1 block min-h-20 w-full rounded-md border border-border bg-bg px-3 py-2 text-sm"
            value={text}
            maxLength={8000}
            onChange={(e) => setText(e.target.value)}
            placeholder={canAsk ? `What should ${name} do?` : ""}
            disabled={!canAsk || busy}
            data-testid="character-prompt"
          />
          {tool && ready && (
            <div className="mt-2 flex flex-wrap gap-2 text-sm">
              <select aria-label="Access" className="rounded-md border border-border bg-bg px-2 py-1" value={repo ? "read_only" : profile} onChange={(e) => setProfile(e.target.value as "research" | "read_only")} disabled={!!repo}>
                <option value="research">Research (web, no repository)</option>
                <option value="read_only">Read only</option>
              </select>
              {(data?.targets.repos.length ?? 0) > 0 && (
                <select aria-label="Repository" className="rounded-md border border-border bg-bg px-2 py-1" value={repo} onChange={(e) => setRepo(e.target.value)}>
                  <option value="">No repository</option>
                  {data!.targets.repos.map((r) => <option key={r.id} value={r.id}>{r.id} (read only)</option>)}
                </select>
              )}
            </div>
          )}
          {why && <p className="mt-1 text-xs text-warn">{why}</p>}
          {hint && canAsk && <p className="mt-1 text-xs text-muted">{hint}</p>}
          {error && <p role="alert" className="mt-1 text-xs text-bad">{error}</p>}
          <Button type="button" className="mt-2" onClick={() => void send()} disabled={!canAsk || busy || text.trim().length === 0}>{status.id === "meta" ? "Write the brief" : `Send to ${name}`}</Button>
        </div>
      )}
      {!tool && status.id !== "ozo" && status.id !== "meta" && <p className="text-sm text-muted">{name} has no authorised way to take work yet.</p>}
    </section>
  );
}
