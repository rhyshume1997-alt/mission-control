import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  BookMarked,
  BookOpen,
  Cable,
  FileText,
  ChevronDown,
  Bell,
  Bot,
  Briefcase,
  Building2,
  ChevronsLeft,
  ChevronsRight,
  ClipboardCheck,
  Compass,
  Cpu,
  FlaskConical,
  Gauge,
  HardDrive,
  Home,
  ListTree,
  Menu,
  MessageSquarePlus,
  Moon,
  MonitorSmartphone,
  Network,
  Plug,
  Search,
  Rocket,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  TerminalSquare,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Dialog } from "@/components/ui/dialog";
import { useMission } from "@/lib/mission/store";
import { getSync, startSync, subscribeSync } from "@/lib/mission/sync-client";
import { OzoMark } from "@/components/mission/ozo";
import { moduleLabel } from "@/lib/mission/platform/modules";
import { currentEntry, foldedGroups, navEntries, navGroups, phoneBar, type NavEntry, type NavIcon } from "@/components/mission/nav";
import { ChatList, SearchDialog } from "@/components/mission/workspace/chat-list";

import { canUseChat } from "@/lib/mission/workspace/chat-gates";
import { moduleVisible, usePlatformSession } from "@/lib/mission/platform/client";
import { cn } from "@/lib/utils";

const icons: Record<NavIcon, LucideIcon | typeof OzoMark> = {
  home: Home, chat: MessageSquarePlus, missions: Rocket, execution: TerminalSquare, artefacts: FileText, memory: BookMarked, connections: Cable, office: Building2, approvals: ClipboardCheck, activity: ListTree, notifications: Bell, ozo: OzoMark, agents: Bot,
  projects: Briefcase, automations: Workflow, "local-ai": Cpu, systems: Gauge, security: ShieldCheck, fleet: Server, network: Network, backups: HardDrive,
  settings: Settings, integrations: Plug, tablet: MonitorSmartphone, lab: FlaskConical, docs: BookOpen, setup: Compass,
};
const SIDEBAR_KEY = "mc-sidebar-collapsed";
const FOLD_KEY = "mc-sidebar-more-open";

function NavLink({ item, active, collapsed, onClick }: { item: NavEntry; active: boolean; collapsed: boolean; onClick?: () => void }) {
  const Icon = icons[item.icon];
  return (
    <Link
      to={item.to}
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      aria-label={collapsed ? item.label : undefined}
      title={collapsed ? `${item.label}: ${item.hint}` : item.hint}
      className={cn(
        "flex h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors duration-150",
        active ? "bg-nav-active font-medium text-fg" : "text-muted hover:bg-nav-active/60 hover:text-fg",
        collapsed && "justify-center px-0",
      )}
    >
      <Icon className="size-[18px] shrink-0" />
      {!collapsed && <span className="truncate">{item.label}</span>}
    </Link>
  );
}

