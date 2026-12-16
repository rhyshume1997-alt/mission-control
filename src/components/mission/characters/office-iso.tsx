import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Container, Graphics, Sprite, Spritesheet, Text, Texture, TextureSource } from "pixi.js";
import { CHARACTER_BASE, characterIds, frameAt, resolveIsoVisual, resolveVisual, type CharacterId, type CharacterManifest, type CharacterState, type Heading } from "@/lib/mission/characters/manifest";
import { cast } from "@/lib/mission/characters/cast";
import type { CharacterStatus, OfficeSnapshot } from "@/lib/mission/characters/office-state";
import { pieces, positionFor, props as floorProps, type PieceId } from "@/lib/mission/characters/office-layout";
import { callHome, visualFor, type Agent, type World } from "@/lib/mission/characters/office-sim";
import {
  ACTOR_RADIUS, SOFA, actorBox, depthOrder, facingFor, headingToBox, isoHeading, pieceBox, projection, propBox, reachSeat, roomToFloor, separateTags, sofaSeat,
  type Drawable, type FloorBox, type FloorPoint, type Projection, type Tag,
} from "@/lib/mission/characters/office-iso";
import {
  INSPECT_SECONDS, SCREEN_CHECK_SECONDS, advanceCheck, advanceIncident, deskScreen, facingPiece, hasTypingFrames, isChecking, isInspecting, isoPose, noIncidentCheck,
  noScreenCheck, noteIncident, noteReadings, poseLabel, seatPhase, sofaPoses, sysCanCheck,
  type DeskScreen, type IncidentCheck, type IsoPose, type ReadingStamps, type ScreenCheck,
} from "@/lib/mission/characters/office-behaviour";
import {
  DESK_TOP, PACK_REACH, chooseClip, clipMs, floorDeltaToScreen, nextHeading, nextMotion, rearFacing, standUpHold,
  type ClipChoice, type Motion, type PackClip,
} from "@/lib/mission/characters/pack-v02";
import type { OfficePack } from "@/lib/mission/characters/office-pack";
import { loadOfficePacks } from "./office-pack-loader";
import { presenceText } from "./office-profile";
import { useReducedMotion } from "./use-manifest";
import { useLivingOffice, type ActorVisual } from "./use-living-office";
import { useNight, useRoomSize } from "./use-room";
import { subscribe } from "./clock";
import "./office.css";
import "./office-iso.css";

/**
 * The isometric ("2.5D") office: a PROTOTYPE renderer in PixiJS (WebGL), opt-in only (`/office?renderer=iso` or the
 * Character lab's Renderer menu). The DOM office stays the default.
 *
 * What drives it is unchanged: `useLivingOffice` runs the same simulation (`office-sim.ts`: floor grid from the
 * furniture, A* without corner cutting, per-character speed, idle strolls only for idle characters, avoidance) on the
 * same real statuses. This file only projects the simulation's points to isometric screen positions
 * (`office-iso.ts`), sorts furniture and characters by depth, and draws them. What characters visibly do comes from
 * `office-behaviour.ts`, which reads only real records.
 *
 * PROVISIONAL PLACEHOLDER ART: every room and furniture shape below (floor, walls, windows, desks, monitors, chairs,
 * racks, shelves, boards, sofa, table, approvals kiosk, plants) is drawn procedurally as simple isometric boxes in the
 * office's existing palette, as a stand-in. Finished art replaces it later; see public/office/README.md.
 *
 * Characters are drawn as sprites standing on the floor with a soft shadow. Where a character has directional strips
 * (Ozo's provisional draft: walk south-east and north-east, sit down and seated typing north-east), the heading picks
 * the strip and west-facing headings mirror it (`resolveIsoVisual`). Everyone else has one drawn view (front-on, facing
 * right), mirrored for left; Sys walks with his own provisional frames; the rest move as a still, never with a faked
 * step. Ozo sits and types only while a real task of his runs. Once the animation packs load (`office-pack.ts`), every
 * character a pack animates is drawn from its clips instead: pack v0.2 for Ozo and Claude, v0.3 for the six others.
 */

type Props = {
  manifest: CharacterManifest;
  statuses: CharacterStatus[];
  snapshot: OfficeSnapshot | null;
  onOpen: (id: CharacterId) => void;
  label: string;
  walkingEnabled?: boolean;
  timeScale: number;
  /** Sys's sources' reading timestamps (real in the office, a labelled fixture in the lab). */
  readings: ReadingStamps | null;
  /** A genuine Sys incident on record (`sysIncident`), as a key; null when there is none. */
  incident: string | null;
  /** Called when the isometric office cannot start (no WebGL, PixiJS failed), so the page can show the standard office. */
  onFail?: (why: string) => void;
  /** Approvals waiting, for the badge on the approvals station. */
  pendingApprovals: number;
};

// ---------------------------------------------------------------------------------------------------------------------
// Palette: read from the office's own CSS custom properties, so the light and dark themes both apply.
// ---------------------------------------------------------------------------------------------------------------------
const paletteDefaults = {
  wall: "#f3ecdd", wainscot: "#c9d3c3", "wainscot-line": "#b6c2b0", trim: "#a8b5a2", skirting: "#8c6a4b",
  floor: "#d9b98f", "floor-line": "#c7a476", "floor-grain": "#cfae84", "light-pool": "#fff6df",
  "oak-light": "#d8b083", oak: "#b98a5c", "oak-dark": "#8a6240", brass: "#c9a25a",
  sage: "#a8b5a2", "sage-dark": "#8b9a85", forest: "#354b41", terracotta: "#c88870", "terracotta-dark": "#a96d57", "terracotta-soft": "#e3b7a5",
  dusty: "#9cb5c9", "dusty-dark": "#6f8ea7", lavender: "#c2bbd5", ivory: "#fffcf6", paper: "#f8f3e8", line: "#6b6257",
  metal: "#7d8680", bezel: "#39413e", "screen-off": "#2d3633", "screen-line": "#5f6b66",
  rack: "#3b4442", "rack-inner": "#2c3331", "rack-unit": "#434c49", "led-off": "#59625e",
  leaf: "#7d9a72", "leaf-dark": "#5d7a55", rug: "#e3d4c0", "rug-edge": "#c88870", sofa: "#9cb5c9", "sofa-dark": "#84a0b6", "sofa-light": "#b4c8d7",
  "sign-bg": "#354b41", "window-frame": "#f8f3e8", "sky-top": "#b9d4e6", "sky-bottom": "#e6f0f2", "sky-night-top": "#1b2540", "sky-night-bottom": "#34406a",
  "lamp-glow": "#ffe2a8",
} as const;
type PaletteKey = keyof typeof paletteDefaults;
type Palette = Record<PaletteKey, number>;
const hex = (s: string): number | null => (/^#[0-9a-f]{6}$/i.test(s.trim()) ? parseInt(s.trim().slice(1), 16) : null);
function readPalette(el: HTMLElement): Palette {
  const css = getComputedStyle(el);
  return Object.fromEntries(Object.entries(paletteDefaults).map(([k, d]) => [k, hex(css.getPropertyValue(`--${k}`)) ?? hex(d)!])) as Palette;
}
/** A colour scaled towards black (k < 1) or white (k > 1), for the shaded faces of a box. */
function shade(c: number, k: number): number {
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(k <= 1 ? v * k : v + (255 - v) * (k - 1))));
  return (ch(c >> 16) << 16) | (ch((c >> 8) & 255) << 8) | ch(c & 255);
}
const ok = 0x3f9d6b, warn = 0xd08a2c, muted = 0x8a8f8c;
const presenceDot = { live: ok, available: 0x6aa7d8, disconnected: warn, not_connected: muted } as const;

// ---------------------------------------------------------------------------------------------------------------------
// Drawing helpers (placeholder art). Heights are in tiles; a desk top is at 0.78.
// ---------------------------------------------------------------------------------------------------------------------
type Pt = [number, number, number];
type Draw = { g: Graphics; P: Projection; pal: Palette };
const flat = (P: Projection, pts: Pt[]) => pts.flatMap(([u, v, z]) => { const s = P.toScreen({ u, v }, z); return [s.x, s.y]; });
function poly({ g, P }: Draw, pts: Pt[], color: number, alpha = 1) {
  g.poly(flat(P, pts)).fill({ color, alpha });
}
/** An upright box: top, front-left face (towards +v) and front-right face (towards +u), lit from the upper left. */
function box(d: Draw, b: FloorBox, z0: number, z1: number, color: number, o: { top?: number; edge?: boolean } = {}) {
  const { u0, u1, v0, v1 } = b;
  poly(d, [[u0, v1, z0], [u1, v1, z0], [u1, v1, z1], [u0, v1, z1]], shade(color, 0.86));
  poly(d, [[u1, v0, z0], [u1, v1, z0], [u1, v1, z1], [u1, v0, z1]], shade(color, 0.7));
  poly(d, [[u0, v0, z1], [u1, v0, z1], [u1, v1, z1], [u0, v1, z1]], o.top ?? shade(color, 1.08));
  const tall = z1 - z0;
  // Shading that makes a box read as solid (all placeholder): the faces darken towards the floor (light from above),
  // and the vertical corner nearest the viewer is a soft crease between the lit and the shaded face.
  if (z0 === 0 && tall > 0.25) {
    const k = Math.min(0.3, tall * 0.35);
    poly(d, [[u0, v1, 0], [u1, v1, 0], [u1, v1, k], [u0, v1, k]], 0x2a1e12, 0.1);
    poly(d, [[u1, v0, 0], [u1, v1, 0], [u1, v1, k], [u1, v0, k]], 0x2a1e12, 0.12);
  }
  if (o.edge !== false) {
    d.g.poly(flat(d.P, [[u0, v1, z1], [u1, v1, z1], [u1, v0, z1]]), false).stroke({ width: 1, color: shade(color, 1.25), alpha: 0.6 });
    if (tall > 0.2) d.g.poly(flat(d.P, [[u1, v1, z0], [u1, v1, z1]]), false).stroke({ width: 1, color: shade(color, 0.5), alpha: 0.35 });
  }
}
/** A soft contact shadow on the floor under a box: a wide faint layer and a tighter darker one, cast away from the light. */
function floorShadow(d: Draw, b: FloorBox, grow = 0.12) {
  poly(d, [[b.u0 - grow * 0.3, b.v0 - grow * 0.3, 0], [b.u1 + grow * 1.8, b.v0, 0], [b.u1 + grow * 1.8, b.v1 + grow * 1.8, 0], [b.u0, b.v1 + grow * 1.8, 0]], 0x4a341e, 0.06);
  poly(d, [[b.u0 - grow * 0.2, b.v0 - grow * 0.2, 0], [b.u1 + grow * 0.8, b.v0, 0], [b.u1 + grow * 0.8, b.v1 + grow * 0.8, 0], [b.u0, b.v1 + grow * 0.8, 0]], 0x4a341e, 0.12);
}
const inset = (b: FloorBox, k: number): FloorBox => ({ u0: b.u0 + k, u1: b.u1 - k, v0: b.v0 + k, v1: b.v1 - k });

