export const groups = [
  "Today",
  "Intelligence",
  "Infrastructure",
  "Home",
  "Work",
  "System",
] as const;

export const modules = {
  overview: { label: "Overview", group: "Today", path: "/", legacy: true, fixed: true },
  notifications: { label: "Notifications", group: "Today", path: "/notifications" },
  approvals: { label: "Approvals", group: "Today", path: "/approvals" },
  assistant: { label: "AI Assistant", group: "Intelligence" },
  models: { label: "AI Models", group: "Intelligence", path: "/ai", legacy: true },
  agents: { label: "AI Agents", group: "Intelligence", path: "/agents", legacy: true },
  knowledge: { label: "Knowledge", group: "Intelligence" },
  fleet: { label: "Fleet", group: "Infrastructure", path: "/devices", legacy: true },
  network: { label: "Network", group: "Infrastructure", path: "/network", legacy: true },
  vpn: { label: "VPN", group: "Infrastructure" },
  security: { label: "Security", group: "Infrastructure" },
  backups: { label: "Backups", group: "Infrastructure", path: "/storage", legacy: true },
  gaming: { label: "Gaming", group: "Infrastructure" },
  energy: { label: "Energy", group: "Home" },
  solar: { label: "Solar", group: "Home" },
  smart_home: { label: "Smart Home", group: "Home" },
  automations: { label: "Automations", group: "Work", path: "/automations", legacy: true },
  business: { label: "Business", group: "Work", path: "/businesses", legacy: true },
  cloud: { label: "Private Cloud", group: "Work" },
  settings: { label: "Settings", group: "System", path: "/settings", legacy: true, fixed: true },
} as const satisfies Record<
  string,
  {
    label: string;
    group: (typeof groups)[number];
    path?: string;
    legacy?: boolean;
    fixed?: boolean;
  }
>;

export type ModuleId = keyof typeof modules;
export type ModuleState = {
  id: ModuleId;
  enabled: boolean;
  availability: "available" | "disabled" | "unsupported";
  viewerRead: boolean;
  canRead: boolean;
  canManage: boolean;
  configuration: { defaultGroup?: "source" | "severity" };
};

export function isModuleId(value: unknown): value is ModuleId {
  return typeof value === "string" && Object.hasOwn(modules, value);
}

export function moduleDefault(id: ModuleId): boolean {
  return "legacy" in modules[id];
}
