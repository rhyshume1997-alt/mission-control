import type { ModuleId } from "@/lib/mission/platform/modules";

/**
 * The navigation map, in plain English. Each destination appears once. A destination tied to a module is shown only
 * when the session can see that module, exactly as before; this file only changes names, grouping and order.
 */
export type NavGroup = "Workspace" | "Today" | "Team" | "Machines" | "More";
export type NavEntry = { to: string; label: string; group: NavGroup; icon: NavIcon; module?: ModuleId; hint: string; /** Shown to the operator only. */ operatorOnly?: boolean };
export type NavIcon =
  | "home" | "chat" | "memory" | "connections" | "missions" | "execution" | "artefacts" | "office" | "approvals" | "activity" | "notifications" | "ozo" | "agents" | "projects" | "automations"
  | "local-ai" | "systems" | "security" | "fleet" | "network" | "backups" | "settings" | "integrations" | "tablet" | "lab" | "docs" | "setup";

export const navGroups: NavGroup[] = ["Workspace", "Today", "Team", "Machines", "More"];

/** Groups the sidebar folds away under "More pages", so conversations stay near the top. */
export const foldedGroups: NavGroup[] = ["Today", "Team", "Machines", "More"];

export const navEntries: NavEntry[] = [
  { to: "/", label: "New chat", group: "Workspace", icon: "chat", hint: "Ask anything or describe work to be done" },
  { to: "/projects", label: "Projects", group: "Workspace", icon: "projects", module: "assistant", hint: "Workspaces with their own instructions, chats and memory" },
  { to: "/missions", label: "Missions", group: "Workspace", icon: "missions", module: "assistant", hint: "Background research and deliverables, step by step" },
  { to: "/executions", label: "Execution", group: "Workspace", icon: "execution", module: "assistant", hint: "Watch Claude Code and Codex work, live, and see what they produced" },
  { to: "/artefacts", label: "Artefacts", group: "Workspace", icon: "artefacts", module: "assistant", hint: "Documents from missions and chats, with versions" },
  { to: "/agents", label: "Agents and tasks", group: "Workspace", icon: "agents", module: "agents", hint: "Who is doing what, and the queue" },
  { to: "/approvals", label: "Approvals", group: "Workspace", icon: "approvals", module: "approvals", hint: "Decisions waiting for you" },
  { to: "/universe", label: "Universe (experimental)", group: "Workspace", icon: "lab", operatorOnly: true, hint: "An experimental 3D map of your agents, systems and projects" },
  { to: "/office", label: "Office", group: "Workspace", icon: "office", hint: "Watch the team at work" },
  { to: "/memory", label: "Memory", group: "Workspace", icon: "memory", module: "assistant", hint: "What Mission Control remembers, and where it came from" },
  { to: "/connections", label: "Connections", group: "Workspace", icon: "connections", module: "assistant", hint: "AI providers, keys, local models and spending limits" },
  { to: "/activity", label: "Activity", group: "Today", icon: "activity", hint: "Everything that happened, with sources" },
  { to: "/timeline", label: "Time machine", group: "Today", icon: "activity", operatorOnly: true, hint: "Replay recorded history and read the Mission Log" },
  { to: "/notifications", label: "Notifications", group: "Today", icon: "notifications", module: "notifications", hint: "Alerts from your systems" },
  { to: "/assistant", label: "Ozo", group: "Team", icon: "ozo", module: "assistant", hint: "Talk to your companion" },
  { to: "/businesses", label: "Businesses", group: "Team", icon: "projects", module: "business", hint: "Businesses and their work" },
  { to: "/automations", label: "Automations", group: "Team", icon: "automations", module: "automations", hint: "Scheduled and repeatable jobs" },
  { to: "/ai", label: "Local AI", group: "Machines", icon: "local-ai", module: "models", hint: "Models on your own computers" },
  { to: "/systems", label: "Systems", group: "Machines", icon: "systems", hint: "How your machines are doing" },
  { to: "/security", label: "Security", group: "Machines", icon: "security", hint: "Sys's incidents, daily briefing and what is monitored" },
  { to: "/energy", label: "Energy", group: "Machines", icon: "systems", hint: "Power, solar and running costs" },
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
export const phoneBar = ["/", "/missions", "/office", "/approvals"];

/** The page the current path belongs to, for the header title and the active link. */
export function currentEntry(pathname: string): NavEntry | undefined {
  if (pathname.startsWith("/c/")) return { ...navEntries[0]!, label: "Conversation" };
  if (pathname === "/") return navEntries[0];
  return [...navEntries].filter((e) => e.to !== "/" && (pathname === e.to || pathname.startsWith(`${e.to}/`))).sort((a, b) => b.to.length - a.to.length)[0];
}
