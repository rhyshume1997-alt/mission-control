import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { characterIds, type CharacterId } from "@/lib/mission/characters/manifest";
import type { OfficePack } from "@/lib/mission/characters/office-pack";
import type { Activity, ActivityRow } from "@/lib/mission/tablet/activity";
import { placeCharacters, type CharacterSlot, type Placement, type Rect } from "@/lib/mission/tablet/placement";
import { loadOfficePacks } from "@/components/mission/characters/office-pack-loader";

/** One atlas frame, as the pack's atlas files list them (TexturePacker style). */
type Frame = { frame: { x: number; y: number; w: number; h: number }; spriteSourceSize: { x: number; y: number; w: number; h: number }; sourceSize: { w: number; h: number } };
type Atlas = { frames: Record<string, Frame>; animations: Record<string, string[]>; meta: { image: string; size: { w: number; h: number } }; imageUrl: string };

const atlases = new Map<string, Promise<Atlas | null>>();
function loadAtlas(url: string): Promise<Atlas | null> {
  let hit = atlases.get(url);
  if (!hit) {
    hit = fetch(url, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => (j && j.frames && j.animations && j.meta?.image ? ({ ...j, imageUrl: url.replace(/[^/]+$/, j.meta.image) } as Atlas) : null))
      .catch(() => null);
    atlases.set(url, hit);
  }
  return hit;
}

let packs: ReturnType<typeof loadOfficePacks> | null = null;
export function usePack(): OfficePack | null {
  const [pack, setPack] = useState<OfficePack | null>(null);
  useEffect(() => {
    let alive = true;
    packs ??= loadOfficePacks();
    void packs.then((p) => { if (alive) setPack(p.office); });
    return () => { alive = false; };
  }, []);
  return pack;
}

/** True while the page is in front. Animation and polling stop when it is not. */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || !document.hidden);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}

/**
 * The clip for what a character is really doing. Real work is the typing clip, at a brisk rate; waiting is a still
 * standing frame; Ozo's decorative idle is the slow front-facing idle. Missing clips fall back to a standing frame,
 * and a character with no atlas at all is drawn as a plain initial, never as an animation that is not there.
 */
export function clipFor(id: CharacterId, activity: Activity, names: string[]): { clip: string | null; fps: number; loop: boolean } {
  const has = (n: string) => names.includes(n);
  const first = (...c: string[]) => c.find(has) ?? null;
  if (activity === "working") { const clip = first("type_NE", "walk_SE"); return { clip, fps: 8, loop: clip === "type_NE" || clip === "walk_SE" }; }
  if (activity === "waiting") return { clip: first("stand_SW", "stand_SE", "idle_front"), fps: 1, loop: false };
  if (id === "ozo") return { clip: first("idle_front", "stand_SE"), fps: 3, loop: true };
  return { clip: first("stand_SE", "idle_front"), fps: 1, loop: false };
}

export function Sprite({ atlasUrl, activity, id, size, animate }: { atlasUrl: string | null; activity: Activity; id: CharacterId; size: number; animate: boolean }) {
  const [atlas, setAtlas] = useState<Atlas | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    if (!atlasUrl) { setAtlas(null); return; }
    void loadAtlas(atlasUrl).then((a) => { if (alive) setAtlas(a); });
    return () => { alive = false; };
  }, [atlasUrl]);
  const choice = useMemo(() => (atlas ? clipFor(id, activity, Object.keys(atlas.animations)) : null), [atlas, id, activity]);
  const names = choice?.clip && atlas ? atlas.animations[choice.clip] : null;
  useEffect(() => {
    if (!animate || !choice || !names || names.length < 2 || !choice.loop) return;
    const timer = setInterval(() => setTick((t) => t + 1), Math.round(1000 / choice.fps));
    return () => clearInterval(timer);
  }, [animate, choice, names]);
  if (!atlas || !names) return <span className="cc-initial" aria-hidden="true" style={{ width: size, height: size }}>{id.slice(0, 1).toUpperCase()}</span>;
  const f = atlas.frames[names[animate && choice?.loop ? tick % names.length : 0]!];
  if (!f) return <span className="cc-initial" aria-hidden="true" style={{ width: size, height: size }}>{id.slice(0, 1).toUpperCase()}</span>;
  const s = size / f.sourceSize.w;
  return (
    <span className="cc-sprite" aria-hidden="true" style={{ width: size, height: (f.sourceSize.h * s) }}>
      <span className="cc-sprite-img" style={{ left: f.spriteSourceSize.x * s, top: f.spriteSourceSize.y * s, width: f.frame.w * s, height: f.frame.h * s, backgroundImage: `url(${atlas.imageUrl})`, backgroundSize: `${atlas.meta.size.w * s}px ${atlas.meta.size.h * s}px`, backgroundPosition: `${-f.frame.x * s}px ${-f.frame.y * s}px` }} />
    </span>
  );
}

