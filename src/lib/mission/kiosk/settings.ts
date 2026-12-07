/**
 * Kiosk settings, stored per device in localStorage. Nothing here is a secret: no tokens, passwords or URLs with
 * credentials. Pure apart from the optional storage passed in, so it can be tested without a browser.
 */

export const PANEL_IDS = ["office", "work", "security", "monitoring", "services", "hardware"] as const;
export type PanelId = (typeof PANEL_IDS)[number];
export const PANEL_LABELS: Record<PanelId, string> = { office: "Office", work: "Work", security: "Security", monitoring: "Monitoring", services: "Services", hardware: "Hardware" };

export type DimLevel = "soft" | "medium" | "deep";
export const DIM_LEVELS: DimLevel[] = ["soft", "medium", "deep"];

export type KioskSettings = {
  /** Rotate between the enabled panels automatically. */
  rotate: boolean;
  rotateSeconds: number;
  /** Panels that take part in rotation and in the tab bar. Never empty. */
  panels: PanelId[];
  /** After a touch, rotation stays paused this many seconds. */
  pauseAfterTouchSeconds: number;
  /** Ask the browser to keep the screen on. */
  wakeLock: boolean;
  /** Dim the screen between the two times (24 hour "HH:MM", local time). */
  dimEnabled: boolean;
  dimStart: string;
  dimEnd: string;
  dimLevel: DimLevel;
  /** A touch while dimmed brightens the screen for this many seconds. */
  wakeTouchSeconds: number;
};

export const KIOSK_STORAGE_KEY = "mc-kiosk-settings-v1";

export const defaultKioskSettings = (): KioskSettings => ({
  rotate: true,
  rotateSeconds: 30,
  panels: [...PANEL_IDS],
  pauseAfterTouchSeconds: 60,
  wakeLock: true,
  dimEnabled: true,
  dimStart: "22:00",
  dimEnd: "07:00",
  dimLevel: "medium",
  wakeTouchSeconds: 20,
});

const clampInt = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

export function isClockTime(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/** Turns anything read back from storage into valid settings; unknown or invalid fields fall back to the defaults. */
export function sanitiseKioskSettings(input: unknown): KioskSettings {
  const d = defaultKioskSettings();
  if (!input || typeof input !== "object") return d;
  const o = input as Record<string, unknown>;
  const panels = Array.isArray(o.panels) ? PANEL_IDS.filter((id) => (o.panels as unknown[]).includes(id)) : d.panels;
  return {
    rotate: typeof o.rotate === "boolean" ? o.rotate : d.rotate,
    rotateSeconds: clampInt(o.rotateSeconds, 10, 300, d.rotateSeconds),
    panels: panels.length ? [...panels] : d.panels,
    pauseAfterTouchSeconds: clampInt(o.pauseAfterTouchSeconds, 10, 600, d.pauseAfterTouchSeconds),
    wakeLock: typeof o.wakeLock === "boolean" ? o.wakeLock : d.wakeLock,
    dimEnabled: typeof o.dimEnabled === "boolean" ? o.dimEnabled : d.dimEnabled,
    dimStart: isClockTime(o.dimStart) ? o.dimStart : d.dimStart,
    dimEnd: isClockTime(o.dimEnd) ? o.dimEnd : d.dimEnd,
    dimLevel: DIM_LEVELS.includes(o.dimLevel as DimLevel) ? (o.dimLevel as DimLevel) : d.dimLevel,
    wakeTouchSeconds: clampInt(o.wakeTouchSeconds, 5, 120, d.wakeTouchSeconds),
  };
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function loadKioskSettings(storage: StorageLike | null): KioskSettings {
  if (!storage) return defaultKioskSettings();
  try {
    const raw = storage.getItem(KIOSK_STORAGE_KEY);
    return raw ? sanitiseKioskSettings(JSON.parse(raw)) : defaultKioskSettings();
  } catch {
    return defaultKioskSettings();
  }
}

export function saveKioskSettings(storage: StorageLike | null, settings: KioskSettings): boolean {
  if (!storage) return false;
  try {
    storage.setItem(KIOSK_STORAGE_KEY, JSON.stringify(sanitiseKioskSettings(settings)));
    return true;
  } catch {
    return false;
  }
}
