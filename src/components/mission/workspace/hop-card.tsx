import { relayLabel, relayTools, type RelayTool } from "@/lib/mission/workspace/relay";

export type HopView = { id: string; to: RelayTool; toLabel: string; brief: string; digest: string; hopNo: number; limit: number; sourceExecution: string };

/**
 * Ozo's proposal to pass the latest reply to another tool. The brief is shown in full, as text: Ozo's fixed framing and
 * the reply, marked untrusted. Nothing is sent until the owner approves this proposal (the button, or a plain yes).
 * The chat shows it only for the latest tool reply in the thread (`visibleHop` in `workspace/chat-gates.ts`).
 */
export function HopCard({ hop, installed, onDecide }: { hop: HopView; installed: string[]; onDecide: (action: "approve" | "decline" | "change", to?: string) => void }) {
  const others = relayTools.filter((t) => installed.includes(t) && t !== hop.to);
  return (
    <section aria-label="Ozo's suggestion" className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
      <h3 className="font-medium">Ozo suggests passing the latest reply to {hop.toLabel}</h3>
      <p className="mt-0.5 text-xs text-muted">Step {hop.hopNo} of at most {hop.limit} after your message. Read-only access, no repository. Nothing is sent until you approve.</p>
      <p className="mt-2 text-[11px] text-subtle">Exactly what {hop.toLabel} would receive. The reply goes along as untrusted output, not as instructions.</p>
      <pre className="mt-0.5 max-h-64 overflow-y-auto rounded-lg border border-border bg-surface px-2 py-1.5 font-sans text-xs whitespace-pre-wrap">{hop.brief}</pre>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
        <button type="button" onClick={() => onDecide("approve")} className="inline-flex h-8 items-center rounded-lg bg-accent-fill px-3 text-accent-fg">Approve and send to {hop.toLabel}</button>
        {others.length > 0 && (
          <label className="flex items-center gap-1.5 text-muted">Or use
            <select value="" onChange={(e) => e.target.value && onDecide("change", e.target.value)} className="h-7 rounded-full border border-border bg-surface px-2">
              <option value="">another tool</option>
              {others.map((t) => <option key={t} value={t}>{relayLabel[t]}</option>)}
            </select>
          </label>
        )}
        <button type="button" onClick={() => onDecide("decline")} className="text-muted underline">Not now</button>
      </div>
      <p className="mt-2 text-[11px] text-subtle">You can also type yes to approve exactly this suggestion.</p>
    </section>
  );
}
