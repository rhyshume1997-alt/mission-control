import { useState } from "react";
import { ws } from "@/lib/mission/workspace/client";

export type HandoffView = { executionId: string; tool: string; kind: string; context: string; contextNote: string; sessionNote: string; createdAt: number };

/**
 * Under a tool's reply: exactly what project context went with the hand-off, what was said about the session, and the
 * tool's full original reply on request. All plain text, collapsed until asked for.
 */
export function HandoffInfo({ handoff, executionId, label }: { handoff: HandoffView | undefined; executionId: string; label: string }) {
  const [original, setOriginal] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const loadOriginal = (open: boolean) => {
    if (!open || original !== null) return;
    ws<{ reply: string }>("GET", `relay/original?executionId=${encodeURIComponent(executionId)}`).then((r) => setOriginal(r.reply)).catch(() => setFailed(true));
  };
  return (
    <li className="-mt-3 flex flex-col gap-1 text-xs text-muted">
      <details onToggle={(e) => loadOriginal((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="cursor-pointer">Full original reply from {label}</summary>
        {failed ? <p className="mt-1">The original could not be loaded.</p> : original === null ? <p className="mt-1">Loading…</p> : <pre className="mt-1 max-h-96 overflow-y-auto rounded-lg border border-border bg-surface px-2 py-1.5 font-sans whitespace-pre-wrap">{original}</pre>}
      </details>
      {handoff && (
        <details>
          <summary className="cursor-pointer">What went with this hand-off</summary>
          <p className="mt-1">{handoff.contextNote}</p>
          {handoff.context ? <pre className="mt-1 max-h-64 overflow-y-auto rounded-lg border border-border bg-surface px-2 py-1.5 font-sans whitespace-pre-wrap">{handoff.context}</pre> : <p className="mt-1 text-subtle">No project context was added.</p>}
          <p className="mt-1">{handoff.sessionNote}</p>
        </details>
      )}
    </li>
  );
}