const SLOT = { w: 112, h: 138 };
const LABEL: Record<Activity, string> = { working: "Working", waiting: "Waiting", idle: "Standing by", offline: "Offline" };
const NAME: Record<string, string> = { chatgpt: "ChatGPT" };
export const characterName = (id: string) => NAME[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

function rectOf(el: Element, origin: DOMRect): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height };
}

/**
 * The lane the sprites stand in. It measures the cards and the lane on screen, asks `placeCharacters` for positions that
 * never touch a reading, and draws each character there. The layer itself ignores touch; only a character is a button.
 * Ozo is always here. Everyone else appears only while the feed says they are really working or waiting.
 */
export function CharacterLane({ rows, onOpen, animate, portrait }: { rows: ActivityRow[]; onOpen: (id: CharacterId) => void; animate: boolean; portrait: boolean }) {
  const layer = useRef<HTMLDivElement>(null);
  const pack = usePack();
  const [placements, setPlacements] = useState<Placement[]>([]);
  const shown = useMemo(() => {
    const order: Activity[] = ["working", "waiting"];
    const others = characterIds.filter((id) => id !== "ozo").map((id) => rows.find((r) => r.id === id)).filter((r): r is ActivityRow => !!r && order.includes(r.activity));
    others.sort((a, b) => order.indexOf(a.activity) - order.indexOf(b.activity));
    const ozo = rows.find((r) => r.id === "ozo") ?? { id: "ozo" as const, activity: "idle" as const, anchor: "briefing" as const, running: 0, waiting: 0, queued: 0 };
    return [ozo, ...others];
  }, [rows]);
  const signature = shown.map((r) => `${r.id}:${r.anchor}`).join(",");

  useLayoutEffect(() => {
    const el = layer.current;
    const stage = el?.parentElement;
    if (!el || !stage) return;
    const measure = () => {
      const origin = stage.getBoundingClientRect();
      const lane = stage.querySelector("[data-cc-lane]");
      if (!lane) return;
      const cards = [...stage.querySelectorAll("[data-cc-card]")];
      const reserved = cards.map((c) => rectOf(c, origin));
      const anchors: Record<string, Rect> = {};
      for (const c of cards) anchors[(c as HTMLElement).dataset.ccCard!] = rectOf(c, origin);
      const slots: CharacterSlot[] = shown.map((r) => ({ id: r.id, anchor: r.anchor, size: SLOT }));
      setPlacements(placeCharacters({ lane: rectOf(lane, origin), axis: portrait ? "x" : "y", reserved, anchors, characters: slots }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    window.addEventListener("resize", measure);
    return () => { ro.disconnect(); window.removeEventListener("resize", measure); };
  }, [signature, portrait, shown]);

  const unplaced = placements.filter((p) => !p.placed).length;
  return (
    <div ref={layer} className="cc-lane-layer" aria-label="Characters">
      {placements.filter((p) => p.placed).map((p) => {
        const row = shown.find((r) => r.id === p.id)!;
        const id = row.id;
        const url = pack?.[id]?.officeAtlasUrl ?? null;
        const real = row.activity === "working" || row.activity === "waiting";
        const decorative = !real;
        const label = id === "ozo" && decorative ? "Ozo, standing by. Open the briefing." : `${characterName(id)}, ${LABEL[row.activity].toLowerCase()}${row.running ? `, ${row.running} running` : ""}${row.waiting ? `, ${row.waiting} waiting` : ""}.${id === "ozo" ? " Open the briefing." : ""}`;
        return (
          <button key={id} type="button" className="cc-char" data-activity={row.activity} data-decorative={decorative ? "yes" : "no"} style={{ left: p.x, top: p.y, width: p.w, height: p.h }} onClick={() => onOpen(id)} aria-label={label}>
            <span className={`cc-char-stage${decorative && animate ? " cc-bob" : ""}`}><Sprite atlasUrl={url} activity={row.activity} id={id} size={96} animate={animate} /></span>
            <span className="cc-char-tag" data-activity={row.activity}>{characterName(id)} · {real ? LABEL[row.activity] : decorative ? "Standing by" : ""}</span>
          </button>
        );
      })}
      {unplaced > 0 ? <p className="cc-lane-more">+{unplaced} more</p> : null}
    </div>
  );
}
