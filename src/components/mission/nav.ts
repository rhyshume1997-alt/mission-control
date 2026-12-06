import type { ModuleId } from "@/lib/mission/platform/modules";

/**
 * The navigation map, in plain English. Each destination appears once. A destination tied to a module is shown only
 * when the session can see that module, exactly as before; this file only changes names, grouping and order.
 */
export type NavGroup = "Today" | "Team" | "Machines" | "More";
export type NavEntry = { to: string; label: string; group: NavGroup; icon: NavIcon; module?: ModuleId; hint: string };
export type NavIcon =
  | "home" | "office" | "approvals" | "activity" | "notifications" | "ozo" | "agents" | "projects" | "automations"
  | "local-ai" | "systems" | "fleet" | "network" | "backups" | "settings" | "integrations" | "tablet" | "lab" | "docs" | "setup";

export const navGroups: NavGroup[] = ["Today", "Team", "Machines", "More"];

export const navEntries: NavEntry[] = [
  { to: "/", label: "Home", group: "Today", icon: "home", module: "overview", hint: "Your briefing and what needs you" },
  { to: "/office", label: "Office", group: "Today", icon: "office", hint: "Watch the team at work" },
  { to: "/approvals", label: "Approvals", group: "Today", icon: "approvals", module: "approvals", hint: "Decisions waiting for you" },
  { to: "/activity", label: "Activity", group: "Today", icon: "activity", hint: "Everything that happened, with sources" },
  { to: "/notifications", label: "Notifications", group: "Today", icon: "notifications", module: "notifications", hint: "Alerts from your systems" },
  { to: "/assistant", label: "Ozo", group: "Team", icon: "ozo", module: "assistant", hint: "Talk to your companion" },
  { to: "/agents", label: "Agents and tasks", group: "Team", icon: "agents", module: "agents", hint: "Who is doing what, and the queue" },
  { to: "/businesses", label: "Projects", group: "Team", icon: "projects", module: "business", hint: "Businesses and their work" },
  { to: "/automations", label: "Automations", group: "Team", icon: "automations", module: "automations", hint: "Scheduled and repeatable jobs" },
  { to: "/ai", label: "Local AI", group: "Machines", icon: "local-ai", module: "models", hint: "Models on your own computers" },
  { to: "/systems", label: "Systems", group: "Machines", icon: "systems", hint: "How your machines are doing" },
  { to: "/devices", label: "Devices", group: "Machines", icon: "fleet", module: "fleet", hint: "Every device you have recorded" },
  { to: "/network", label: "Network", group: "Machines", icon: "network", module: "network", hint: "Connections and Tailscale" },
  { to: "/storage", label: "Backups", group: "Machines", icon: "backups", module: "backups", hint: "Backups, storage and recovery" },
  { to: "/settings", label: "Settings", group: "More", icon: "settings", module: "settings", hint: "Profile, theme and modules" },
  { to: "/integrations", label: "Integrations", group: "More", icon: "integrations", hint: "Connected services" },
  { to: "/tablet", label: "Tablet panel", group: "More", icon: "tablet", hint: "The wall display" },
  { to: "/lab", label: "Character lab", group: "More", icon: "lab", hint: "Preview animations (simulated)" },
  { to: "/docs", label: "Help", group: "More", icon: "docs", hint: "Guides and documents" },
  { to: "/onboarding", label: "Setup", group: "More", icon: "setup", hint: "First-run checklist" },
];

/** The phone bar: the four things worth one thumb, then everything else under More. */
export const phoneBar = ["/", "/office", "/approvals", "/agents"];

/** The page the current path belongs to, for the header title and the active link. */
export function currentEntry(pathname: string): NavEntry | undefined {
  if (pathname === "/") return navEntries[0];
  return [...navEntries].filter((e) => e.to !== "/" && (pathname === e.to || pathname.startsWith(`${e.to}/`))).sort((a, b) => b.to.length - a.to.length)[0];
}
