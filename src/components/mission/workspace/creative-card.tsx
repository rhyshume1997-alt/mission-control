export type CreativeView = {
  id: string; chatId: string; request: string; brief: string; digest: string; state: "proposed" | "queued" | "started" | "declined" | "superseded" | "failed";
  executionId: string | null; note: string; renderNote: string; renderSeen: string | null; reviewer: string;
};

/**
 * Ozo's proposal to hand work to Claude Code in the owner's video project. The exact brief is shown, with Ozo's fixed rules
 * first. Nothing starts until the owner taps approve here: typing yes does nothing, and naming the tool does not skip this.
 */
export function CreativeCard({ item, onDecide }: { item: CreativeView; onDecide: (action: "approve" | "approve-renders" | "decline") => void }) {
  const queued = item.state === "queued";
  return (
    <section aria-label="Creative hand-off" className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
      <h3 className="font-medium">{queued ? "Approved, waiting for a render to finish" : "Claude Code would work in your video project"}</h3>
      <p className="mt-0.5 text-xs text-muted">
        It works in RDH Video Studio on copies, in a new dated subfolder. It can write files there and use your Resolve and Remotion tools, so it needs your tap each time.
        {" "}{item.reviewer !== "none" ? `A second tool (${item.reviewer}) checks the reply; it does not touch your files.` : ""}
      </p>
      <p className="mt-2 text-[11px] text-subtle">Exactly what Claude Code receives. The rules at the top are fixed; your words follow them.</p>
      <pre className="mt-0.5 max-h-64 overflow-y-auto rounded-lg border border-border bg-surface px-2 py-1.5 font-sans text-xs whitespace-pre-wrap">{item.brief}</pre>
      <p className="mt-2 text-[11px] text-subtle">{item.renderNote}{item.renderSeen ? ` Right now: ${item.renderSeen} is running.` : ""}</p>
      {item.note && <p role="status" className="mt-1 text-xs text-muted">{item.note}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
        {!queued && <button type="button" onClick={() => onDecide("approve")} className="inline-flex h-8 items-center rounded-lg bg-accent-fill px-3 text-accent-fg">Approve (no renders)</button>}
        {!queued && <button type="button" onClick={() => onDecide("approve-renders")} className="inline-flex h-8 items-center rounded-lg border border-border bg-surface px-3">Approve and let it start a render</button>}
        <button type="button" onClick={() => onDecide("decline")} className="text-muted underline">{queued ? "Cancel" : "Not now"}</button>
      </div>
      <p className="mt-2 text-[11px] text-subtle">Typing yes does not approve this. While it runs, the local model stays off.</p>
    </section>
  );
}
