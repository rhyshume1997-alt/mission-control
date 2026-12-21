import * as T from "three";
import { CREW_CLIP_NAMES, type CrewSheetKind } from "@/lib/mission/universe/character";
import { loadAtlasJson, loadOfficePacks } from "@/components/mission/characters/office-pack-loader";

// The AIs' own art for the Universe: the same animation packs the office and the desktop companion draw (v0.2 for Ozo and
// Claude, v0.3 for the rest), packed into one small texture at load so every character in the view is a single draw. Only
// the clips roaming uses are copied: walking and riding (standing) facing right and left, the visit clip and the resting one. A character the packs do
// not animate is simply left out, and the view keeps its plain marker for it.

/** Pixels per frame in the shared sheet (the packs' frames are 256), plus a margin so neighbours never bleed in. */
const CELL = 96;
const PAD = 3;
const STEP = CELL + PAD * 2;
const MAX_FRAMES = 12;

type Frame = { frame: { x: number; y: number; w: number; h: number }; spriteSourceSize: { x: number; y: number; w: number; h: number }; sourceSize: { w: number; h: number } };
type Atlas = { frames: Record<string, Frame>; animations: Record<string, string[]>; meta: { image: string } };

/** One clip in the sheet: each frame's texture rectangle (u, v, width, height) and its rate. */
export type SheetClip = { cells: [number, number, number, number][]; fps: number };
export type CrewSheet = { texture: T.Texture; clips: Map<string, Partial<Record<CrewSheetKind, SheetClip>>> };

function image(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/**
 * Load the sheet for these characters. Resolves to null when nothing could be read (no packs, no browser), so the view
 * keeps its plain markers; a character whose own atlas fails is left out on its own.
 */
export async function loadCrewSheet(ids: readonly string[]): Promise<CrewSheet | null> {
  if (typeof document === "undefined") return null;
  const packs = await loadOfficePacks().catch(() => null);
  if (!packs) return null;
  const wanted: { id: string; atlas: Atlas; img: HTMLImageElement; durations: Record<string, number[]> }[] = [];
  await Promise.all(
    ids.map(async (id) => {
      const pack = packs.office[id as keyof typeof packs.office];
      if (!pack?.drives) return;
      const atlas = await loadAtlasJson<Atlas>(pack.officeAtlasUrl);
      if (!atlas?.frames || !atlas.animations || !atlas.meta?.image || atlas.meta.image.includes("/") || atlas.meta.image.includes("..")) return;
      const img = await image(pack.officeAtlasUrl.replace(/[^/]+$/, atlas.meta.image));
      if (!img) return;
      wanted.push({ id, atlas, img, durations: Object.fromEntries(Object.entries(pack.officeClips).map(([n, c]) => [n, c.durationMs])) });
    }),
  );
  if (!wanted.length) return null;
  wanted.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));

  // Pick each character's clips, then lay every frame out on one grid.
  const plan: { id: string; kind: CrewSheetKind; frames: Frame[]; fps: number; img: HTMLImageElement }[] = [];
  for (const w of wanted) {
    for (const kind of Object.keys(CREW_CLIP_NAMES) as (CrewSheetKind)[]) {
      const name = CREW_CLIP_NAMES[kind].find((n) => w.atlas.animations[n]?.length);
      if (!name) continue;
      let names = w.atlas.animations[name]!;
      if (names.length > MAX_FRAMES) names = names.filter((_, i) => i % Math.ceil(names.length / MAX_FRAMES) === 0);
      const frames = names.map((n) => w.atlas.frames[n]).filter((f): f is Frame => !!f);
      if (!frames.length) continue;
      const ms = w.durations[name];
      const avg = ms?.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 110;
      plan.push({ id: w.id, kind, frames, fps: Math.min(14, Math.max(2, 1000 / avg)), img: w.img });
    }
  }
  const total = plan.reduce((n, c) => n + c.frames.length, 0);
  if (!total) return null;
  const cols = Math.ceil(Math.sqrt(total));
  const rows = Math.ceil(total / cols);
  const canvas = document.createElement("canvas");
  canvas.width = cols * STEP;
  canvas.height = rows * STEP;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingQuality = "high";
  const clips: CrewSheet["clips"] = new Map();
  let k = 0;
  for (const c of plan) {
    const cells: SheetClip["cells"] = [];
    for (const f of c.frames) {
      const x = (k % cols) * STEP + PAD, y = Math.floor(k / cols) * STEP + PAD;
      const s = CELL / Math.max(f.sourceSize.w, f.sourceSize.h);
      ctx.drawImage(c.img, f.frame.x, f.frame.y, f.frame.w, f.frame.h, x + f.spriteSourceSize.x * s, y + f.spriteSourceSize.y * s, f.frame.w * s, f.frame.h * s);
      // Texture space has v up; the canvas has y down.
      cells.push([x / canvas.width, 1 - (y + CELL) / canvas.height, CELL / canvas.width, CELL / canvas.height]);
      k++;
    }
    const entry = clips.get(c.id) ?? {};
    entry[c.kind] = { cells, fps: c.fps };
    clips.set(c.id, entry);
  }
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, clips };
}
