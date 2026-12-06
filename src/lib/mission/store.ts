import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  type AgentNote,
  type AuditRecord,
  type BackupRecord,
  type BusinessRecord,
  type DataMode,
  type DeviceRecord,
  type LayoutPreset,
  type ShortcutRecord,
  type WidgetId,
  type WidgetLayoutItem,
  backupDraftSchema,
  canRemoveDevice,
  defaultBusinesses,
  defaultDevices,
  defaultLayout,
  deviceDraftSchema,
  endpointReminderOk,
  noteDraftSchema,
  safeHttpUrl,
  sanitizeLayout,
  shortcutDraftSchema,
  applyPreset,
  cycleSpan,
  moveItem,
  toggleVisible,
} from "./model";

export type TabletPrefs = {
  dim: number;
  rotate: boolean;
  rotateSeconds: number;
  minimalMotion: boolean;
  previewOffline: boolean;
  refreshSeconds: number;
  preferLandscape: boolean;
};

type MissionData = {
  theme: "dark" | "light";
  dataMode: DataMode;
  operatorName: string;
  onboarded: boolean;
  adminUnlocked: boolean;
  chrome: "standard" | "compact";
  layout: WidgetLayoutItem[];
  devices: DeviceRecord[];
  businesses: BusinessRecord[];
  shortcuts: ShortcutRecord[];
  backups: BackupRecord[];
  agentNotes: AgentNote[];
  endpointNotes: Record<string, string>;
  remoteNote: string;
  alertCpuPct: number;
  audit: AuditRecord[];
  tablet: TabletPrefs;
};

type MissionActions = {
  setTheme: (theme: "dark" | "light") => void;
  setDataMode: (mode: DataMode) => void;
  setOperatorName: (name: string) => void;
  setOnboarded: (value: boolean) => void;
  setAdminUnlocked: (value: boolean) => void;
  setChrome: (chrome: "standard" | "compact") => void;
  moveWidget: (id: WidgetId, direction: -1 | 1) => void;
  toggleWidget: (id: WidgetId) => void;
  cycleWidgetSpan: (id: WidgetId) => void;
  setPreset: (preset: LayoutPreset) => void;
  updateDevice: (id: string, patch: Partial<DeviceRecord>) => void;
  addDevice: (input: unknown) => string | null;
  removeDevice: (id: string) => string | null;
  updateBusiness: (id: string, patch: Partial<Pick<BusinessRecord, "website" | "notes" | "name">>) => string | null;
  addShortcut: (businessId: string, input: unknown) => string | null;
  removeShortcut: (id: string) => void;
  addBackup: (input: unknown) => string | null;
  removeBackup: (id: string) => void;
  addAgentNote: (input: unknown) => string | null;
  setEndpointNote: (id: string, value: string) => string | null;
  setRemoteNote: (value: string) => void;
  setAlertCpuPct: (value: number) => void;
  setTablet: (patch: Partial<TabletPrefs>) => void;
  pushAudit: (action: string, detail: string) => void;
  resetLocal: () => void;
};

const initial = (): MissionData => ({
  theme: "light",
  dataMode: "demo",
  operatorName: "Operator",
  onboarded: false,
  adminUnlocked: false,
  chrome: "standard",
  layout: defaultLayout(),
  devices: defaultDevices(),
  businesses: defaultBusinesses(),
  shortcuts: [],
  backups: [],
  agentNotes: [],
  endpointNotes: {},
  remoteNote: "",
  alertCpuPct: 85,
  audit: [],
  tablet: {
    dim: 0,
    rotate: false,
    rotateSeconds: 30,
    minimalMotion: true,
    previewOffline: false,
    refreshSeconds: 15,
    preferLandscape: false,
  },
});

function clip(value: string, max: number): string {
  return value.trim().slice(0, max);
}

