import { Link, useRouterState } from "@tanstack/react-router";
import {
  BookOpen,
  Bot,
  Briefcase,
  Compass,
  Cpu,
  HardDrive,
  LayoutDashboard,
  ListTree,
  Menu,
  MonitorSmartphone,
  Network,
  Plug,
  Server,
  Settings,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Dialog } from "@/components/ui/dialog";
import { useMission } from "@/lib/mission/store";
import { getSync, startSync, subscribeSync } from "@/lib/mission/sync-client";
import { cn } from "@/lib/utils";

type NavItem = { to: string; label: string; icon: LucideIcon; group: string };

const nav: NavItem[] = [
  { to: "/", label: "Overview", icon: LayoutDashboard, group: "Observe" },
  { to: "/devices", label: "Fleet", icon: Server, group: "Observe" },
  { to: "/ai", label: "Local AI", icon: Cpu, group: "Observe" },
  { to: "/agents", label: "Agents", icon: Bot, group: "Observe" },
  { to: "/businesses", label: "Business", icon: Briefcase, group: "Operate" },
  { to: "/automations", label: "Automations", icon: Workflow, group: "Operate" },
  { to: "/network", label: "Network", icon: Network, group: "Operate" },
  { to: "/storage", label: "Storage", icon: HardDrive, group: "Operate" },
  { to: "/integrations", label: "Integrations", icon: Plug, group: "System" },
  { to: "/activity", label: "Activity", icon: ListTree, group: "System" },
  { to: "/tablet", label: "Tablet", icon: MonitorSmartphone, group: "System" },
  { to: "/docs", label: "Docs", icon: BookOpen, group: "System" },
  { to: "/onboarding", label: "Setup", icon: Compass, group: "System" },
  { to: "/settings", label: "Settings", icon: Settings, group: "System" },
];

const primary = ["/", "/devices", "/ai", "/businesses"];

function NavLink({
  item,
  pathname,
  labeled,
  onClick,
}: {
  item: NavItem;
  pathname: string;
  labeled: boolean;
  onClick?: () => void;
}) {
  const active = item.to === "/" ? pathname === "/" : pathname.startsWith(item.to);
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      aria-label={item.label}
      title={item.label}
      className={cn(
        "flex h-11 items-center gap-3 rounded-lg px-3 text-sm",
        active ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
      )}
    >
      <Icon className="size-4 shrink-0" />
      <span className={cn("truncate", labeled ? "inline" : "hidden xl:inline")}>{item.label}</span>
    </Link>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const theme = useMission((state) => state.theme);
  const setTheme = useMission((state) => state.setTheme);
  const dataMode = useMission((state) => state.dataMode);
  const setDataMode = useMission((state) => state.setDataMode);
  const chrome = useMission((state) => state.chrome);
  const setChrome = useMission((state) => state.setChrome);
  const onboarded = useMission((state) => state.onboarded);
  const [ready, setReady] = useState(false);
  const [more, setMore] = useState(false);
  const [clock, setClock] = useState("");
  const [syncDetail, setSyncDetail] = useState("Checking the server");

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

  const groups = ["Observe", "Operate", "System"];

  return (
    <div className="min-h-dvh bg-bg text-fg">
      <header className="sticky top-0 z-30 border-b border-border bg-bg">
        <div className="flex h-16 items-center gap-3 px-3 md:px-4">
          <Link to="/" className="flex min-w-0 items-baseline gap-2">
            <span className="font-mono text-xs text-accent">MC-01</span>
            <span className="hidden truncate text-sm font-medium tracking-tight sm:inline">Mission Control</span>
          </Link>
          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            <div className="flex rounded-lg border border-border p-1" role="group" aria-label="Data mode">
              {(["demo", "actual"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  disabled={!ready}
                  className={cn(
                    "h-11 rounded-md px-2 text-xs sm:px-3 disabled:opacity-60",
                    dataMode === mode ? "bg-surface-2 text-fg" : "text-muted",
                  )}
                  onClick={() => setDataMode(mode)}
                >
                  {mode === "demo" ? "Demo" : "Actual"}
                </button>
              ))}
            </div>
            <span className="hidden max-w-40 truncate font-mono text-xs text-subtle lg:inline" title={syncDetail}>
              {syncDetail}
            </span>
            <span className="hidden font-mono text-xs text-subtle tabular-nums sm:inline">{clock}</span>
            <button
              type="button"
              disabled={!ready}
              className="hidden h-11 rounded-lg px-3 text-xs text-muted hover:bg-surface-2 disabled:opacity-60 sm:inline"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            >
              {theme === "dark" ? "Light" : "Dark"}
            </button>
            <button
              type="button"
              disabled={!ready}
              className="hidden h-11 rounded-lg px-3 text-xs text-muted hover:bg-surface-2 disabled:opacity-60 md:inline"
              onClick={() => setChrome(chrome === "compact" ? "standard" : "compact")}
            >
              {chrome === "compact" ? "Show nav" : "Compact"}
            </button>
          </div>
        </div>
      </header>
      <div className="flex">
        {chrome === "standard" ? (
          <aside className="sticky top-16 hidden h-[calc(100dvh-4rem)] w-16 shrink-0 flex-col gap-4 overflow-auto border-r border-border px-2 py-4 md:flex xl:w-56">
            {groups.map((group) => (
              <div key={group} className="flex flex-col gap-1">
                <p className="hidden px-3 font-mono text-xs text-subtle uppercase xl:block">{group}</p>
                {nav
                  .filter((item) => item.group === group)
                  .map((item) => (
                  <NavLink key={item.to} item={item} pathname={pathname} labeled={false} />
                  ))}
              </div>
            ))}
          </aside>
        ) : null}
        <main className="min-w-0 flex-1 px-4 py-5 pb-28 md:px-6 md:pb-8">{children}</main>
      </div>
      {chrome === "standard" ? (
        <nav className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-border bg-bg md:hidden">
          <div className="grid grid-cols-5">
            {nav
              .filter((item) => primary.includes(item.to))
              .map((item) => {
                const active = item.to === "/" ? pathname === "/" : pathname.startsWith(item.to);
                const Icon = item.icon;
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex h-14 flex-col items-center justify-center gap-1 text-xs",
                      active ? "text-fg" : "text-muted",
                    )}
                  >
                    <Icon className="size-4" />
                    {item.label === "Business" ? "Work" : item.label}
                  </Link>
                );
              })}
            <button
              type="button"
              className="flex h-14 flex-col items-center justify-center gap-1 text-xs text-muted"
              onClick={() => setMore(true)}
            >
              <Menu className="size-4" />
              More
            </button>
          </div>
        </nav>
      ) : null}
      <Dialog open={more} onOpenChange={setMore} title="Navigate">
        <div className="flex flex-col gap-1">
          {nav.map((item) => (
            <NavLink key={item.to} item={item} pathname={pathname} labeled onClick={() => setMore(false)} />
          ))}
        </div>
      </Dialog>
      {!onboarded ? (
        <div className="pointer-events-none fixed right-3 bottom-20 z-20 md:bottom-4">
          <Link
            to="/onboarding"
            className="pointer-events-auto inline-flex h-11 items-center rounded-full border border-border bg-surface px-4 text-sm"
          >
            Finish setup
          </Link>
        </div>
      ) : null}
    </div>
  );
}
