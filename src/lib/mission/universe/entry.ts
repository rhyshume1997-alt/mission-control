import { isProfileId, type ProfileId } from "./real/profiles.ts";
/** The Universe's entry points, for another branch (the tablet panel, for one) to link to. The route is experimental and is not in the sidebar. */
export const UNIVERSE_PATH = "/universe";
/** Universe mode for the tablet: full screen, big targets, no page chrome. */
export const UNIVERSE_TABLET_PATH = "/universe?mode=tablet";
export const universeSearch = (v: Record<string, unknown>): { mode?: "tablet"; fixture?: "1"; renderer?: "2d" | "3d" | "real"; profile?: ProfileId; focus?: string; view?: "traffic" } => ({
  mode: v.mode === "tablet" ? "tablet" : undefined,
  fixture: v.fixture === "1" || v.fixture === 1 ? "1" : undefined,
  renderer: v.renderer === "2d" || v.renderer === "3d" || v.renderer === "real" ? v.renderer : undefined,
  profile: isProfileId(v.profile) ? v.profile : undefined,
  view: v.view === "traffic" ? "traffic" : undefined,
  focus: typeof v.focus === "string" && v.focus.length <= 80 ? v.focus : undefined,
});
