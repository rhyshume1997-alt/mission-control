/**
 * Picks the 3D scene or the lightweight 2D orbit map (`chooseRenderer`, which the energy twin uses as it is). Pure, so it can be tested; the browser fills in `Environment`.
 * 2D is chosen when WebGL is missing, when the person asks for reduced motion or data saving, on a weak device, or when
 * they choose it themselves. A choice made by the person always wins.
 */
export type Environment = {
  webgl: boolean;
  reducedMotion: boolean;
  saveData: boolean;
  /** GB, from navigator.deviceMemory, or null when the browser does not say. */
  deviceMemory: number | null;
  cores: number | null;
  /** The short side of the screen in CSS pixels, with a coarse pointer (a phone or small tablet). */
  smallTouch: boolean;
};
export type RendererChoice = { mode: "3d" | "2d" | "real"; reason: string; automatic: boolean };
/** "real" is the realistic renderer (Realistic (beta)). The Universe page opens on it by default (`chooseUniverseView`). */
export type RendererPreference = "auto" | "3d" | "2d" | "real";

/** The browser storage key for the View box. Only the person's own choice is ever stored. */
export const RENDERER_KEY = "mc.universe.renderer";
/** Reads a stored View choice. Anything that is not exactly a known choice counts as nothing stored. */
export function storedRenderer(v: unknown): RendererPreference | null {
  return v === "auto" || v === "3d" || v === "2d" || v === "real" ? v : null;
}

export function chooseRenderer(env: Environment, preference: RendererPreference = "auto"): RendererChoice {
  if (preference === "2d") return { mode: "2d", reason: "You chose the simple map.", automatic: false };
  if (!env.webgl) return { mode: "2d", reason: "This browser cannot draw 3D (WebGL is unavailable).", automatic: true };
  if (preference === "real") return { mode: "real", reason: "You chose the realistic (beta) view.", automatic: false };
  if (preference === "3d") return { mode: "3d", reason: "You chose the 3D view.", automatic: false };
  if (env.reducedMotion) return { mode: "2d", reason: "Reduced motion is on, so the calm map is used.", automatic: true };
  if (env.saveData) return { mode: "2d", reason: "Data saving is on, so the light map is used.", automatic: true };
  if (env.deviceMemory !== null && env.deviceMemory <= 2) return { mode: "2d", reason: "This device has little memory, so the light map is used.", automatic: true };
  if (env.cores !== null && env.cores <= 2) return { mode: "2d", reason: "This device has few processor cores, so the light map is used.", automatic: true };
  if (env.smallTouch) return { mode: "2d", reason: "Small touch screens use the light map. You can switch to 3D.", automatic: true };
  return { mode: "3d", reason: "3D is available.", automatic: true };
}

/**
 * The Universe page's view. Realistic is the default on every device that can draw it: desktop, tablet and phone. How hard
 * it works is the Quality profile's job (`chooseProfile`): lighter on weak devices, and Static, which holds still, under
 * reduced motion. Without WebGL, or if the scene fails, it is the simple map. The person's own choice still wins.
 */
export function chooseUniverseView(env: Environment, preference: RendererPreference = "auto"): RendererChoice {
  if (preference !== "auto" || !env.webgl) return chooseRenderer(env, preference);
  return { mode: "real", reason: "Realistic is the default view.", automatic: true };
}

/** Reads the browser. Never throws; anything it cannot read is treated as not weak. */
export function detectEnvironment(win: Window = window): Environment {
  let webgl = false;
  try {
    const c = win.document.createElement("canvas");
    webgl = !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch { webgl = false; }
  const nav = win.navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  return {
    webgl,
    reducedMotion: !!win.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
    saveData: !!nav.connection?.saveData,
    deviceMemory: typeof nav.deviceMemory === "number" ? nav.deviceMemory : null,
    cores: typeof nav.hardwareConcurrency === "number" ? nav.hardwareConcurrency : null,
    smallTouch: !!win.matchMedia?.("(pointer: coarse)").matches && Math.min(win.innerWidth, win.innerHeight) < 600,
  };
}

/** Weak devices and data saving show ships as flat icons instead of loading and drawing the models. */
export const lowResource = (env: Environment): boolean => env.saveData || (env.deviceMemory !== null && env.deviceMemory <= 2) || (env.cores !== null && env.cores <= 2);
