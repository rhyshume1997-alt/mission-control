import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { navEntries } from "@/components/mission/nav";
import { UniversePage } from "@/components/mission/universe/universe-page";
import { moduleVisible, usePlatformSession } from "@/lib/mission/platform/client";
import { useMission } from "@/lib/mission/store";
import { behindMode, DOCK_KEY, DOCKS, isDock, pageForNode, TABLET_TABS, type Dock } from "@/lib/mission/universe/home";

const DOCK_LABEL: Record<Dock, string> = { left: "Dock left", right: "Dock right", full: "Full" };
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName));

/**
 * Universe home (experimental, off by default): the realistic Universe fills the screen and the existing dashboard pages float over it
 * in a glass "virtual tablet". The tablet shows the real pages (the same routes, in a frame, marked ?embed=1), so no data logic is copied
 * and the session, roles and module rules are exactly the ones those pages already apply. Clicking the scene only opens a page to read.
 */
export function UniverseHome({ fixture }: { fixture: boolean }) {
  const [open, setOpen] = useState(false);
  const [dock, setDock] = useState<Dock>("right");
  const [path, setPath] = useState("/");
  const dataMode = useMission((s) => s.dataMode);
  const session = usePlatformSession();
  const panelRef = useRef<HTMLDivElement | null>(null);
  // Keyboard users: focus moves into the tablet when it opens and returns to the Dashboard button when it closes.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) { wasOpen.current = true; queueMicrotask(() => panelRef.current?.querySelector<HTMLElement>('[data-testid="tablet-close"]')?.focus()); }
    else if (wasOpen.current) { wasOpen.current = false; queueMicrotask(() => document.querySelector<HTMLElement>('[data-testid="home-open-tablet"]')?.focus()); }
  }, [open]);
  useEffect(() => { try { const d = window.localStorage.getItem(DOCK_KEY); if (isDock(d)) setDock(d); } catch { /* storage may be blocked */ } }, []);
  const chooseDock = (d: Dock) => { setDock(d); try { window.localStorage.setItem(DOCK_KEY, d); } catch { /* not saved */ } };
  const openPage = useCallback((to: string) => { setPath(to); setOpen(true); }, []);
  const tabs = useMemo(() => navEntries
    .filter((e) => TABLET_TABS.includes(e.to))
    .filter((e) => !e.module || moduleVisible(e.module, session.modules))
    .filter((e) => !e.operatorOnly || session.role === "operator")
    .sort((a, b) => TABLET_TABS.indexOf(a.to) - TABLET_TABS.indexOf(b.to)), [session.modules, session.role]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && open) { setOpen(false); return; }
      if ((e.key === "t" || e.key === "T") && !e.ctrlKey && !e.metaKey && (e.altKey || !typing(e.target))) { e.preventDefault(); setOpen((o) => !o); }
    };
    const msg = (e: MessageEvent) => { if (e.origin !== window.location.origin) return; const d = e.data as { mcTablet?: string } | null; if (d?.mcTablet === "close") setOpen(false); else if (d?.mcTablet === "toggle") setOpen((o) => !o); };
    window.addEventListener("keydown", key); window.addEventListener("message", msg);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("message", msg); };
  }, [open]);
  const place = dock === "full" ? "inset-x-3 bottom-3 top-14 sm:inset-x-5 sm:bottom-5 sm:top-14" : dock === "left" ? "bottom-3 left-3 top-3 w-[min(46rem,calc(100vw-1.5rem))] sm:bottom-5 sm:left-5 sm:top-5" : "bottom-3 right-3 top-3 w-[min(46rem,calc(100vw-1.5rem))] sm:bottom-5 sm:right-5 sm:top-5";
  return (
    <div className="fixed inset-0 overflow-hidden bg-black text-white" data-testid="universe-home">
      <UniversePage immersive fixture={fixture} initialRenderer="real" behind={behindMode(open, dock)} onOpenPage={(id) => openPage(pageForNode(id))} />
      <div className="pointer-events-none absolute right-3 top-3 z-30 flex flex-wrap items-center justify-end gap-2 text-xs sm:right-5 sm:top-4">
        <span data-testid="home-datamode" className={`rounded-full border px-3 py-1 font-semibold ${dataMode === "demo" ? "border-warn bg-black/80 text-warn" : "border-white/25 bg-black/70 text-white"}`}>{dataMode === "demo" ? "Demo mode" : "Actual data"}</span>
        {!open && <button type="button" data-testid="home-open-tablet" onClick={() => openPage("/")} className="pointer-events-auto h-10 rounded-full border border-cyan-200/35 bg-[rgba(6,12,26,0.8)] px-4 text-sm font-medium text-white backdrop-blur-md hover:bg-[rgba(14,28,52,0.9)]">Dashboard <kbd className="ml-1 text-[10px] text-white/70">T</kbd></button>}
        <Link to="/" search={{ home: "classic" }} data-testid="home-classic" className="pointer-events-auto grid h-10 place-items-center rounded-full border border-white/25 bg-[rgba(6,12,26,0.8)] px-4 text-sm text-white backdrop-blur-md hover:bg-[rgba(14,28,52,0.9)]">Classic layout</Link>
      </div>
      {open && (
        <div ref={panelRef} role="dialog" aria-modal="false" aria-label="Dashboard tablet" data-testid="home-tablet" data-dock={dock}
          className={`absolute z-40 flex flex-col overflow-hidden rounded-3xl border border-cyan-200/30 bg-[rgba(5,10,22,0.88)] text-white shadow-[0_24px_90px_rgba(0,0,0,0.65),0_0_0_1px_rgba(120,200,255,0.1),inset_0_0_60px_rgba(80,160,255,0.07)] backdrop-blur-xl ${place}`}>
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 rounded-3xl opacity-[0.045] [background:repeating-linear-gradient(0deg,#fff_0_1px,transparent_1px_3px)]" />
          <div className="relative z-20 flex flex-wrap items-center gap-1 border-b border-cyan-200/20 bg-[rgba(8,16,34,0.7)] px-2 py-2">
            <nav aria-label="Tablet pages" className="flex min-w-0 flex-1 flex-wrap gap-1">
              {tabs.map((t) => (
                <button key={t.to} type="button" onClick={() => setPath(t.to)} aria-current={path === t.to ? "page" : undefined} title={t.hint}
                  className={`h-9 rounded-xl px-3 text-sm ${path === t.to ? "bg-cyan-300/20 font-medium text-white" : "text-white/80 hover:bg-white/10"}`}>{t.to === "/" ? "Home" : t.label === "Agents and tasks" ? "Agents" : t.label}</button>
              ))}
            </nav>
            <span data-testid="tablet-datamode" className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${dataMode === "demo" ? "border-warn text-warn" : "border-white/30 text-white"}`}>{dataMode === "demo" ? "Demo mode" : "Actual data"}</span>
            {fixture && <span className="rounded-full border border-warn px-2.5 py-0.5 text-[11px] font-semibold text-warn" data-testid="tablet-fixture">FIXTURE DATA</span>}
            <div role="group" aria-label="Dock the tablet" className="flex rounded-xl border border-white/20 p-0.5">
              {DOCKS.map((d) => <button key={d} type="button" aria-pressed={dock === d} onClick={() => chooseDock(d)} className={`h-8 rounded-lg px-2 text-xs ${dock === d ? "bg-white/20 font-medium" : "text-white/80 hover:bg-white/10"}`}>{DOCK_LABEL[d]}</button>)}
            </div>
            <Link to="/" search={{ home: "classic" }} data-testid="tablet-classic" className="grid h-9 place-items-center rounded-xl border border-white/25 px-3 text-sm hover:bg-white/10">Classic</Link>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close the tablet (Escape)" data-testid="tablet-close" className="h-9 rounded-xl border border-white/25 px-3 text-sm hover:bg-white/10">Close</button>
          </div>
          <iframe key={path} title="Mission Control page" src={`${path}${path.includes("?") ? "&" : "?"}embed=1${fixture ? "&fixture=1" : ""}`} data-testid="tablet-frame" className="relative z-0 min-h-0 w-full flex-1 border-0 bg-transparent" />
        </div>
      )}
    </div>
  );
}
