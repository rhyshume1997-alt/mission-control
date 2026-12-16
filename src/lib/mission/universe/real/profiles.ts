/**
 * Rendering profiles for the realistic (beta) Universe view. Pure, so profile choice, adaptive resolution and the frame-cap
 * rules can be unit tested. The browser fills in `Environment` (the same signals `chooseRenderer` reads).
 *
 * Frame targets follow the owner's table: Cinematic and High 60, Balanced 30 to 60 (the cap is 60 and adaptive resolution
 * keeps it above 30), Low 30, Ambient 12 (15 or less), Static only when something changes.
 */
import type { Environment } from "../fallback.ts";

export const PROFILE_IDS = ["cinematic", "high", "balanced", "low", "ambient", "static"] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];
export type Profile = {
  id: ProfileId;
  label: string;
  /** The highest device pixel ratio used. Adaptive resolution can go below it, never above. */
  pixelRatioCap: number;
  /** Selective bloom on emissive lights (a second pass at reduced size). */
  bloom: "half" | "quarter" | "off";
  /** 2048 or 1024 wide textures for planets. The 1k set always loads first; the 2k set follows after first paint. */
  textureSize: 2048 | 1024;
  /** Frames per second ceiling, or null to draw only when something changes. */
  frameCap: number | null;
  /** The slowest the adaptive resolution tries to keep, in frames per second. */
  floorFps: number;
  shadows: "soft-2048" | "basic-1024" | "off";
  clouds: "layer-shadow" | "layer" | "off";
  atmosphere: "shell" | "haze" | "off";
  nebula: "detailed" | "simple";
  antialias: boolean;
  /** Smallest render scale adaptive resolution may use. */
  minScale: number;
};

export const PROFILES: Record<ProfileId, Profile> = {
  cinematic: { id: "cinematic", label: "Cinematic", pixelRatioCap: 2, bloom: "half", textureSize: 2048, frameCap: 60, floorFps: 45, shadows: "soft-2048", clouds: "layer-shadow", atmosphere: "shell", nebula: "detailed", antialias: true, minScale: 0.7 },
  high: { id: "high", label: "High", pixelRatioCap: 1.5, bloom: "quarter", textureSize: 2048, frameCap: 60, floorFps: 40, shadows: "basic-1024", clouds: "layer-shadow", atmosphere: "shell", nebula: "detailed", antialias: true, minScale: 0.65 },
  balanced: { id: "balanced", label: "Balanced", pixelRatioCap: 1.25, bloom: "off", textureSize: 1024, frameCap: 60, floorFps: 30, shadows: "off", clouds: "layer", atmosphere: "shell", nebula: "simple", antialias: true, minScale: 0.55 },
  low: { id: "low", label: "Low", pixelRatioCap: 1, bloom: "off", textureSize: 1024, frameCap: 30, floorFps: 24, shadows: "off", clouds: "layer", atmosphere: "haze", nebula: "simple", antialias: false, minScale: 0.5 },
  ambient: { id: "ambient", label: "Ambient", pixelRatioCap: 0.85, bloom: "off", textureSize: 1024, frameCap: 12, floorFps: 8, shadows: "off", clouds: "off", atmosphere: "haze", nebula: "simple", antialias: false, minScale: 0.5 },
  static: { id: "static", label: "Static", pixelRatioCap: 1.25, bloom: "off", textureSize: 1024, frameCap: null, floorFps: 1, shadows: "off", clouds: "layer", atmosphere: "haze", nebula: "simple", antialias: true, minScale: 1 },
};

export type ProfileContext = {
  /** The tablet page (`?mode=tablet`). */
  tablet: boolean;
  /** The optional lightweight planetary view on the tablet. */
  lightweight: boolean;
};

export const isProfileId = (v: unknown): v is ProfileId => typeof v === "string" && (PROFILE_IDS as readonly string[]).includes(v);

/**
 * Picks a profile from device signals. It favours responsiveness: Cinematic is never chosen automatically.
 * An explicit choice by the person always wins (the caller passes it as `override`).
 */
export function chooseProfile(env: Environment, ctx: ProfileContext = { tablet: false, lightweight: false }, override: ProfileId | null = null): { profile: Profile; reason: string; automatic: boolean } {
  if (override) return { profile: PROFILES[override], reason: `You chose ${PROFILES[override].label}.`, automatic: false };
  const pick = (id: ProfileId, reason: string) => ({ profile: PROFILES[id], reason, automatic: true });
  if (env.reducedMotion) return pick("static", "Reduced motion is on, so the view draws only when something changes.");
  if (ctx.tablet && ctx.lightweight) return pick("ambient", "Lightweight planetary view for the tablet.");
  const weak = env.saveData || (env.deviceMemory !== null && env.deviceMemory <= 2) || (env.cores !== null && env.cores <= 2);
  if (weak) return pick("low", "This device is short of memory or cores, or data saving is on.");
  if (ctx.tablet || env.smallTouch) {
    const modest = (env.deviceMemory !== null && env.deviceMemory <= 4) || (env.cores !== null && env.cores <= 4);
    return modest ? pick("low", "Tablet with modest memory or cores.") : pick("balanced", "Tablet default.");
  }
  const strong = (env.cores ?? 0) >= 8 && (env.deviceMemory === null || env.deviceMemory >= 8);
  return strong ? pick("high", "A strong desktop. Cinematic is available by choice.") : pick("balanced", "Standard desktop.");
}

/** Frame interval in milliseconds for a cap, or 0 for uncapped. */
export const frameIntervalMs = (p: Profile): number => (p.frameCap ? 1000 / p.frameCap : 0);

/**
 * Adaptive resolution. `frameMs` is a smoothed frame time. Over budget for a sustained run: lower the render scale a step;
 * comfortably under for a long run: raise it. Returns the new scale, within [profile.minScale, 1].
 */
export type AdaptState = { scale: number; over: number; under: number };
export function adaptScale(s: AdaptState, frameMs: number, p: Profile): AdaptState {
  if (!p.frameCap) return { ...s, scale: 1 };
  const budget = 1000 / p.floorFps;
  const target = 1000 / p.frameCap;
  let { scale, over, under } = s;
  if (frameMs > budget) { over++; under = 0; } else if (frameMs < Math.max(target * 0.6, 3)) { under++; over = 0; } else { over = 0; under = 0; }
  if (over >= 6) { scale = Math.max(p.minScale, scale * 0.88); over = 0; }
  if (under >= 90) { scale = Math.min(1, scale * 1.06); under = 0; }
  return { scale, over, under };
}

/** The pixel ratio to use: the device ratio, capped by the profile, times the adaptive scale. */
export const effectivePixelRatio = (devicePixelRatio: number, p: Profile, scale: number): number => Math.max(0.4, Math.min(devicePixelRatio || 1, p.pixelRatioCap) * scale);

/** Whether the frame loop should be running at all. Hidden or off screen means no scheduled frames. */
export const shouldRun = (v: { documentHidden: boolean; onScreen: boolean; lost: boolean; disposed: boolean }): boolean => !v.documentHidden && v.onScreen && !v.lost && !v.disposed;
