/**
 * Universe home (experimental): Mission Control opens on the full-screen realistic Universe, with the dashboard as a floating
 * "virtual tablet". Pure rules only, so they can be tested. It is OFF unless the person turns it on (Settings) or opens
 * `/?home=universe`; `/?home=classic` always gives the classic layout. Weak or WebGL-less devices get the classic layout.
 */
import { chooseRenderer, lowResource, type Environment } from "./fallback.ts";

export const HOME_KEY = "mc.universe.home";
export const DOCK_KEY = "mc.universe.tablet.dock";
export type Dock = "left" | "right" | "full";
export const DOCKS: Dock[] = ["left", "right", "full"];
export const isDock = (v: unknown): v is Dock => v === "left" || v === "right" || v === "full";

/** Whether the person asked for Universe home. `?home=` wins over the stored setting; the stored setting is off by default. */
export function homeRequested(searchHome: string | undefined, stored: string | null): boolean {
  if (searchHome === "universe") return true;
  if (searchHome === "classic") return false;
  return stored === "1";
}

/** Universe home needs working WebGL and a device that is not weak, and it respects reduced motion by holding still (not by leaving). */
export function homeAllowed(env: Environment): { ok: boolean; reason: string } {
  if (!env.webgl) return { ok: false, reason: "This browser cannot draw 3D, so the classic layout is used." };
  if (lowResource(env)) return { ok: false, reason: "This device is short of resources, so the classic layout is used." };
  if (chooseRenderer(env, "real").mode !== "real") return { ok: false, reason: "The realistic view is not available here, so the classic layout is used." };
  return { ok: true, reason: "Universe home is on." };
}

/** The existing page that belongs to a world in the scene. Opening it is a read: nothing here starts work. */
export function pageForNode(id: string | null): string {
  if (!id) return "/";
  if (id.startsWith("agent:")) return id === "agent:ozo" ? "/assistant" : "/agents";
  if (id.startsWith("project:")) return "/projects";
  if (id.startsWith("business:")) return "/businesses";
  if (id.startsWith("system:") || id.startsWith("service:")) return "/systems";
  return "/";
}

/** The tablet's quick tabs, in order. Each is filtered by the same module and role rules as the sidebar. */
export const TABLET_TABS = ["/", "/approvals", "/agents", "/office", "/projects", "/systems", "/settings"];

/** How much to hold the scene back while the tablet is open over it: side docks use a lighter mode, a full dock a very light one. */
export type BehindMode = null | "side" | "full";
export const behindMode = (open: boolean, dock: Dock): BehindMode => (!open ? null : dock === "full" ? "full" : "side");