export const useMission = create<MissionData & MissionActions>()(
  persist(
    (set, get) => ({
      ...initial(),
      setTheme: (theme) => set({ theme }),
      setDataMode: (dataMode) => set({ dataMode }),
      setOperatorName: (name) => set({ operatorName: clip(name, 40) || "Operator" }),
      setOnboarded: (onboarded) => set({ onboarded }),
      setAdminUnlocked: (adminUnlocked) => set({ adminUnlocked }),
      setChrome: (chrome) => set({ chrome }),
      moveWidget: (id, direction) =>
        set((state) => ({ layout: moveItem(sanitizeLayout(state.layout), id, direction) })),
      toggleWidget: (id) =>
        set((state) => ({ layout: toggleVisible(sanitizeLayout(state.layout), id) })),
      cycleWidgetSpan: (id) =>
        set((state) => ({ layout: cycleSpan(sanitizeLayout(state.layout), id) })),
      setPreset: (preset) => set({ layout: applyPreset(preset) }),
      updateDevice: (id, patch) =>
        set((state) => ({
          devices: state.devices.map((device) =>
            device.id === id
              ? {
                  ...device,
                  ...patch,
                  id: device.id,
                  protected: device.protected,
                  provision: device.protected ? device.provision : "recorded",
                  name: patch.name != null ? clip(patch.name, 60) || device.name : device.name,
                }
              : device,
          ),
        })),
      addDevice: (input) => {
        const parsed = deviceDraftSchema.safeParse(input);
        if (!parsed.success) return parsed.error.issues[0]?.message ?? "Invalid device";
        const id = crypto.randomUUID();
        const device: DeviceRecord = {
          ...parsed.data,
          id,
          provision: "recorded",
          protected: false,
        };
        set((state) => ({ devices: [...state.devices, device] }));
        get().pushAudit("Device recorded", device.name);
        return null;
      },
      removeDevice: (id) => {
        const device = get().devices.find((item) => item.id === id);
        if (!device) return "Device not found";
        if (!canRemoveDevice(device)) return "Built-in machines stay in the registry";
        set((state) => ({ devices: state.devices.filter((item) => item.id !== id) }));
        get().pushAudit("Device removed", device.name);
        return null;
      },
      updateBusiness: (id, patch) => {
        if (patch.website != null && patch.website.trim() !== "") {
          const href = safeHttpUrl(patch.website);
          if (!href) return "Website must be an http or https URL without a password";
          patch = { ...patch, website: href };
        }
        set((state) => ({
          businesses: state.businesses.map((business) =>
            business.id === id
              ? {
                  ...business,
                  name: patch.name != null ? clip(patch.name, 60) || business.name : business.name,
                  website: patch.website != null ? patch.website.trim() : business.website,
                  notes: patch.notes != null ? clip(patch.notes, 400) : business.notes,
                }
              : business,
          ),
        }));
        return null;
      },
      addShortcut: (businessId, input) => {
        const parsed = shortcutDraftSchema.safeParse(input);
        if (!parsed.success) return parsed.error.issues[0]?.message ?? "Invalid shortcut";
        const href = safeHttpUrl(parsed.data.href);
        if (!href) return "Link must be http or https, without a username or password";
        const shortcut: ShortcutRecord = {
          id: crypto.randomUUID(),
          businessId,
          label: parsed.data.label,
          href,
        };
        set((state) => ({ shortcuts: [...state.shortcuts, shortcut] }));
        get().pushAudit("Shortcut saved", shortcut.label);
        return null;
      },
      removeShortcut: (id) =>
        set((state) => ({ shortcuts: state.shortcuts.filter((item) => item.id !== id) })),
      addBackup: (input) => {
        const parsed = backupDraftSchema.safeParse(input);
        if (!parsed.success) return parsed.error.issues[0]?.message ?? "Invalid backup note";
        const record: BackupRecord = {
          id: crypto.randomUUID(),
          ...parsed.data,
          recordedAt: Date.now(),
        };
        set((state) => ({ backups: [record, ...state.backups].slice(0, 40) }));
        get().pushAudit("Backup note recorded", record.target);
        return null;
      },
      removeBackup: (id) =>
        set((state) => ({ backups: state.backups.filter((item) => item.id !== id) })),
      addAgentNote: (input) => {
        const parsed = noteDraftSchema.safeParse(input);
        if (!parsed.success) return parsed.error.issues[0]?.message ?? "Invalid note";
        const note: AgentNote = {
          id: crypto.randomUUID(),
          ...parsed.data,
          recordedAt: Date.now(),
        };
        set((state) => ({ agentNotes: [note, ...state.agentNotes].slice(0, 40) }));
        get().pushAudit("Agent note added", note.agent);
        return null;
      },
      setEndpointNote: (id, value) => {
        if (!endpointReminderOk(value)) {
          return "Use a host reminder only. Do not paste tokens or passwords.";
        }
        set((state) => ({ endpointNotes: { ...state.endpointNotes, [id]: value.trim() } }));
        return null;
      },
      setRemoteNote: (value) => set({ remoteNote: clip(value, 240) }),
      setAlertCpuPct: (value) => set({ alertCpuPct: Math.min(99, Math.max(50, Math.round(value))) }),
      setTablet: (patch) =>
        set((state) => ({
          tablet: {
            ...state.tablet,
            ...patch,
            dim: patch.dim != null ? Math.min(0.7, Math.max(0, patch.dim)) : state.tablet.dim,
            rotateSeconds:
              patch.rotateSeconds != null
                ? Math.min(120, Math.max(10, Math.round(patch.rotateSeconds)))
                : state.tablet.rotateSeconds,
            refreshSeconds:
              patch.refreshSeconds != null
                ? Math.min(120, Math.max(5, Math.round(patch.refreshSeconds)))
                : state.tablet.refreshSeconds,
            preferLandscape:
              patch.preferLandscape != null ? patch.preferLandscape : state.tablet.preferLandscape,
          },
        })),
      pushAudit: (action, detail) =>
        set((state) => ({
          audit: [
            { id: crypto.randomUUID(), action, detail, at: Date.now() },
            ...state.audit,
          ].slice(0, 80),
        })),
      resetLocal: () => set({ ...initial(), onboarded: true }),
    }),
    {
      name: "mc-prefs",
      skipHydration: true,
      version: 3,
      migrate: (persisted, version) => {
        const state = persisted as MissionData;
        const tablet = {
          ...initial().tablet,
          ...(state.tablet ?? {}),
        };
        // Version 3 introduced the warm light identity: move browsers off the old dark default once.
        // Anyone can switch back to the dark theme afterwards and it stays.
        return { ...state, tablet, ...(version < 3 ? { theme: "light" as const } : {}) };
      },
    },
  ),
);