/** A desk: slab top, four legs and a drawer pedestal at the far end from its owner. */
function desk(d: Draw, b: FloorBox, pedestalAtLowU: boolean) {
  const { pal } = d;
  floorShadow(d, b);
  const leg = 0.07;
  for (const [u, v] of [[b.u0, b.v0], [b.u1 - leg, b.v0], [b.u0, b.v1 - leg], [b.u1 - leg, b.v1 - leg]] as const) box(d, { u0: u, u1: u + leg, v0: v, v1: v + leg }, 0, 0.7, pal["oak-dark"], { edge: false });
  const w = Math.min(0.55, (b.u1 - b.u0) * 0.3);
  const ped = pedestalAtLowU ? { ...b, u1: b.u0 + w } : { ...b, u0: b.u1 - w };
  box(d, inset({ ...ped, v1: b.v1 - 0.02 }, 0.03), 0, 0.7, pal.oak, { edge: false });
  box(d, b, 0.7, 0.78, pal.oak, { top: pal["oak-light"] });
}
/** A monitor on a desk facing the viewer (+v). Returns its screen face, where the owner's real state is drawn. */
function monitor(d: Draw, u: number, v: number, w: number, base = 0.78, tall = 0.5): Pt[] {
  const { pal } = d;
  box(d, { u0: u - 0.05, u1: u + 0.05, v0: v - 0.05, v1: v + 0.05 }, base, base + 0.12, pal.metal, { edge: false });
  box(d, { u0: u - w / 2, u1: u + w / 2, v0: v - 0.04, v1: v + 0.04 }, base + 0.1, base + 0.1 + tall, pal.bezel, { edge: false });
  const f = v + 0.04, m = 0.04;
  return [[u - w / 2 + m, f, base + 0.1 + m], [u + w / 2 - m, f, base + 0.1 + m], [u + w / 2 - m, f, base + 0.1 + tall - m], [u - w / 2 + m, f, base + 0.1 + tall - m]];
}
/**
 * An office chair: shadow, pedestal and seat, and a backrest on `back`'s side (-v by default). With `back: "none"` the
 * backrest is left for a separate drawing (`chairBack`), so it can be depth sorted on its own, in front of the sitter.
 */
