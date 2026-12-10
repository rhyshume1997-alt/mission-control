/**
 * Which office drawing a page uses. The DOM office is the default everywhere; the isometric PixiJS prototype is shown
 * only when the address asks for it explicitly (`/office?renderer=iso`, or the Character lab's Renderer menu), and its
 * code is loaded only then.
 */
export type OfficeView = "dom" | "iso";
export const DEFAULT_OFFICE_VIEW: OfficeView = "dom";

export type OfficeSearch = { view?: "full"; renderer?: "iso" };
/** The /office route's search parameters: anything unknown is dropped, so the default stays the DOM office. */
export function validateOfficeSearch(search: Record<string, unknown>): OfficeSearch {
  return { ...(search.view === "full" ? { view: "full" as const } : {}), ...(search.renderer === "iso" ? { renderer: "iso" as const } : {}) };
}
export const officeViewFrom = (search: OfficeSearch): OfficeView => (search.renderer === "iso" ? "iso" : DEFAULT_OFFICE_VIEW);

/** The renderers a page can ask for (office-page.tsx `OfficeRenderer`). */
export type RequestedRenderer = "dom" | "canvas" | "pixi" | "iso";
/**
 * The renderer actually drawn, and why it differs from the one asked for. The isometric office and the PixiJS layer
 * need WebGL; without it, or once the isometric office has reported that it could not start, the page draws the
 * standard DOM office (v0.1), which needs neither, and says so. The DOM and Canvas 2D offices never fall back.
 */
export function rendererFor(requested: RequestedRenderer, env: { webgl: boolean; isoFailed: string | null }): { renderer: RequestedRenderer; fallback: string | null } {
  if (requested === "iso" && env.isoFailed) return { renderer: "dom", fallback: `The isometric office could not start (${env.isoFailed}), so the standard office is shown.` };
  if ((requested === "iso" || requested === "pixi") && !env.webgl) return { renderer: "dom", fallback: "This browser has no WebGL, so the standard office is shown." };
  return { renderer: requested, fallback: null };
}
