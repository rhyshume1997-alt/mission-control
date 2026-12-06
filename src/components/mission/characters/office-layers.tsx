import { useEffect, useRef } from "react";
import { CHARACTER_BASE, frameAt, resolveVisual, type CharacterManifest } from "@/lib/mission/characters/manifest";
import { cast } from "@/lib/mission/characters/cast";
import type { CharacterStatus } from "@/lib/mission/characters/office-state";
import { visualFor, type World } from "@/lib/mission/characters/office-sim";
import { subscribe } from "./clock";

/**
 * Character layers drawn on a canvas instead of DOM elements, for the renderer comparison (roadmap section 4). Both
 * draw exactly what the DOM sprites draw from the same assets: the idle frame strip, or the still, scaled about the same
 * ground point, flipped by facing, faded when dimmed, with the same soft shadow. Both are driven by the same simulation
 * and the same shared clock as the DOM renderer, so only the drawing differs.
 *
 * Known differences from the DOM renderer, kept so the comparison is fair rather than hidden: furniture stays the SVG
 * layer underneath (a character walking behind a desk is drawn over it), and the one-shot reactions and procedural
 * motions are not drawn.
 */
export type LayerProps = { manifest: CharacterManifest; world: React.RefObject<World | null>; statuses: React.RefObject<CharacterStatus[]>; room: { w: number; h: number }; size: number };

const ANCHOR_Y = 0.953;

type Frame = { src: string; frame: number; frames: number };
/** Which image and which frame a character shows now: a frame strip (idle) or a single still. */
function frameFor(manifest: CharacterManifest, world: World, agentIndex: number, statuses: CharacterStatus[], now: number): Frame & { alpha: number; flip: boolean; depth: number; x: number; y: number; scale: number } {
  const agent = world.agents[agentIndex]!;
  const v = visualFor(agent, statuses.find((s) => s.id === agent.id));
  const visual = resolveVisual(manifest, agent.id, v.state, { reducedMotion: false, preferStrip: true });
  const c = manifest.characters[agent.id]!;
  const base = { alpha: v.dimmed ? 0.45 : 1, flip: agent.facing === "left", depth: v.depth, x: agent.x, y: agent.y, scale: c.scale };
  if (visual.kind === "strip") {
    const a = visual.animation;
    return { ...base, src: a.sheet, frame: frameAt(a, now / Math.max(0.25, cast[agent.id].pace)), frames: a.frames };
  }
  return { ...base, src: visual.src, frame: 0, frames: 1 };
}

const images = new Map<string, HTMLImageElement>();
function image(src: string): HTMLImageElement | null {
  let img = images.get(src);
  if (!img) {
    img = new Image();
    img.decoding = "async";
    img.src = `${CHARACTER_BASE}${src}`;
    images.set(src, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

const layerStyle: React.CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 1001 };

/** Canvas 2D: one canvas, everything redrawn each frame in depth order. */
export function CanvasCharacters({ manifest, world, statuses, room, size }: LayerProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx || room.w === 0) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(room.w * dpr);
    el.height = Math.round(room.h * dpr);
    return subscribe((now) => {
      const w = world.current;
      if (!w) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, room.w, room.h);
      const order = w.agents.map((_, i) => frameFor(manifest, w, i, statuses.current, now)).sort((a, b) => a.depth - b.depth);
      for (const f of order) {
        const bx = (f.x / 100) * room.w - size / 2, by = (f.y / 100) * room.h - size;
        ctx.globalAlpha = 0.22 * f.alpha;
        ctx.fillStyle = "#2a2018";
        ctx.beginPath();
        ctx.ellipse(bx + size / 2, by + size * 0.935, size * 0.215, size * 0.035, 0, 0, Math.PI * 2);
        ctx.fill();
        const img = image(f.src);
        if (!img) continue;
        const fw = img.naturalWidth / f.frames, dw = size * f.scale;
        ctx.globalAlpha = f.alpha;
        ctx.save();
        ctx.translate(bx + size / 2, by + size * ANCHOR_Y);
        if (f.flip) ctx.scale(-1, 1);
        ctx.drawImage(img, f.frame * fw, 0, fw, img.naturalHeight, -dw / 2, -dw * ANCHOR_Y, dw, dw);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    });
  }, [manifest, world, statuses, room.w, room.h, size]);
  return <canvas ref={canvas} style={layerStyle} aria-hidden="true" data-testid="office-layer-canvas" />;
}