export function Shell({ children, bare = false, pageMode }: { children: ReactNode; bare?: boolean; pageMode?: { mode: "actual" | "demo"; change: (mode: "actual" | "demo") => void } }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname.replace(/\/+$/, "") || "/" });
  const theme = useMission((state) => state.theme);
  const setTheme = useMission((state) => state.setTheme);
  const savedMode = useMission((state) => state.dataMode);
  const setSavedMode = useMission((state) => state.setDataMode);
  const dataMode = pageMode?.mode ?? savedMode;
  const setDataMode = pageMode?.change ?? setSavedMode;
  const chrome = useMission((state) => state.chrome);
  const setChrome = useMission((state) => state.setChrome);
  const onboarded = useMission((state) => state.onboarded);
  const [ready, setReady] = useState(false);
  const [more, setMore] = useState(false);
  const [clock, setClock] = useState("");
  const [syncDetail, setSyncDetail] = useState("Checking the server");
  const [collapsed, setCollapsed] = useState(false);
  // Until the stored choice is read, the boot script in __root.tsx sizes the sidebar from the same rule (styles.css),
  // so a touch tablet does not render wide and then jump narrow.
  const [sidebarReady, setSidebarReady] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    // A touch tablet in portrait (under 1024 px) starts with the narrow sidebar so pages, and the office, get the
    // width. A narrow desktop window keeps the full sidebar. Once the sidebar is opened or closed on a device, that
    // choice wins. The boot script in __root.tsx applies the same rule before paint; keep the two in step.
    let narrow = window.matchMedia("(max-width: 1023.98px) and (pointer: coarse)").matches;
    try {
      const stored = localStorage.getItem(SIDEBAR_KEY);
      if (stored === "1" || stored === "0") narrow = stored === "1";
      setMoreOpen(localStorage.getItem(FOLD_KEY) === "1");
    } catch { /* storage blocked: the default stands */ }
    setCollapsed(narrow);
    setSidebarReady(true);
  }, []);
  const toggleMore = () => setMoreOpen((was) => {
    try { localStorage.setItem(FOLD_KEY, was ? "0" : "1"); } catch { /* not saved */ }
    return !was;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearching(true); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // The old "Compact" switch hid the sidebar entirely. It is now the collapsed sidebar, which can always be reopened.
  useEffect(() => {
    if (ready && chrome === "compact") { setChrome("standard"); setCollapsed(true); }
  }, [ready, chrome, setChrome]);
  const toggleSidebar = () => setCollapsed((was) => {
    try { localStorage.setItem(SIDEBAR_KEY, was ? "0" : "1"); } catch { /* not saved */ }
    return !was;
  });

  useEffect(() => {
    let cancel = false;
    void Promise.resolve(useMission.persist.rehydrate()).then(() => {
      if (!cancel) setReady(true);
    });
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    startSync();
  }, [ready]);

  useEffect(() => subscribeSync(() => setSyncDetail(getSync().detail)), []);

  useEffect(() => {
    if (!ready) return;
    if (document.documentElement.dataset.embed === "1") return; // inside the Universe tablet the glass look is dark
    document.documentElement.dataset.theme = theme;
  }, [ready, theme]);

  useEffect(() => {
    const tick = () =>
      setClock(
        new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date()),
      );
    tick();
    const id = window.setInterval(tick, 15000);
    return () => window.clearInterval(id);
  }, []);

  const session = usePlatformSession();
  // The tablet login is refused everywhere but the tablet screens, so any other page goes to Glance.
  const navigate = useNavigate();
  const onTabletScreen = useRouterState({ select: (state) => state.location.pathname.startsWith("/kiosk") && Boolean((state.location.search as { mode?: string }).mode) });
  const leave = session.tablet === true && !onTabletScreen;
  useEffect(() => { if (leave) void navigate({ to: "/kiosk", search: { mode: "glance" }, replace: true }); }, [leave, navigate]);
  // Chats and chat search are the owner's only: a viewer, or a login not yet known, mounts neither and makes no workspace calls.
  // The chat list's cache is tied to the login that fetched it (see useChatList), so nothing more is needed here.
  const chats = canUseChat(session);
  const visibleNav = navEntries
    .filter((item) => !item.module || moduleVisible(item.module, session.modules))
    .filter((item) => !item.operatorOnly || session.role === "operator")
    .map((item) => item.to === "/assistant"
      ? { ...item, label: moduleLabel("assistant", session.modules?.find((entry) => entry.id === "assistant")?.configuration) }
      : item);
  const here = currentEntry(pathname);
  const visible = !here?.module || moduleVisible(here.module, session.modules);
  const visibleGroups = navGroups.filter((group) => visibleNav.some((item) => item.group === group));
  const isActive = (item: NavEntry) => here?.to === item.to;
  const unavailable = (
    <div>
      <h1 className="text-2xl font-medium tracking-tight">Unavailable</h1>
      <p role="status" className="mt-2 text-sm text-muted">This module is unavailable for this session.</p>
    </div>
  );

  if (leave) return <div className="min-h-dvh bg-bg text-fg" />;
  if (bare) return <div className="min-h-dvh bg-bg text-fg">{visible ? children : unavailable}</div>;

  return (
    <div className="min-h-dvh bg-bg text-fg">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2">Skip to content</a>
      <header className="sticky top-0 z-30 border-b border-border bg-bg/95 backdrop-blur-sm">
        <div className="flex h-14 items-center gap-3 px-3 md:px-5">
          <Link to="/" className="flex min-w-11 items-center justify-center gap-2 sm:justify-start" aria-label="Mission Control home">
            <span className="grid size-8 place-items-center rounded-lg bg-forest text-[11px] font-semibold tracking-wide text-[var(--mc-ivory)]">MC</span>
            <span className="hidden text-sm font-semibold tracking-tight sm:inline">Mission Control</span>
          </Link>
          {here && (
            <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-2 text-sm text-muted md:flex">
              <span aria-hidden="true">/</span>
              <span className="truncate text-fg" aria-current="page">{here.label}</span>
            </nav>
          )}
          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            <span className="hidden max-w-48 truncate text-xs text-subtle lg:inline" title={syncDetail}>{syncDetail}</span>
            <span className="hidden text-xs text-subtle tabular-nums sm:inline">{clock}</span>
            <div className="flex rounded-lg border border-border bg-surface p-0.5" role="group" aria-label="Data mode">
              {(["actual", "demo"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  disabled={!ready}
                  aria-pressed={dataMode === mode}
                  className={cn("h-9 rounded-md px-2.5 text-xs disabled:opacity-60 sm:px-3", dataMode === mode ? "bg-nav-active font-medium text-fg" : "text-muted hover:text-fg")}
                  onClick={() => setDataMode(mode)}
                >
                  {mode === "demo" ? "Demo" : "Actual"}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={!ready}
              aria-label={theme === "dark" ? "Use the light theme" : "Use the dark theme"}
              title={theme === "dark" ? "Light theme" : "Dark theme"}
              className="inline-flex size-9 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-60"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            >
              {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </button>
          </div>
        </div>
      </header>
      <div className="flex">
        {(
          <aside
            aria-label="Main navigation"
            data-mc-sidebar=""
            data-ready={sidebarReady ? "" : undefined}
            className={cn(
              "sticky top-14 hidden h-[calc(100dvh-3.5rem)] shrink-0 flex-col border-r border-border bg-nav px-2 py-4 transition-[width] duration-200 md:flex",
              collapsed ? "w-16" : "w-60",
            )}
          >
            <div className="flex flex-col gap-0.5">
              <Link to="/" title="New chat" aria-label={collapsed ? "New chat" : undefined}
                className={cn("mb-1 flex h-10 items-center gap-3 rounded-lg border border-border bg-surface px-3 text-sm font-medium text-fg shadow-card hover:bg-surface-2", collapsed && "justify-center px-0")}>
                <MessageSquarePlus className="size-[18px] shrink-0" />{!collapsed && "New chat"}
              </Link>
              {chats && <button type="button" onClick={() => setSearching(true)} title="Search conversations (Ctrl+K)" aria-label={collapsed ? "Search conversations" : undefined}
                className={cn("flex h-10 items-center gap-3 rounded-lg px-3 text-sm text-muted hover:bg-nav-active/60 hover:text-fg", collapsed && "justify-center px-0")}>
                <Search className="size-[18px] shrink-0" />{!collapsed && <>Search<kbd className="ml-auto text-[10px] text-subtle">Ctrl K</kbd></>}
              </button>}
            </div>
            <div className="mt-3 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
              <div className="flex flex-col gap-0.5">
                {visibleNav.filter((item) => item.group === "Workspace" && item.to !== "/").map((item) => (
                  <NavLink key={item.to} item={item} active={isActive(item)} collapsed={collapsed} />
                ))}
              </div>
              {!collapsed && chats && <div><p className="px-3 pb-1 text-[11px] font-semibold tracking-[0.12em] text-subtle uppercase">Chats</p><ChatList /></div>}
              <div className="flex flex-col gap-0.5">
                <button type="button" onClick={toggleMore} aria-expanded={moreOpen} title="Every other page"
                  className={cn("flex h-9 items-center gap-2 rounded-lg px-3 text-[11px] font-semibold tracking-[0.12em] text-subtle uppercase hover:text-fg", collapsed && "justify-center px-0")}>
                  {collapsed ? <Menu className="size-4" /> : <>More pages<ChevronDown className={cn("ml-auto size-4 transition-transform", moreOpen && "rotate-180")} /></>}
                </button>
                {moreOpen && visibleGroups.filter((group) => foldedGroups.includes(group)).map((group) => (
                  <div key={group} className="flex flex-col gap-0.5">
                    {!collapsed && <p className="px-3 pt-2 pb-1 text-[10px] font-semibold tracking-[0.12em] text-subtle uppercase">{group}</p>}
                    {visibleNav.filter((item) => item.group === group).map((item) => (
                      <NavLink key={item.to} item={item} active={isActive(item)} collapsed={collapsed} />
                    ))}
                  </div>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label={collapsed ? "Expand the sidebar" : "Collapse the sidebar"}
              className={cn("mt-2 flex h-10 items-center gap-3 rounded-lg px-3 text-sm text-muted hover:bg-nav-active/60 hover:text-fg", collapsed && "justify-center px-0")}
            >
              {collapsed ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" /> Collapse</>}
            </button>
          </aside>
        )}
        <main id="main" className="min-w-0 flex-1 px-4 py-5 pb-28 md:px-8 md:py-7 md:pb-10"><div className="mx-auto w-full max-w-[90rem]">{visible ? children : unavailable}</div></main>
      </div>
      {(
        <nav aria-label="Quick navigation" className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-border bg-nav md:hidden">
          <div className="grid" style={{ gridTemplateColumns: `repeat(${visibleNav.filter((item) => phoneBar.includes(item.to)).length + 1}, minmax(0, 1fr))` }}>
            {visibleNav.filter((item) => phoneBar.includes(item.to)).map((item) => {
              const active = isActive(item);
              const Icon = icons[item.icon];
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={active ? "page" : undefined}
                  className={cn("flex h-14 flex-col items-center justify-center gap-1 text-[11px]", active ? "font-medium text-fg" : "text-muted")}
                >
                  <span className={cn("grid h-7 w-12 place-items-center rounded-full", active && "bg-nav-active")}><Icon className="size-[18px]" /></span>
                  {item.label === "Agents and tasks" ? "Agents" : item.label === "New chat" ? "Chat" : item.label}
                </Link>
              );
            })}
            <button type="button" className="flex h-14 flex-col items-center justify-center gap-1 text-[11px] text-muted" onClick={() => setMore(true)}>
              <span className="grid h-7 w-12 place-items-center rounded-full"><Menu className="size-[18px]" /></span>
              More
            </button>
          </div>
        </nav>
      )}
      {chats && <SearchDialog open={searching} onOpenChange={setSearching} />}
      <Dialog open={more} onOpenChange={setMore} title="Go to">
        <div className="flex flex-col gap-3">
          {chats && <button type="button" onClick={() => { setMore(false); setSearching(true); }} className="flex h-10 items-center gap-3 rounded-lg px-3 text-sm text-muted hover:bg-surface-2"><Search className="size-[18px]" />Search conversations</button>}
          {chats && <section aria-label="Chats"><p className="px-3 pb-1 text-[11px] font-semibold tracking-[0.12em] text-subtle uppercase">Chats</p><ChatList onNavigate={() => setMore(false)} /></section>}
          {visibleGroups.map((group) => (
            <section key={group} aria-label={group}>
              <p className="px-3 pb-1 text-[11px] font-semibold tracking-[0.12em] text-subtle uppercase">{group}</p>
              {visibleNav.filter((item) => item.group === group).map((item) => (
                <NavLink key={item.to} item={item} active={isActive(item)} collapsed={false} onClick={() => setMore(false)} />
              ))}
            </section>
          ))}
        </div>
      </Dialog>
      {!onboarded ? (
        <div className="pointer-events-none fixed right-3 bottom-20 z-20 md:bottom-4">
          <Link to="/onboarding" className="pointer-events-auto inline-flex h-10 items-center rounded-full border border-border bg-surface px-4 text-sm shadow-card">
            Finish setup
          </Link>
        </div>
      ) : null}
    </div>
  );
}