function chair(d: Draw, f: FloorPoint, color: number, back: "-v" | "none" = "-v") {
  const { pal } = d;
  const s = 0.2;
  poly(d, [[f.u - s, f.v - s, 0], [f.u + s + 0.05, f.v - s, 0], [f.u + s + 0.05, f.v + s + 0.05, 0], [f.u - s, f.v + s + 0.05, 0]], 0x4a341e, 0.12);
  box(d, { u0: f.u - 0.03, u1: f.u + 0.03, v0: f.v - 0.03, v1: f.v + 0.03 }, 0, 0.3, pal.metal, { edge: false });
  box(d, { u0: f.u - s, u1: f.u + s, v0: f.v - s, v1: f.v + s }, 0.3, 0.4, color);
  if (back === "-v") box(d, { u0: f.u - s, u1: f.u + s, v0: f.v - s, v1: f.v - s + 0.07 }, 0.4, 0.82, color);
}
/** The backrest of a chair whose sitter faces away from the viewer (north-west: towards -u; north-east: towards -v). */
function chairBack(d: Draw, b: FloorBox, color: number) {
  box(d, b, 0.4, 0.82, color);
}
/** Where a chair's backrest stands behind a rear-facing sitter at `f`: just beyond the sitter's own floor box. */
function chairBackBox(f: FloorPoint, facing: "NE" | "NW"): FloorBox {
  const s = 0.2, r = ACTOR_RADIUS, t = 0.07;
  return facing === "NW" ? { u0: f.u + r, u1: f.u + r + t, v0: f.v - s, v1: f.v + s } : { u0: f.u - s, u1: f.u + s, v0: f.v + r, v1: f.v + r + t };
}
function plant(d: Draw, f: FloorPoint, size = 1) {
  const { g, P, pal } = d;
  const r = 0.16 * size;
  box(d, { u0: f.u - r, u1: f.u + r, v0: f.v - r, v1: f.v + r }, 0, 0.32 * size, pal.terracotta);
  const top = P.toScreen(f, 0.32 * size);
  const k = P.tile * size;
  g.ellipse(top.x, top.y - k * 0.2, k * 0.2, k * 0.2).fill({ color: pal["leaf-dark"] });
  g.ellipse(top.x - k * 0.08, top.y - k * 0.3, k * 0.14, k * 0.16).fill({ color: pal.leaf });
  g.ellipse(top.x + k * 0.09, top.y - k * 0.26, k * 0.12, k * 0.13).fill({ color: pal.leaf });
}
/** The drinks cooler against the back wall: a cabinet and a water bottle on top. */
function cooler(d: Draw, b: FloorBox) {
  const { pal } = d;
  box(d, b, 0, 0.62, pal.ivory);
  const cu = (b.u0 + b.u1) / 2, cv = (b.v0 + b.v1) / 2, r = Math.min(b.u1 - b.u0, b.v1 - b.v0) * 0.3;
  box(d, { u0: cu - r, u1: cu + r, v0: cv - r, v1: cv + r }, 0.62, 0.95, pal.dusty, { edge: false });
  box(d, { u0: b.u0 + 0.04, u1: b.u1 - 0.04, v0: b.v1 - 0.02, v1: b.v1 }, 0.36, 0.42, pal.metal, { edge: false });
}
function books(d: Draw, b: FloorBox) {
  const { pal } = d;
  box(d, b, 0, 1.9, pal["oak-dark"]);
  const colours = [pal.terracotta, pal.dusty, pal.sage, pal.lavender, pal.brass, pal["terracotta-soft"]];
  for (let shelf = 0; shelf < 4; shelf++) {
    const z = 0.15 + shelf * 0.44;
    const n = 7;
    for (let i = 0; i < n; i++) {
      const u0 = b.u0 + 0.05 + ((b.u1 - b.u0 - 0.1) * i) / n, u1 = u0 + (b.u1 - b.u0 - 0.1) / n - 0.015;
      poly(d, [[u0, b.v1 + 0.001, z], [u1, b.v1 + 0.001, z], [u1, b.v1 + 0.001, z + 0.3 + ((i * 7) % 3) * 0.03], [u0, b.v1 + 0.001, z + 0.3 + ((i * 7) % 3) * 0.03]], colours[(i + shelf) % colours.length]!);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The scene description: furniture per piece, with where its screens are. Built once per size and theme.
// ---------------------------------------------------------------------------------------------------------------------
type Screen = { owner: CharacterId | null; face: Pt[]; label: boolean };
type BuiltPiece = { id: string; box: FloorBox; container: Container; owner: CharacterId | null };

/** Draws one piece's furniture (placeholder art) and returns its screen faces for the live overlay. */
function drawPiece(d: Draw, id: PieceId, b: FloorBox, ownerOnHighU: boolean, leds: { at: Pt }[]): Screen[] {
  const { pal } = d;
  const mid = (b.u0 + b.u1) / 2, back = b.v0 + 0.18;
  const near = (k: number) => (ownerOnHighU ? b.u1 - k : b.u0 + k); // a point along the desk, measured from the owner's end
  const owner = id as CharacterId;
  switch (id) {
    case "lounge": {
      floorShadow(d, b, 0.15);
      // The seat height, backrest depth and arm width are shared with `sofaSeat`, which seats resting characters on it.
      box(d, { ...b, v0: b.v0 + SOFA.back }, 0, SOFA.seat, pal.sofa, { top: pal["sofa-light"] });
      box(d, { ...b, v1: b.v0 + SOFA.back }, 0, 0.82, pal["sofa-dark"], { top: pal.sofa });
      box(d, { ...b, u1: b.u0 + SOFA.arm }, 0, 0.5, pal["sofa-dark"], { top: pal.sofa });
      box(d, { ...b, u0: b.u1 - SOFA.arm }, 0, 0.5, pal["sofa-dark"], { top: pal.sofa });
      for (let i = 0; i < 3; i++) {
        const u = b.u0 + 0.3 + ((b.u1 - b.u0 - 0.6) * (i + 0.5)) / 3;
        box(d, { u0: u - 0.2, u1: u + 0.2, v0: b.v0 + SOFA.back, v1: b.v0 + SOFA.back + 0.08 }, SOFA.seat, 0.62, [pal["terracotta-soft"], pal.lavender, pal.sage][i]!);
      }
      return [];
    }
    case "collab": {
      floorShadow(d, b, 0.15);
      const leg = 0.08;
      for (const u of [b.u0 + 0.2, b.u1 - 0.2 - leg]) box(d, { u0: u, u1: u + leg, v0: (b.v0 + b.v1) / 2 - leg / 2, v1: (b.v0 + b.v1) / 2 + leg / 2 }, 0, 0.7, pal["oak-dark"], { edge: false });
      box(d, b, 0.7, 0.78, pal.oak, { top: pal["oak-light"] });
      box(d, { u0: mid - 0.3, u1: mid + 0.1, v0: back, v1: back + 0.2 }, 0.78, 0.8, pal.paper, { edge: false });
      box(d, { u0: mid + 0.4, u1: mid + 0.52, v0: back, v1: back + 0.12 }, 0.78, 0.92, pal.ivory, { edge: false });
      return [];
    }
    case "approvals": {
      // A counter across the station's whole floor rectangle, with its terminal at the end where the queue starts
      // (low u, beside the first place in line), so whoever waits there is visibly at the station.
      floorShadow(d, b, 0.12);
      const k = { u0: b.u0 + 0.06, u1: b.u1 - 0.06, v0: b.v0 + 0.08, v1: b.v1 - 0.04 };
      box(d, k, 0, 0.95, pal.sage, { top: pal["sage-dark"] });
      box(d, { ...k, u0: k.u0 - 0.04, u1: k.u1 + 0.04, v1: k.v1 + 0.03 }, 0.95, 1.02, pal.forest);
      box(d, { u0: k.u1 - 0.7, u1: k.u1 - 0.2, v0: k.v0 + 0.1, v1: k.v0 + 0.4 }, 1.02, 1.08, pal.paper, { edge: false }); // a tray of papers
      const face = monitor(d, k.u0 + 0.45, (k.v0 + k.v1) / 2, 0.55, 1.02, 0.4);
      return [{ owner: null, face, label: false }];
    }
    case "qwen": {
      // Server racks; their lights blink only while the shared GPU lease says inference is running.
      const n = 3, w = (b.u1 - b.u0) / n;
      floorShadow(d, b);
      const out: Screen[] = [];
      for (let i = 0; i < n; i++) {
        const r = { u0: b.u0 + i * w + 0.03, u1: b.u0 + (i + 1) * w - 0.03, v0: b.v0, v1: b.v1 };
        box(d, r, 0, 1.85, pal.rack);
        for (let row = 0; row < 7; row++) {
          const z = 0.2 + row * 0.22;
          poly(d, [[r.u0 + 0.05, r.v1 + 0.002, z], [r.u1 - 0.05, r.v1 + 0.002, z], [r.u1 - 0.05, r.v1 + 0.002, z + 0.14], [r.u0 + 0.05, r.v1 + 0.002, z + 0.14]], pal["rack-unit"]);
          for (let l = 0; l < 3; l++) leds.push({ at: [r.u0 + 0.1 + l * 0.08, r.v1 + 0.003, z + 0.07] });
        }
        if (i === 1) out.push({ owner, face: [[r.u0 + 0.06, r.v1 + 0.004, 1.66], [r.u1 - 0.06, r.v1 + 0.004, 1.66], [r.u1 - 0.06, r.v1 + 0.004, 1.8], [r.u0 + 0.06, r.v1 + 0.004, 1.8]], label: true });
      }
      return out;
    }
    case "ozo": {
      floorShadow(d, b);
      box(d, inset(b, 0.02), 0, 0.62, pal.oak, { top: pal["oak-light"] });
      const face = monitor(d, mid, back + 0.05, Math.min(0.9, (b.u1 - b.u0) * 0.5), 0.62, 0.42);
      return [{ owner, face, label: true }];
    }
    default: break;
  }
  // Workstations: a desk, its screens near the owner's end, and something of the owner's own.
  const out: Screen[] = [];
  if (id === "chatgpt") {
    // Planning board standing behind the desk.
    const ub = { u0: ownerOnHighU ? b.u0 + 0.1 : mid - 0.2, u1: ownerOnHighU ? mid + 0.2 : b.u1 - 0.1, v0: b.v0 - 0.12, v1: b.v0 - 0.06 };
    box(d, ub, 0.9, 1.95, pal.ivory);
    const notes = [pal.sage, pal.lavender, pal.dusty, pal["terracotta-soft"], pal.sage, pal.lavender];
    notes.forEach((c, i) => {
      const u = ub.u0 + 0.1 + (i % 3) * ((ub.u1 - ub.u0 - 0.2) / 3), z = 1.15 + Math.floor(i / 3) * 0.4;
      poly(d, [[u, ub.v1 + 0.002, z], [u + 0.22, ub.v1 + 0.002, z], [u + 0.22, ub.v1 + 0.002, z + 0.26], [u, ub.v1 + 0.002, z + 0.26]], c);
    });
  }
  if (id === "gemini") books(d, { u0: ownerOnHighU ? b.u0 : b.u1 - 0.7, u1: ownerOnHighU ? b.u0 + 0.7 : b.u1, v0: b.v0, v1: b.v0 + 0.35 });
  const deskBox = id === "gemini" ? (ownerOnHighU ? { ...b, u0: b.u0 + 0.75 } : { ...b, u1: b.u1 - 0.75 }) : b;
  desk(d, deskBox, ownerOnHighU);
  const screens = id === "claude" ? 2 : id === "grok" || id === "sys" ? 3 : 1;
  const sw = id === "sys" || id === "grok" ? 0.5 : 0.72;
  // The owner stands beside the desk's near end, in front of it on screen, so the screen nearest that end is often
  // hidden behind them. The state is written on a screen further along (the middle of three, the second of two), and a
  // single screen stands in the middle of the desk.
  for (let i = 0; i < screens; i++) {
    const at = screens === 1 ? (deskBox.u0 + deskBox.u1) / 2 : near(0.45 + i * (sw + 0.06));
    const face = monitor(d, at, back + 0.04, sw, 0.78, id === "sys" || id === "grok" ? 0.4 : 0.48);
    out.push({ owner, face, label: i === Math.floor(screens / 2) });
  }
  const far = ownerOnHighU ? deskBox.u0 + 0.4 : deskBox.u1 - 0.4;
  if (id === "claude") box(d, { u0: far - 0.22, u1: far + 0.22, v0: back, v1: back + 0.2 }, 0.78, 0.92, pal.terracotta);
  if (id === "meta") {
    // An easel with a canvas, beside the desk.
    const u = far;
    box(d, { u0: u - 0.03, u1: u + 0.03, v0: back - 0.1, v1: back - 0.04 }, 0.78, 1.5, pal["oak-dark"], { edge: false });
    poly(d, [[u - 0.32, back - 0.03, 1.0], [u + 0.32, back - 0.03, 1.0], [u + 0.32, back - 0.03, 1.55], [u - 0.32, back - 0.03, 1.55]], pal.paper);
    poly(d, [[u - 0.2, back - 0.02, 1.1], [u + 0.05, back - 0.02, 1.1], [u + 0.05, back - 0.02, 1.35], [u - 0.2, back - 0.02, 1.35]], pal.lavender);
    poly(d, [[u + 0.02, back - 0.02, 1.2], [u + 0.25, back - 0.02, 1.2], [u + 0.25, back - 0.02, 1.48], [u + 0.02, back - 0.02, 1.48]], pal["terracotta-soft"]);
  }
  if (id === "sys" || id === "grok") box(d, { u0: far - 0.2, u1: far + 0.2, v0: back, v1: back + 0.25 }, 0.78, 0.83, pal.bezel); // a console tray
  return out;
}

/** The floor, walls, windows and sign (placeholder art). */
function drawShell(d: Draw, night: boolean, PIXI: typeof import("pixi.js")): Container[] {
  const { g, P, pal } = d;
  const { across, deep } = { across: 16, deep: 7 };
  const H = 2.4;
  // Walls: the back wall along v = 0 and the side wall along u = 0, with wainscot, trim and skirting.
  poly(d, [[0, 0, 0], [across, 0, 0], [across, 0, H], [0, 0, H]], pal.wall);
  poly(d, [[0, 0, 0], [0, deep, 0], [0, deep, H], [0, 0, H]], shade(pal.wall, 0.9));
  // Walls fade slightly darker towards the ceiling edge and the corner, so they do not read as flat cards.
  poly(d, [[0, 0, 1.6], [across, 0, 1.6], [across, 0, H], [0, 0, H]], 0x6b5a45, 0.05);
  poly(d, [[0, 0, 1.6], [0, deep, 1.6], [0, deep, H], [0, 0, H]], 0x6b5a45, 0.06);
  poly(d, [[0, 0, 0], [0.5, 0, 0], [0.5, 0, H], [0, 0, H]], 0x6b5a45, 0.05);
  poly(d, [[0, 0, 0], [across, 0, 0], [across, 0, 0.85], [0, 0, 0.85]], pal.wainscot);
  poly(d, [[0, 0, 0], [0, deep, 0], [0, deep, 0.85], [0, 0, 0.85]], shade(pal.wainscot, 0.9));
  for (let u = 0.5; u < across; u += 0.5) poly(d, [[u, 0, 0.08], [u + 0.03, 0, 0.08], [u + 0.03, 0, 0.8], [u, 0, 0.8]], pal["wainscot-line"]);
  for (let v = 0.5; v < deep; v += 0.5) poly(d, [[0, v, 0.08], [0, v + 0.03, 0.08], [0, v + 0.03, 0.8], [0, v, 0.8]], shade(pal["wainscot-line"], 0.9));
  poly(d, [[0, 0, 0.85], [across, 0, 0.85], [across, 0, 0.92], [0, 0, 0.92]], pal.trim);
  poly(d, [[0, 0, 0.85], [0, deep, 0.85], [0, deep, 0.92], [0, 0, 0.92]], shade(pal.trim, 0.9));
  poly(d, [[0, 0, 0], [across, 0, 0], [across, 0, 0.08], [0, 0, 0.08]], pal.skirting);
  poly(d, [[0, 0, 0], [0, deep, 0], [0, deep, 0.08], [0, 0, 0.08]], shade(pal.skirting, 0.9));
  // Wall tops, so the walls read as solid.
  poly(d, [[-0.12, -0.12, H], [across, -0.12, H], [across, 0, H], [0, 0, H]], shade(pal.trim, 0.8));
  poly(d, [[-0.12, -0.12, H], [0, 0, H], [0, deep, H], [-0.12, deep, H]], shade(pal.trim, 0.7));
  // Windows on the back wall.
  for (const u0 of [1.6, 11.8]) {
    const u1 = u0 + 2.4;
    poly(d, [[u0 - 0.08, 0, 1.08], [u1 + 0.08, 0, 1.08], [u1 + 0.08, 0, 2.12], [u0 - 0.08, 0, 2.12]], pal["window-frame"]);
    poly(d, [[u0, 0, 1.6], [u1, 0, 1.6], [u1, 0, 2.04], [u0, 0, 2.04]], night ? pal["sky-night-top"] : pal["sky-top"]);
    poly(d, [[u0, 0, 1.16], [u1, 0, 1.16], [u1, 0, 1.6], [u0, 0, 1.6]], night ? pal["sky-night-bottom"] : pal["sky-bottom"]);
    poly(d, [[(u0 + u1) / 2 - 0.03, 0, 1.16], [(u0 + u1) / 2 + 0.03, 0, 1.16], [(u0 + u1) / 2 + 0.03, 0, 2.04], [(u0 + u1) / 2 - 0.03, 0, 2.04]], pal["window-frame"]);
    poly(d, [[u0 - 0.15, 0.08, 1.04], [u1 + 0.15, 0.08, 1.04], [u1 + 0.15, 0, 1.1], [u0 - 0.15, 0, 1.1]], pal.trim);
  }
  // A framed picture on the side wall.
  poly(d, [[0.001, 2.2, 1.25], [0.001, 3.6, 1.25], [0.001, 3.6, 2.0], [0.001, 2.2, 2.0]], pal["oak-dark"]);
  poly(d, [[0.002, 2.3, 1.33], [0.002, 3.5, 1.33], [0.002, 3.5, 1.92], [0.002, 2.3, 1.92]], pal.sage);
  poly(d, [[0.003, 2.3, 1.33], [0.003, 2.8, 1.62], [0.003, 3.1, 1.48], [0.003, 3.5, 1.7], [0.003, 3.5, 1.33]], pal.forest, 0.85);
  // Floor tiles, light pools from the windows and the lounge rug.
  for (let u = 0; u < across; u++) for (let v = 0; v < deep; v++) poly(d, [[u, v, 0], [u + 1, v, 0], [u + 1, v + 1, 0], [u, v + 1, 0]], (u + v) % 2 ? pal.floor : pal["floor-grain"]);
  for (let u = 0; u <= across; u++) g.poly(flat(P, [[u, 0, 0], [u, deep, 0]]), false).stroke({ width: 1, color: pal["floor-line"], alpha: 0.7 });
  for (let v = 0; v <= deep; v++) g.poly(flat(P, [[0, v, 0], [across, v, 0]]), false).stroke({ width: 1, color: pal["floor-line"], alpha: 0.7 });
  // Soft shade where the floor meets the walls (light does not reach the corners), in fading bands.
  [0.11, 0.075, 0.045, 0.02].forEach((alpha, i) => {
    const w = 0.12 * (i + 1);
    poly(d, [[0, 0, 0], [across, 0, 0], [across, w, 0], [w, w, 0]], 0x4a341e, alpha);
    poly(d, [[0, 0, 0], [w, w, 0], [w, deep, 0], [0, deep, 0]], 0x4a341e, alpha);
  });
  // Daylight from the windows: a pool that fades with distance (three layers), not one flat patch.
  if (!night) for (const u0 of [1.6, 11.8]) {
    poly(d, [[u0 - 0.2, 0, 0], [u0 + 2.6, 0, 0], [u0 + 3.9, 2.8, 0], [u0 + 0.8, 2.8, 0]], pal["light-pool"], 0.1);
    poly(d, [[u0, 0, 0], [u0 + 2.4, 0, 0], [u0 + 3.4, 2.2, 0], [u0 + 1.0, 2.2, 0]], pal["light-pool"], 0.16);
    poly(d, [[u0 + 0.2, 0, 0], [u0 + 2.2, 0, 0], [u0 + 2.9, 1.4, 0], [u0 + 1.1, 1.4, 0]], pal["light-pool"], 0.14);
  }
  // The floor as a slab: its cut edges along the two open sides, so the room reads as a solid model.
  const slab = 0.2;
  poly(d, [[0, deep, 0], [across, deep, 0], [across, deep, -slab], [0, deep, -slab]], shade(pal["oak-dark"], 0.95));
  poly(d, [[across, 0, 0], [across, deep, 0], [across, deep, -slab], [across, 0, -slab]], shade(pal["oak-dark"], 0.78));
  g.poly(flat(P, [[0, deep, 0], [across, deep, 0], [across, 0, 0]]), false).stroke({ width: 1.5, color: shade(pal.floor, 1.2), alpha: 0.8 });
  poly(d, [[5.2, 3.5, 0], [10.8, 3.5, 0], [10.8, 5.5, 0], [5.2, 5.5, 0]], pal["rug-edge"]);
  poly(d, [[5.35, 3.6, 0], [10.65, 3.6, 0], [10.65, 5.4, 0], [5.35, 5.4, 0]], pal.rug);
  // The sign, lying on the back wall's plane.
  poly(d, [[5.5, 0.001, 1.7], [10.5, 0.001, 1.7], [10.5, 0.001, 2.14], [5.5, 0.001, 2.14]], pal["sign-bg"]);
  const text = new PIXI.Text({ text: "MISSION CONTROL HQ", style: { fontFamily: "IBM Plex Sans, system-ui, sans-serif", fontWeight: "700", fontSize: Math.max(7, P.tile * 0.13), fill: 0xf5f1e8, letterSpacing: Math.max(1, P.tile * 0.015) } });
  text.anchor.set(0.5);
  const at = P.toScreen({ u: 8, v: 0 }, 1.92);
  text.position.set(at.x, at.y);
  text.skew.set(0, Math.atan2(1, 2));
  return [text];
}

// ---------------------------------------------------------------------------------------------------------------------
// Character textures, cut from the same sheets the DOM office uses.
// ---------------------------------------------------------------------------------------------------------------------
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

type Actor = {
  shadow: Graphics; sprite: Sprite; tag: Container; tagText: Text; tagBg: Graphics; tagValue: string; tagW: number; tagH: number;
  flip: boolean; heading: Heading; last: { x: number; y: number } | null; pose: IsoPose | null;
  /** Whether it is seated at its desk, and when that last changed (clock ms), for sitting down and standing up. */
  seated: boolean; seatChangedAt: number;
  /** Animation pack v0.2: the clip being played, when it last moved (clock ms), and where the walking heading was
   * last measured from (the heading changes only after a short distance, with hysteresis). */
  motion: Motion | null; movedAt: number; headingFrom: FloorPoint | null; walkHeading: Heading | null;
};
/** Pack v0.2 frames are 256 px with the ground point at (128, 244). */
const PACK_ANCHOR_Y = 244 / 256;
/** How far (in floor tiles) a character moves before its walking heading is measured again. */
const HEADING_STEP = 0.15;
/** A character counts as moving for this long (ms) after its position last changed, so a walk does not flicker to a
 * stand between two simulation steps. */
const MOVING_GRACE_MS = 160;
const ANCHOR_Y = 0.953;
const seatedPoses = new Set<IsoPose>(["seated", "seated-typing", "idle-doze"]);
/** Seated: the share of the picture kept (head to hips), and the chair's seat height in tiles. */
const SEATED_CROP = 0.7;
const SEAT_HEIGHT = 0.4;

export default function IsoOffice({ manifest, statuses, snapshot, onOpen, label, timeScale, walkingEnabled, readings, incident, pendingApprovals, onFail }: Props) {
  const reducedMotion = useReducedMotion();
  const roomRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const room = useRoomSize(roomRef);
  const { night } = useNight();
  const proj = useMemo(() => (room.w > 0 ? projection(room.w, room.h) : null), [room.w, room.h]);
  const actorSize = proj ? Math.round(proj.tile * 1.15) : 0;
  const project = useCallback((p: { x: number; y: number }) => (proj ? proj.toScreen(roomToFloor(p)) : { x: 0, y: 0 }), [proj]);
  const { visuals, register, world, statuses: live } = useLivingOffice(statuses, { room, size: actorSize, project }, reducedMotion, timeScale, walkingEnabled);

  // Live inputs read by the render loop without rebuilding the scene.
  const inputs = useRef({ pendingApprovals, inferenceBusy: !!snapshot?.inferenceBusy, onOpen, timeScale });
  inputs.current = { pendingApprovals, inferenceBusy: !!snapshot?.inferenceBusy, onOpen, timeScale };
  const buttons = useRef(new Map<CharacterId, HTMLElement>());
  const registerButton = useCallback((id: CharacterId, el: HTMLElement | null) => {
    if (el) buttons.current.set(id, el); else buttons.current.delete(id);
    register(id, el);
  }, [register]);

  // Sys and his screens: a new reading (its own timestamp changed) sends him to his desk to look for a few seconds.
  const check = useRef<ScreenCheck>(noScreenCheck);
  const simNow = useCallback(() => (!walkingEnabled || reducedMotion || !world.current ? performance.now() / 1000 : world.current.time), [walkingEnabled, reducedMotion, world]);
  useEffect(() => {
    const sys = live.current.find((s) => s.id === "sys");
    const eligible = sysCanCheck(sys);
    const r = noteReadings(check.current, readings, eligible);
    check.current = r.check;
    if (r.started && world.current) callHome(world.current, "sys", SCREEN_CHECK_SECONDS + 1);
  }, [readings, live, world]);
  // A genuine security incident on record: Sys goes to his desk and inspects it, once per incident.
  const inspect = useRef<IncidentCheck>(noIncidentCheck);
  useEffect(() => {
    const r = noteIncident(inspect.current, incident, sysCanCheck(live.current.find((s) => s.id === "sys")));
    inspect.current = r.check;
    if (r.started && world.current) callHome(world.current, "sys", INSPECT_SECONDS + 1);
  }, [incident, live, world]);
  const failed = useRef(onFail);
  failed.current = onFail;

  useEffect(() => {
    const host = hostRef.current, roomEl = roomRef.current;
    if (!host || !roomEl || !proj) return;
    let destroyed = false;
    let stop: (() => void) | null = null;
    let app: import("pixi.js").Application | null = null;
    void (async () => {
      let PIXI: typeof import("pixi.js");
      let a: import("pixi.js").Application;
      try {
        PIXI = await import("pixi.js");
        a = new PIXI.Application();
        await a.init({ width: room.w, height: room.h, backgroundAlpha: 0, antialias: true, autoStart: false, sharedTicker: false, resolution: window.devicePixelRatio || 1, autoDensity: true, preference: "webgl" });
      } catch (e) {
        // No WebGL, or PixiJS could not start: the page falls back to the standard office.
        if (!destroyed) failed.current?.(e instanceof Error ? e.message : String(e));
        return;
      }
      if (destroyed) { a.destroy(true); return; }
      app = a;
      a.ticker.stop();
      a.canvas.setAttribute("aria-hidden", "true");
      a.canvas.dataset.testid = "office-layer-iso";
      Object.assign(a.canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%" });
      host.appendChild(a.canvas);
      const pal = readPalette(roomEl);
      const P = proj;

      // Layers, back to front: shell, floor shadows, furniture and characters (depth sorted together), labels.
      const shellG = new PIXI.Graphics();
      const shellExtras = drawShell({ g: shellG, P, pal }, night, PIXI);
      const shell = new PIXI.Container();
      shell.addChild(shellG, ...shellExtras);
      const shadows = new PIXI.Container();
      const scene = new PIXI.Container();
      scene.sortableChildren = true;
      const labels = new PIXI.Container();
      a.stage.addChild(shell, shadows, scene, labels);

      // Furniture.
      const accentOf = (id: CharacterId) => parseInt(manifest.characters[id]!.colour.slice(1), 16);
      const built: BuiltPiece[] = [];
      const screens: Screen[] = [];
      const leds: { at: Pt }[] = [];
      for (const piece of pieces) {
        const b = pieceBox(piece);
        const c = new PIXI.Container();
        const g = new PIXI.Graphics();
        const ownerOnHighU = piece.at.x < 50;
        screens.push(...drawPiece({ g, P, pal }, piece.id, b, ownerOnHighU, leds));
        c.addChild(g);
        if (piece.owner) {
          const owner = piece.owner;
          c.eventMode = "static";
          c.cursor = "pointer";
          c.on("pointertap", () => inputs.current.onOpen(owner));
        }
        scene.addChild(c);
        built.push({ id: piece.id, box: b, container: c, owner: piece.owner ?? null });
      }
      // Chairs at each workstation, where its owner sits; and two plants by the back corners.
      // `pack`: drawn only while that character is drawn from pack v0.2 (true) or only while it is not (false).
      const extras: { id: string; box: FloorBox; container: Container; pack?: { id: CharacterId; on: boolean } }[] = [];
      const addExtra = (id: string, f: FloorPoint, drawFn: (d: Draw) => void, r = 0.22, o: { box?: FloorBox; pack?: { id: CharacterId; on: boolean } } = {}) => {
        const c = new PIXI.Container(), g = new PIXI.Graphics();
        drawFn({ g, P, pal });
        c.addChild(g);
        scene.addChild(c);
        extras.push({ id, box: o.box ?? { u0: f.u - r, u1: f.u + r, v0: f.v - r, v1: f.v + r }, container: c, pack: o.pack });
      };
      // Pack sitters (rear-facing) sit where their measured hands reach the desk (`reachSeat`), so their chair is
      // there: the seat under them, and the backrest on its own, sorted in front of them.
      const packSeats = new Map<CharacterId, { station: FloorPoint; seat: FloorPoint; facing: "NE" | "NW" }>();
      for (const piece of pieces) {
        if (!piece.owner) continue;
        const status = { id: piece.owner, place: "station" } as CharacterStatus;
        const f = roomToFloor(positionFor(status, [status]));
        const hand = PACK_REACH[piece.owner];
        const ch = manifest.characters[piece.owner];
        if (hand && ch) {
          const deskBox = pieceBox(piece);
          const facing = rearFacing(headingToBox(f, deskBox));
          const seat = reachSeat({ seat: f, desk: deskBox, facing, hand, frame: 256, ground: [128, 244], height: 1.15 * ch.scale, deskTop: DESK_TOP });
          packSeats.set(piece.owner, { station: f, seat, facing });
          const pack = { id: piece.owner, on: true };
          addExtra(`chair-${piece.owner}-pack`, seat, (d) => chair(d, seat, pal.sage, "none"), 0.17, { pack });
          const backBox = chairBackBox(seat, facing);
          addExtra(`chair-back-${piece.owner}-pack`, seat, (d) => chairBack(d, backBox, pal.sage), 0, { box: backBox, pack });
          addExtra(`chair-${piece.owner}`, f, (d) => chair(d, f, pal.sage), 0.22, { pack: { id: piece.owner, on: false } });
        } else addExtra(`chair-${piece.owner}`, f, (d) => chair(d, f, pal.sage));
      }
      // Plants and the drinks cooler stand on exactly the cells the simulation keeps clear of walkers (office-layout.ts `props`).
      for (const prop of floorProps) {
        const b = propBox(prop), f = { u: (b.u0 + b.u1) / 2, v: (b.v0 + b.v1) / 2 };
        if (prop.id === "drinks") addExtra(prop.id, f, (d) => cooler(d, { u0: f.u - 0.16, u1: f.u + 0.16, v0: f.v - 0.14, v1: f.v + 0.14 }), 0, { box: b });
        else addExtra(prop.id, f, (d) => plant(d, f, prop.id === "plant-left" ? 1.05 : 1.2), 0, { box: b });
      }

      // Live overlays on the furniture: screens, desk glow, rack lights, approvals badge.
      const ledG = new PIXI.Graphics();
      const screenTexts = new Map<Screen, Text>();
      const screenRects: Omit<Tag, "id">[] = [];
      for (const s of screens) {
        if (!s.label || !s.owner) continue;
        const t = new PIXI.Text({ text: "", style: { fontFamily: "IBM Plex Sans, system-ui, sans-serif", fontWeight: "600", fontSize: Math.max(7, P.tile * 0.085), fill: 0xffffff } });
        t.anchor.set(0.5);
        const a0 = P.toScreen({ u: s.face[0]![0], v: s.face[0]![1] }, s.face[0]![2]), a2 = P.toScreen({ u: s.face[2]![0], v: s.face[2]![1] }, s.face[2]![2]);
        t.position.set((a0.x + a2.x) / 2, (a0.y + a2.y) / 2);
        t.skew.set(0, Math.atan2(1, 2));
        screenTexts.set(s, t);
        // Where the screen's writing is, so name tags keep clear of it.
        const corners = s.face.map(([u, v, z]) => P.toScreen({ u, v }, z));
        const xs = corners.map((c) => c.x), ys = corners.map((c) => c.y);
        screenRects.push({ x: (Math.min(...xs) + Math.max(...xs)) / 2, y: Math.max(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) });
      }
      // Each screen's overlay belongs to its piece's container, so it is depth sorted with the desk.
      const pieceOf = (s: Screen) => built.find((p) => p.owner === s.owner) ?? built.find((p) => p.id === "approvals")!;
      const perPiece = new Map<BuiltPiece, Graphics>();
      for (const p of built) { const g = new PIXI.Graphics(); p.container.addChild(g); perPiece.set(p, g); }
      for (const [s, t] of screenTexts) pieceOf(s).container.addChild(t);
      const qwen = built.find((p) => p.id === "qwen")!;
      qwen.container.addChild(ledG);
      const approvals = built.find((p) => p.id === "approvals")!;
      const lounge = built.find((p) => p.id === "lounge")!;
      const badge = new PIXI.Container();
      const badgeG = new PIXI.Graphics();
      const badgeT = new PIXI.Text({ text: "", style: { fontFamily: "IBM Plex Sans, system-ui, sans-serif", fontWeight: "700", fontSize: Math.max(9, P.tile * 0.14), fill: 0xffffff } });
      badgeT.anchor.set(0.5);
      badge.addChild(badgeG, badgeT);
      // On the top corner of the station's terminal (see drawPiece), not floating above it over whoever stands behind.
      const badgeAt = P.toScreen({ u: approvals.box.u0 + 0.06 + 0.45 + 0.24, v: (approvals.box.v0 + approvals.box.v1) / 2 + 0.06 }, 1.46);
      badge.position.set(badgeAt.x, badgeAt.y);
      labels.addChild(badge);

      // Characters.
      const actors = new Map<CharacterId, Actor>();
      const sources = new Map<string, TextureSource>();
      const frames = new Map<string, Texture>();
      /** One frame of a sheet; `crop` below 1 keeps only the top of it (the seated pose hides the legs below the seat). */
      const texture = (src: string, frame: number, count: number, crop = 1) => {
        const img = image(src);
        if (!img) return null;
        let source = sources.get(src);
        if (!source) { source = PIXI.Texture.from(img).source; sources.set(src, source); }
        const key = `${src}#${frame}#${crop}`;
        let t = frames.get(key);
        if (!t) {
          const fw = img.naturalWidth / count;
          t = new PIXI.Texture({ source, frame: new PIXI.Rectangle(frame * fw, 0, fw, Math.round(img.naturalHeight * crop)) });
          frames.set(key, t);
        }
        return t;
      };
      // v0.1 pictures load on first use. Fetch every character's now, so a short v0.1 moment (a reaction a pack
      // character has no clip for) does not start with the character missing while its picture loads.
      for (const id of characterIds) {
        for (const state of Object.keys(manifest.states) as CharacterState[]) {
          for (const rm of [false, true]) {
            const v = resolveVisual(manifest, id, state, { reducedMotion: rm, preferStrip: true });
            image(v.kind === "strip" ? v.animation.sheet : v.src);
          }
        }
      }
      const tagStyle = { fontFamily: "IBM Plex Sans, system-ui, sans-serif", fontWeight: "600" as const, fontSize: Math.max(9, Math.min(14, P.tile * 0.1)), fill: 0xffffff };
      const actorFor = (id: CharacterId): Actor => {
        let actor = actors.get(id);
        if (actor) return actor;
        const shadow = new PIXI.Graphics();
        // A soft shadow: three stacked ellipses, darkest in the middle.
        for (const [k, al] of [[1, 0.08], [0.72, 0.1], [0.45, 0.12]] as const) shadow.ellipse(0, 0, k, k * 0.5).fill({ color: 0x2a2018, alpha: al });
        const sprite = new PIXI.Sprite();
        sprite.anchor.set(0.5, ANCHOR_Y);
        const tag = new PIXI.Container();
        const tagBg = new PIXI.Graphics();
        const tagText = new PIXI.Text({ text: "", style: tagStyle });
        tagText.anchor.set(0.5, 1);
        tag.addChild(tagBg, tagText);
        shadows.addChild(shadow);
        scene.addChild(sprite);
        labels.addChild(tag);
        actor = { shadow, sprite, tag, tagText, tagBg, tagValue: "", tagW: 0, tagH: 0, flip: false, heading: "se", last: null, pose: null, seated: false, seatChangedAt: -Infinity, motion: null, movedAt: -Infinity, headingFrom: null, walkHeading: null };
        actors.set(id, actor);
        return actor;
      };

      // Animation packs (office-pack.ts): v0.2 for Ozo and Claude, v0.3 (rigged) for the others it has. The manifests,
      // then each pack character's atlas on its own, once the scene is up. Until a character's atlas has arrived (or if
      // it cannot be loaded) that character is drawn from v0.1 as before.
      let pack: OfficePack | null = null;
      const packSheets = new Map<CharacterId, Spritesheet>();
      const packClipSets = new Map<CharacterId, Record<string, PackClip>>();
      void (async () => {
        const loaded = await loadOfficePacks();
        if (destroyed) return;
        pack = loaded.office;
        for (const id of characterIds) {
          const p = pack[id];
          if (!p?.drives) continue;
          // The office's own trimmed atlas (only the clips it plays); if that cannot be loaded, the full atlas and all its
          // clips; if that cannot either, the character stays on v0.1. The Character lab alone loads the full atlas otherwise.
          const keep = (sheet: Spritesheet, clips: Record<string, PackClip>) => { if (!destroyed) { packSheets.set(id, sheet); packClipSets.set(id, clips); } };
          PIXI.Assets.load<Spritesheet>(p.officeAtlasUrl)
            .then((sheet) => keep(sheet, p.officeClips))
            .catch(() => {
              if (p.officeAtlasUrl === p.atlasUrl) return;
              PIXI.Assets.load<Spritesheet>(p.atlasUrl).then((sheet) => keep(sheet, p.clips)).catch(() => { /* stays on v0.1 */ });
            });
        }
      })();

      const typing = Object.fromEntries(statuses.map((s) => [s.id, hasTypingFrames(manifest, s.id)])) as Record<CharacterId, boolean>;
      const ledState = { blink: -1 };
      let lastScreensKey = "";
      let lastOrder = "";
      let lastBadge = -1;
      const atHome = (agent: Agent) => agent.path.length === 0 && Math.abs(agent.x - agent.home.point.x) < 0.01 && Math.abs(agent.y - agent.home.point.y) < 0.01;

      stop = subscribe((now) => {
        const w: World | null = world.current;
        if (!w) return;
        let dirty = false;
        const sNow = simNow();
        const all = live.current;
        // Sys's look at his screens starts once he is standing at his desk.
        const sysAgent = w.agents.find((x) => x.id === "sys");
        const sysAtDesk = !!sysAgent && sysAgent.activity === "idle" && atHome(sysAgent);
        check.current = advanceCheck(check.current, sysAtDesk, sNow);
        const sysChecking = isChecking(check.current, sysAtDesk, sNow);
        inspect.current = advanceIncident(inspect.current, sysAtDesk, sNow);
        const sysInspecting = isInspecting(inspect.current, sysAtDesk, sNow);

        const items: Drawable[] = built.map((p) => ({ id: p.id, kind: "piece", box: p.box }));
        const tags: (Tag & { actor: Actor })[] = [];
        for (const e of extras) {
          const show = !e.pack || packSheets.has(e.pack.id) === e.pack.on;
          if (e.container.visible !== show) { e.container.visible = show; dirty = true; }
          if (show) items.push({ id: e.id, kind: "piece", box: e.box });
        }
        const screenModes: Partial<Record<CharacterId, DeskScreen>> = {};

        for (const agent of w.agents) {
          const status = all.find((s) => s.id === agent.id);
          const actor = actorFor(agent.id);
          const packSheet = packSheets.get(agent.id);
          const packClips = packSheet ? packClipSets.get(agent.id) : undefined;
          const pose = isoPose(agent, status, { typingFrames: (typing[agent.id] ?? false) || !!packClips?.type_NE || !!packClips?.type_NW, checking: agent.id === "sys" && sysChecking, inspecting: agent.id === "sys" && sysInspecting });
          screenModes[agent.id] = deskScreen(status, agent.id === "sys" && (sysChecking || sysInspecting));
          const v = visualFor(agent, status);
          // Settled on a sofa seat (resting, asleep or not connected): drawn sitting on the cushions, not standing in
          // the sofa. Everyone else is drawn exactly where the simulation has them.
          const onSofa = atHome(agent) && sofaPoses.has(pose) ? sofaSeat(roomToFloor(agent), lounge.box) : null;
          let f = onSofa ? onSofa.floor : roomToFloor(agent);
          let feet = P.toScreen(f);
          // Facing: the direction of travel on screen; once settled, towards what the pose is about (the desk's
          // screens, the approvals station, the table).
          // While walking, the heading is measured over a short distance with hysteresis (pack-v02.ts `nextHeading`), so a
          // path along a tile boundary does not flick between views.
          const movedNow = !!actor.last && (actor.last.x !== agent.x || actor.last.y !== agent.y);
          if (movedNow) actor.movedAt = now;
          const moving = now - actor.movedAt < MOVING_GRACE_MS;
          let heading: Heading | null = null;
          if (movedNow) {
            const from = actor.headingFrom ?? f;
            const du = f.u - from.u, dv = f.v - from.v;
            if (!actor.headingFrom) actor.headingFrom = f;
            else if (Math.hypot(du, dv) >= HEADING_STEP) {
              const d = floorDeltaToScreen(du, dv);
              actor.walkHeading = nextHeading(actor.walkHeading ?? actor.heading, d.dx, d.dy);
              actor.headingFrom = f;
            }
            heading = actor.walkHeading ?? (actor.last ? isoHeading(actor.last, agent) : null);
          } else if (!moving) { actor.headingFrom = null; actor.walkHeading = null; }
          else heading = actor.walkHeading;
          // Facing a colleague (a visit, or a real partner at the table) or the drinks cooler.
          if (!heading && !moving && agent.face && (agent.activity === "lingering" || pose === "talking")) heading = isoHeading(agent, agent.face);
          if (!heading && !moving) {
            const target = facingPiece(pose, agent.id);
            const piece = target ? built.find((p) => p.id === target) : undefined;
            if (piece) heading = headingToBox(f, piece.box);
          }
          if (heading) { actor.flip = facingFor(heading).flip; actor.heading = heading; }
          actor.last = { x: agent.x, y: agent.y };
          const c = manifest.characters[agent.id]!;
          // What to draw: the state's frames for this heading where they exist (`resolveIsoVisual`: a directional strip,
          // mirrored for west-facing headings), otherwise the still or nearest key pose, as in the flat office.
          // At the desk: sitting down plays once as the character sits, then the typing frames while (and only while) a
          // real task runs; standing up plays sitting down in reverse.
          const opts = { reducedMotion, preferStrip: true };
          const atDesk = seatedPoses.has(pose);
          // Animation packs (v0.2 for Ozo and Claude, v0.3 for the others, once loaded): the clip follows the pose and the path; see pack-v02.ts.
          // Not used once settled on the sofa (resting, asleep, not connected): the pack has no clip for that, so the v0.1
          // drawing, seated, as before. A disconnection cancels any sitting or typing at once: the character walks off.
          let packChoice: ClipChoice = null;
          if (packSheet && packClips) {
            const desk = built.find((p) => p.id === agent.id);
            // The sofa faces the viewer, so a sofa sitter faces south-west; the pack is used there only once the
            // character has its own sofa clips (sit and seated, south-west), otherwise the v0.1 seated drawing.
            const sofaClips = !!packClips.sit_SW && !!packClips.seated_SW;
            actor.motion = nextMotion(actor.motion, {
              now, moving, atDesk: atDesk || (!!onSofa && sofaClips), working: pose === "seated-typing", heading: actor.heading,
              desk: onSofa ? "SW" : rearFacing(desk ? headingToBox(f, desk.box) : null),
              elsewhere: (!!onSofa && !sofaClips) || (sofaPoses.has(pose) && !onSofa) || !status,
              reducedMotion,
              dozing: pose === "idle-doze",
              react: agent.react && (pose === "celebrating" || pose === "frustrated") ? { action: agent.react.state, key: agent.react.key } : null,
              action: pose === "inspecting" ? "inspect" : pose === "idle-drink" ? "drink" : pose === "talking" && status?.partner ? (status.state === "review" ? "talk" : "listen") : null,
              walkAs: pose === "patrolling" ? "patrol" : null,
            }, packClips);
            packChoice = chooseClip(actor.motion, now, packClips);
            // Stay at the desk while standing up plays, before walking off (office-sim.ts `standUp`).
            const hold = standUpHold(packClips, rearFacing(desk ? headingToBox(f, desk.box) : null), inputs.current.timeScale, reducedMotion);
            const standUp = (w.standUp ??= {});
            if (standUp[agent.id] !== hold) standUp[agent.id] = hold;
          } else {
            actor.motion = null;
            if (w.standUp?.[agent.id]) w.standUp[agent.id] = 0;
          }
          // A pack sitter is drawn at its reach seat (see packSeats) while seated, moving there over sitting down and
          // back to the station over standing up, so its hands are at the desk and it never jumps.
          const ps = packSeats.get(agent.id);
          if (packChoice && actor.motion && ps && Math.hypot(f.u - ps.station.u, f.v - ps.station.v) < 0.05) {
            const m = actor.motion, clip = packClips![m.clip];
            const p = clip ? Math.min(1, Math.max(0, (now - m.startedAt) / clipMs(clip))) : 1;
            const k = m.kind === "seated" || m.kind === "type" ? 1 : m.kind === "sit" ? p : m.kind === "standup" && clip ? 1 - p : 0;
            if (k > 0) {
              f = { u: f.u + (ps.seat.u - ps.station.u) * k, v: f.v + (ps.seat.v - ps.station.v) * k };
              feet = P.toScreen(f);
            }
          }
          if (atDesk !== actor.seated) { actor.seated = atDesk; actor.seatChangedAt = now; }
          const sit = resolveIsoVisual(manifest, agent.id, "sit", actor.heading, opts);
          const sitStrip = sit.visual.kind === "strip" ? sit.visual.animation : null;
          const sitMs = sitStrip ? sitStrip.durationMs.reduce((n, d) => n + d, 0) : null;
          const phase = seatPhase(atDesk, actor.seatChangedAt, now, sitMs, pose === "walking" || pose === "strolling");
          const state: CharacterState = atDesk ? (pose === "seated-typing" ? "type" : v.state) : v.state;
          let chosen = resolveIsoVisual(manifest, agent.id, state, actor.heading, opts);
          // Standing frames are drawn standing only: at the desk the seat's own frames (sitting down, typing) are the
          // only strips used, and on the sofa none, so a standing pose is never put on a chair or a cushion. Otherwise
          // the still or key pose, seated as before.
          if (chosen.direction !== null && ((atDesk && state !== "type") || onSofa)) chosen = { ...chosen, visual: resolveVisual(manifest, agent.id, state, opts), direction: null, exact: false };
          if (sitStrip && (phase.phase === "sitting-down" || phase.phase === "standing-up")) { chosen.visual = sit.visual; chosen.flip = sit.flip; }
          const visual = chosen.visual;
          // Pack clips are drawn for every direction (west-facing ones mirrored in the pack itself), so never flipped here.
          actor.flip = packChoice ? false : chosen.flip;
          // Seated with real frames: the frames show him seated, feet on the floor, so he is drawn whole at floor level
          // with the chair under him. Seated without frames: the still's legs are hidden and its hips rest on the seat.
          const realSeatFrames = visual.kind === "strip" && (atDesk || phase.phase === "standing-up") && (visual.animation === sitStrip || chosen.direction !== null);
          const seated = (atDesk && !realSeatFrames && !packChoice) || (!!onSofa && !packChoice);
          const crop = seated ? SEATED_CROP : 1;
          let t: Texture | null;
          const packFrame = packChoice ? packSheet!.textures[packClips![packChoice.clip]!.frameIds[packChoice.frame]!] ?? null : null;
          if (packFrame) t = packFrame;
          else if (visual.kind === "strip") {
            const anim = visual.animation;
            const f = phase.phase === "sitting-down" && anim === sitStrip ? frameAt(anim, phase.elapsed)
              : phase.phase === "standing-up" && anim === sitStrip ? anim.frames - 1 - frameAt(anim, phase.elapsed)
              : frameAt(anim, now / Math.max(0.25, cast[agent.id].pace));
            t = texture(anim.sheet, f, anim.frames, crop);
          } else t = texture(visual.src, 0, 1, crop);
          const sprite = actor.sprite;
          if (t && sprite.texture !== t) { sprite.texture = t; dirty = true; }
          sprite.visible = !!t;
          const h = actorSize * c.scale;
          const anchorY = seated ? 1 : packChoice ? PACK_ANCHOR_Y : ANCHOR_Y;
          if (sprite.anchor.y !== anchorY) { sprite.anchor.set(0.5, anchorY); dirty = true; }
          if (t) {
            const k = h / (t.orig.height / crop);
            const sx = actor.flip ? -k : k;
            if (sprite.scale.x !== sx || sprite.scale.y !== k) { sprite.scale.set(sx, k); dirty = true; }
          }
          const seatDrop = seated ? -(onSofa ? onSofa.height : SEAT_HEIGHT) * P.lift : 0;
          const px = Math.round(feet.x * 2) / 2, py = Math.round((feet.y + seatDrop) * 2) / 2;
          if (sprite.x !== px || sprite.y !== py) { sprite.position.set(px, py); dirty = true; }
          const alpha = v.dimmed ? 0.45 : pose === "sleeping" ? 0.85 : 1;
          if (sprite.alpha !== alpha) { sprite.alpha = alpha; actor.shadow.alpha = alpha; dirty = true; }
          if (actor.shadow.x !== px || actor.shadow.y !== Math.round(feet.y * 2) / 2) {
            actor.shadow.position.set(px, Math.round(feet.y * 2) / 2);
            actor.shadow.scale.set(h * 0.26, h * 0.26);
            dirty = true;
          }
          // Name tag: name and what the pose means; strolls say "Idle".
          const tagValue = `${c.name} · ${status ? (pose === "absent" ? presenceText[status.presence] : poseLabel[pose]) : "Unknown"}`;
          if (tagValue !== actor.tagValue) {
            actor.tagValue = tagValue;
            actor.tagText.text = tagValue;
            const tw = actor.tagText.width + 14, th = actor.tagText.height + 5;
            actor.tagBg.clear().roundRect(-tw / 2, -th, tw, th, th / 2).fill({ color: 0x1d2321, alpha: 0.72 }).circle(-tw / 2 + 7, -th / 2, 2.6).fill({ color: status ? presenceDot[status.presence] : muted });
            actor.tagText.position.set(4, -2);
            actor.tagW = tw;
            actor.tagH = th;
            dirty = true;
          }
          // A seated (working) character's tag is placed first and stays close above it, so it never drifts onto a
          // neighbour; others make way.
          tags.push({ id: agent.id, x: px, y: Math.round(py - h * (seated ? SEATED_CROP - 0.1 : 0.86)), w: actor.tagW, h: actor.tagH, actor, ...(atDesk ? { priority: 1, maxLift: Math.round(h * 0.3) } : {}) });
          if (actor.pose !== pose) {
            actor.pose = pose;
            const btn = buttons.current.get(agent.id);
            if (btn) { btn.dataset.pose = pose; btn.title = `${c.name}: ${poseLabel[pose]}`; }
          }
          // Which art is on screen, for checking: a pack clip, a static stand-in for a missing clip, or the v0.1 drawing.
          const art = packChoice ? (packChoice.kind === "clip" ? `pack ${pack?.[agent.id]?.source ?? ""} ${packChoice.clip}` : `pack ${pack?.[agent.id]?.source ?? ""} ${packChoice.clip} (still: ${packChoice.missing} frames missing)`)
            : visual.kind === "strip" ? `v0.1 ${visual.animation.sheet}` : `v0.1 still (${visual.quality})`;
          const artBtn = buttons.current.get(agent.id);
          if (artBtn && artBtn.dataset.art !== art) artBtn.dataset.art = art;
          items.push({ id: `actor-${agent.id}`, kind: "actor", box: actorBox(f) });
        }

        // Name tags: moved up where two would overlap, or where one would cover a screen's writing.
        const tagYs = separateTags(tags, 2, screenRects);
        for (const t of tags) {
          const y = tagYs[t.id]!;
          if (t.actor.tag.x !== t.x || t.actor.tag.y !== y) { t.actor.tag.position.set(t.x, y); dirty = true; }
        }

        // Depth order: furniture, chairs and characters sorted together; only reapplied when it changes.
        const order = depthOrder(items);
        const orderKey = order.join("|");
        if (orderKey !== lastOrder) {
          lastOrder = orderKey;
          order.forEach((id, i) => {
            if (id.startsWith("actor-")) { const a2 = actors.get(id.slice(6) as CharacterId); if (a2) a2.sprite.zIndex = i; return; }
            const p = built.find((b) => b.id === id) ?? extras.find((e) => e.id === id);
            if (p) p.container.zIndex = i;
          });
          dirty = true;
        }

        // Screens: their real state; working screens scroll a little and glow, stepped so nothing redraws every frame.
        const step = reducedMotion ? 0 : Math.floor(now / 280) % 6;
        const screensKey = `${step}|${screens.map((s) => (s.owner ? screenModes[s.owner]?.mode : inputs.current.pendingApprovals > 0 ? "waiting" : "idle")).join(",")}`;
        if (screensKey !== lastScreensKey) {
          lastScreensKey = screensKey;
          for (const g of perPiece.values()) g.clear();
          for (const s of screens) {
            const g = perPiece.get(pieceOf(s))!;
            const mode = s.owner ? screenModes[s.owner]?.mode ?? "off" : inputs.current.pendingApprovals > 0 ? "checking" : "available";
            const accent = s.owner ? accentOf(s.owner) : pal.terracotta;
            const pts = flat(P, s.face);
            const base = mode === "working" || mode === "checking" ? accent : mode === "away" ? shade(accent, 0.55) : pal["screen-off"];
            g.poly(pts).fill({ color: base, alpha: 1 });
            if (mode === "working" || mode === "checking") {
              // Lines of "code" (or scan bars for Sys) inside the screen face.
              const [p0, p1, , p3] = s.face as [Pt, Pt, Pt, Pt];
              for (let i = 0; i < 4; i++) {
                const z = p0[2] + ((p3[2] - p0[2]) * (i + 0.6)) / 5;
                const len = [0.7, 0.45, 0.85, 0.55, 0.65, 0.5][(i + step) % 6]!;
                const u1 = p0[0] + (p1[0] - p0[0]) * 0.1, u2 = u1 + (p1[0] - p0[0]) * 0.8 * len;
                g.poly(flat(P, [[u1, p0[1] + 0.001, z], [u2, p0[1] + 0.001, z], [u2, p0[1] + 0.001, z + 0.025], [u1, p0[1] + 0.001, z + 0.025]])).fill({ color: 0xffffff, alpha: 0.75 });
              }
              // Glow on the desk in front of a lit screen.
              const cU = (p0[0] + p1[0]) / 2, v = p0[1];
              const glowAlpha = reducedMotion ? 0.22 : 0.16 + 0.08 * Math.sin((step / 6) * Math.PI * 2);
              g.poly(flat(P, [[cU - 0.45, v, s.owner === "qwen" ? 0 : 0.78], [cU + 0.45, v, s.owner === "qwen" ? 0 : 0.78], [cU + 0.6, v + 0.45, s.owner === "qwen" ? 0 : 0.78], [cU - 0.3, v + 0.45, s.owner === "qwen" ? 0 : 0.78]])).fill({ color: accent, alpha: glowAlpha });
            } else if (mode === "available") {
              const [p0, p1] = s.face as [Pt, Pt];
              const z = p0[2] + 0.04;
              g.poly(flat(P, [[p0[0] + 0.05, p0[1] + 0.001, z], [p0[0] + 0.1, p0[1] + 0.001, z], [p0[0] + 0.1, p0[1] + 0.001, z + 0.05], [p0[0] + 0.05, p0[1] + 0.001, z + 0.05]])).fill({ color: ok });
              void p1;
            } else if (mode === "disconnected") {
              const [p0] = s.face as [Pt];
              const z = p0[2] + 0.04;
              g.poly(flat(P, [[p0[0] + 0.05, p0[1] + 0.001, z], [p0[0] + 0.1, p0[1] + 0.001, z], [p0[0] + 0.1, p0[1] + 0.001, z + 0.05], [p0[0] + 0.05, p0[1] + 0.001, z + 0.05]])).fill({ color: warn });
            }
          }
          for (const [s, t] of screenTexts) {
            const text = s.owner ? (screenModes[s.owner]?.text ?? "Not connected") : "";
            const short = text === "Working on a recorded task" ? "Working" : text === "Waiting for your approval" ? "At approvals" : text;
            if (t.text !== short) t.text = short;
            t.alpha = screenModes[s.owner!]?.mode === "off" ? 0.55 : 0.95;
          }
          dirty = true;
        }

        // Rack lights: blinking only while inference is really running on the shared GPU.
        const blink = inputs.current.inferenceBusy && !reducedMotion ? Math.floor(now / 200) % 4 : inputs.current.inferenceBusy ? 0 : -1;
        if (blink !== ledState.blink) {
          ledState.blink = blink;
          ledG.clear();
          leds.forEach((l, i) => {
            const s = P.toScreen({ u: l.at[0], v: l.at[1] }, l.at[2]);
            const on = blink >= 0 && (i * 7 + blink) % 4 !== 0;
            ledG.circle(s.x, s.y, Math.max(1, P.tile * 0.012)).fill({ color: on ? (i % 3 === 0 ? ok : 0x6aa7d8) : pal["led-off"] });
          });
          dirty = true;
        }
        const pending = inputs.current.pendingApprovals;
        if (pending !== lastBadge) {
          lastBadge = pending;
          badgeG.clear();
          badge.visible = pending > 0;
          if (pending > 0) {
            const r = Math.max(9, P.tile * 0.12);
            badgeG.circle(0, 0, r).fill({ color: 0xc0503a }).stroke({ width: 2, color: 0xffffff });
            badgeT.text = String(pending);
          }
          dirty = true;
        }

        if (dirty) a.render();
      });
    })();
    return () => {
      destroyed = true;
      stop?.();
      app?.destroy(true, { children: true, texture: false });
    };
    // The scene is rebuilt when the size, theme time of day or manifest changes; statuses are read live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proj, night, manifest, reducedMotion]);

  return (
    <div className="office-viewport" role="group" aria-label={label} data-renderer="iso">
      <div ref={roomRef} className="office-room iso-room" data-testid="office-room">
        <div ref={hostRef} className="iso-canvas-host" />
        {room.w > 0 && statuses.map((s) => (
          <IsoActorButton key={s.id} manifest={manifest} status={s} visual={visuals[s.id]} size={actorSize} register={registerButton} onOpen={onOpen} />
        ))}
        <p className="iso-caption" aria-hidden="true">Isometric prototype · placeholder furniture art</p>
      </div>
    </div>
  );
}

/**
 * The accessible, clickable stand-in for a character: a transparent button kept over the drawn sprite by the same
 * placement code as the DOM office, so keyboard and screen-reader use, focus and tests work as there.
 */
function IsoActorButton({ manifest, status, visual, size, register, onOpen }: {
  manifest: CharacterManifest; status: CharacterStatus; visual: ActorVisual | undefined; size: number;
  register: (id: CharacterId, el: HTMLElement | null) => void; onOpen: (id: CharacterId) => void;
}) {
  const ref = useCallback((el: HTMLButtonElement | null) => register(status.id, el), [register, status.id]);
  const name = manifest.characters[status.id]!.name;
  return (
    <button
      ref={ref}
      type="button"
      className="iso-actor"
      data-presence={status.presence}
      data-activity={visual?.activity}
      data-testid={`office-actor-${status.id}`}
      aria-label={`${name}, ${presenceText[status.presence].toLowerCase()}: ${status.reason.replace(/[.!?]?$/, ".")} Open profile.`}
      style={{ width: size, height: size }}
      onClick={() => onOpen(status.id)}
    />
  );
}