/** PixiJS (WebGL): one sprite per character, textures cut from the same sheets, rendered from the shared clock. */
export function PixiCharacters({ manifest, world, statuses, room, size }: LayerProps) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current || room.w === 0) return;
    let stop: (() => void) | null = null;
    let destroyed = false;
    let app: import("pixi.js").Application | null = null;
    void (async () => {
      const PIXI = await import("pixi.js");
      const a = new PIXI.Application();
      await a.init({ width: room.w, height: room.h, backgroundAlpha: 0, antialias: true, autoStart: false, resolution: window.devicePixelRatio || 1, autoDensity: true, sharedTicker: false });
      if (destroyed) { a.destroy(true); return; }
      app = a;
      a.ticker.stop();
      a.canvas.setAttribute("aria-hidden", "true");
      a.canvas.dataset.testid = "office-layer-pixi";
      Object.assign(a.canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%" });
      host.current?.appendChild(a.canvas);
      a.stage.sortableChildren = true;
      const sources = new Map<string, import("pixi.js").TextureSource>();
      const frames = new Map<string, import("pixi.js").Texture>();
      const texture = (src: string, frame: number, count: number) => {
        const img = image(src);
        if (!img) return null;
        let source = sources.get(src);
        if (!source) { source = PIXI.Texture.from(img).source; sources.set(src, source); }
        const key = `${src}#${frame}`;
        let t = frames.get(key);
        if (!t) {
          const fw = img.naturalWidth / count;
          t = new PIXI.Texture({ source, frame: new PIXI.Rectangle(frame * fw, 0, fw, img.naturalHeight) });
          frames.set(key, t);
        }
        return t;
      };
      const actors = new Map<string, { shadow: import("pixi.js").Graphics; sprite: import("pixi.js").Sprite }>();
      stop = subscribe((now) => {
        const w = world.current;
        if (!w) return;
        w.agents.forEach((agent, i) => {
          const f = frameFor(manifest, w, i, statuses.current, now);
          let actor = actors.get(agent.id);
          if (!actor) {
            const shadow = new PIXI.Graphics().ellipse(0, 0, 1, 1).fill({ color: 0x2a2018 });
            const sprite = new PIXI.Sprite();
            sprite.anchor.set(0.5, ANCHOR_Y);
            a.stage.addChild(shadow, sprite);
            actor = { shadow, sprite };
            actors.set(agent.id, actor);
          }
          const bx = (f.x / 100) * room.w - size / 2, by = (f.y / 100) * room.h - size;
          actor.shadow.position.set(bx + size / 2, by + size * 0.935);
          actor.shadow.scale.set(size * 0.215, size * 0.035);
          actor.shadow.alpha = 0.22 * f.alpha;
          actor.shadow.zIndex = f.depth * 10;
          const t = texture(f.src, f.frame, f.frames);
          if (t && actor.sprite.texture !== t) actor.sprite.texture = t;
          if (t) {
            const k = (size * f.scale) / t.frame.height;
            actor.sprite.scale.set(f.flip ? -k : k, k);
          }
          actor.sprite.visible = !!t;
          actor.sprite.position.set(bx + size / 2, by + size * ANCHOR_Y);
          actor.sprite.alpha = f.alpha;
          actor.sprite.zIndex = f.depth * 10 + 1;
        });
        a.render();
      });
    })();
    return () => {
      destroyed = true;
      stop?.();
      app?.destroy(true, { children: true, texture: false });
    };
  }, [manifest, world, statuses, room.w, room.h, size]);
  return <div ref={host} style={layerStyle} />;
}
