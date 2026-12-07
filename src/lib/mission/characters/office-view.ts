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
