import { useEffect, useRef } from "react";
import { Link } from "@tanstack/react-router";
import { AskAnswer, AskForm, type AskState } from "@/components/mission/ozo-ask";
import { ChatBox, useChat } from "@/components/mission/ozo-chat";
import type { AskTraffic } from "@/lib/mission/universe/ask";
import type { TalkTarget } from "@/lib/mission/universe/talk";

/**
 * The chat that opens when a character or its world is tapped: a sheet along the bottom on a phone or tablet, a panel in
 * the corner on a wide screen. One AI on its own, Ozo's "ask everyone" box, or a plain line saying there is no one to talk
 * to. Escape or Close shuts it and puts focus back where it was.
 */
export function TalkSheet({ target, ask, traffic, onClose }: { target: TalkTarget; ask: AskState; traffic: readonly AskTraffic[]; onClose: () => void }) {
  const chat = useChat(target.kind === "ai" ? target.tool : null);
  const box = useRef<HTMLElement | null>(null);
  const back = useRef<Element | null>(null);
  useEffect(() => {
    back.current = document.activeElement;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", key, true);
    if (target.kind === "none") box.current?.querySelector<HTMLButtonElement>("[data-close]")?.focus();
    return () => { window.removeEventListener("keydown", key, true); (back.current as HTMLElement | null)?.focus?.(); };
  }, [target.world, target.kind, onClose]);
  const latest = ask.asks[0];
  const title = target.kind === "ai" ? `Chat with ${target.name}` : target.kind === "ozo" ? "Ask everyone, through Ozo" : target.name;
  return (
    <section ref={box} role="dialog" aria-modal="false" aria-label={title} data-testid="talk-sheet" data-target={target.kind === "ai" ? target.tool : target.kind}
      className="fixed inset-x-0 bottom-0 z-40 grid max-h-[82dvh] gap-3 overflow-y-auto rounded-t-3xl border border-border bg-surface-2 p-4 shadow-card md:inset-x-auto md:bottom-4 md:right-4 md:w-[440px] md:rounded-3xl">
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        <button type="button" data-close data-testid="talk-close" className="h-11 rounded-xl border border-border px-3 text-sm hover:bg-surface" onClick={onClose}>Close</button>
      </header>
      {target.kind === "none" && <p data-testid="talk-none" className="text-sm">{target.why}</p>}
      {target.kind === "ai" && <ChatBox chat={chat} name={target.name} />}
      {target.kind === "ozo" && (
        <div className="grid gap-3" data-testid="talk-ask">
          <p className="text-xs text-muted">Ozo passes your message to every AI at once, with no tools, and brings back one combined answer.</p>
          <AskForm ask={ask} compact />
          {traffic.length > 0 && <ul aria-label="Who is answering" className="grid gap-0.5 text-xs" data-testid="ask-traffic">{traffic.map((t) => <li key={t.world} data-status={t.status}>{t.why}</li>)}</ul>}
          {latest && <AskAnswer a={latest} onStop={ask.stop} />}
          <Link to="/assistant" className="text-xs underline underline-offset-2">Open on the Ozo page</Link>
        </div>
      )}
    </section>
  );
}
