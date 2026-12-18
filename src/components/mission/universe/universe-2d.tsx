import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { hash01, mayIdle, shuttleRoutes } from "@/lib/mission/universe/ambient";
import { SHIP_STYLES, STATE_HEX, hex, styleFor } from "@/lib/mission/universe/art";
import { extent, moonPosition, type Placement } from "@/lib/mission/universe/layout";
import type { UniverseEdge, UniverseGraph } from "@/lib/mission/universe/model";
import type { TravelPlan } from "@/lib/mission/universe/travel";
import type { Beacon, ShipView } from "@/lib/mission/universe/ships";
import { homePoint, visitPoint } from "@/lib/mission/universe/travel";

import { EDGE_LOOK } from "@/lib/mission/universe/edge-style";
import { OZO_WORLD, type AskTraffic } from "@/lib/mission/universe/ask";
import "./universe-2d.css";
const hexOf = (n: number) => `#${n.toString(16).padStart(6, "0")}`;
const portrait = (id: string) => (id === "sys" ? "/characters/v0.1/sys/sys-still.png" : `/characters/v0.1/characters/${id}.png`);

/**
 * The light 2D orbit map: plain SVG from the same layout as the 3D scene (the ground plane seen from above). No WebGL, no
 * JS frame loop and no per-frame re-render, so it suits weak devices, reduced motion and small screens. Its ambient life is
 * gentle and CSS/SVG only: docked idle ships slowly circle a small loop by their dock, and tiny pale shuttles drift along
 * the links and back. It is decoration, never work, and reduced motion turns it off completely (ships still, no shuttles).
 * Everything the 3D view shows is here too: states, solid and dashed links, expandable moons, and characters at home or away.
 */
export function Universe2D({ graph, placements, plans, ships = [], beacons = [], askTraffic = [], selected, expanded, focus, onSelect }: {
  graph: UniverseGraph; placements: Map<string, Placement>; plans: TravelPlan[]; ships?: ShipView[]; beacons?: Beacon[]; askTraffic?: readonly AskTraffic[]; selected: string | null; expanded: Set<string>; focus: string | null; onSelect: (id: string | null) => void;
}) {
  const size = useMemo(() => extent(placements) + 14, [placements]);
  const [view, setView] = useState<{ cx: number; cy: number; span: number } | null>(null);
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null);
  const svg = useRef<SVGSVGElement | null>(null);
  const base = { cx: 0, cy: 0, span: size * 2 };
  // A focused node centres the map on it; the person's own pan and zoom win until the focus changes.
  const [lastFocus, setLastFocus] = useState<string | null>(null);
  if (focus !== lastFocus) {
    setLastFocus(focus);
    const p = focus ? placements.get(focus) : null;
    setView(p ? { cx: p.pos.x, cy: p.pos.z, span: Math.max(26, p.radius * 9) } : null);
  }
  const v = view ?? base;
  // SSR-safe: no shuttles until the browser says motion is welcome. SMIL ignores the CSS media query, so this gates them.
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const sync = () => setMoving(!mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const posOf = (id: string): { x: number; y: number } | null => {
    const n = graph.nodes.find((x) => x.id === id);
    const pl = placements.get(id);
    if (!n || !pl) return null;
    if (n.parent && pl.orbit) {
      const parent = placements.get(n.parent);
      if (parent) { const m = moonPosition(parent.pos, pl.orbit, 0); return { x: m.x, y: m.z }; }
    }
    return { x: pl.pos.x, y: pl.pos.z };
  };
  const visible = (id: string) => { const n = graph.nodes.find((x) => x.id === id); return !!n && (!n.parent || expanded.has(n.parent)); };
  const zoom = (k: number) => setView({ ...v, span: Math.max(20, Math.min(size * 3, v.span * k)) });
  const font = v.span / 55;
  return (
    <div className="relative size-full min-h-[320px] bg-[#05070f]" data-testid="universe-2d">
      <svg
        ref={svg}
        role="group"
        aria-label="Orbit map of your systems, agents and projects"
        viewBox={`${v.cx - v.span / 2} ${v.cy - v.span / 2} ${v.span} ${v.span}`}
        preserveAspectRatio="xMidYMid meet"
        className="size-full touch-none select-none"
        onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, cx: v.cx, cy: v.cy, moved: false }; }}
        onPointerMove={(e) => {
          const d = drag.current; const el = svg.current;
          if (!d || !el || !(e.buttons & 1)) return;
          const k = v.span / Math.min(el.clientWidth, el.clientHeight);
          if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) d.moved = true;
          if (d.moved) setView({ ...v, cx: d.cx - (e.clientX - d.x) * k, cy: d.cy - (e.clientY - d.y) * k });
        }}
        onPointerUp={() => { const d = drag.current; drag.current = null; if (d && !d.moved) onSelect(null); }}
        onWheel={(e) => zoom(e.deltaY > 0 ? 1.12 : 0.89)}
      >
        <defs>
          <radialGradient id="u2d-core"><stop offset="0" stopColor="#ffe2a8" stopOpacity="0.9" /><stop offset="1" stopColor="#ffe2a8" stopOpacity="0" /></radialGradient>
        </defs>
        {[26, 46, 58, 70, 84].map((r) => <circle key={r} cx={0} cy={0} r={r} fill="none" stroke="#1d2640" strokeWidth={v.span / 600} strokeDasharray={`${v.span / 150} ${v.span / 150}`} />)}
        <circle cx={0} cy={0} r={14} fill="url(#u2d-core)" />
        {graph.edges.map((e) => {
          if (!visible(e.from) || !visible(e.to)) return null;
          const a = posOf(e.from), b = posOf(e.to);
          if (!a || !b) return null;
          const hot = selected === e.from || selected === e.to;
          return (
            <line key={e.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={hexOf(EDGE_LOOK[e.kind].colour)} strokeWidth={(hot ? 2.4 : e.kind === "planned" ? 1 : 1.7) * (v.span / 420)}
              strokeDasharray={EDGE_LOOK[e.kind].dash === "dotted" ? `${v.span / 400} ${v.span / 110}` : EDGE_LOOK[e.kind].dash === "dashed" ? `${v.span / 90} ${v.span / 110}` : EDGE_LOOK[e.kind].dash === "interrupted" ? `${v.span / 40} ${v.span / 100}` : undefined} opacity={EDGE_LOOK[e.kind].opacity} data-edge-kind={e.kind}>
              <title>{`${EDGE_LOOK[e.kind].word}: ${e.label}`}</title>
            </line>
          );
        })}
        {moving ? shuttleRoutes(graph.edges).map((r) => {
          if (!visible(r.from) || !visible(r.to)) return null;
          const a = posOf(r.from), b = posOf(r.to);
          if (!a || !b) return null;
          const h = hash01(`${r.from}|${r.to}`), dur = 40 + 50 * h;
          return (
            <circle key={`shuttle:${r.from}|${r.to}`} r={v.span / 520} fill="#b8bfcc" opacity={0.7} pointerEvents="none" aria-hidden="true" data-shuttle="">
              <animateMotion path={`M${a.x},${a.y} L${b.x},${b.y}`} dur={`${dur.toFixed(1)}s`} begin={`-${(h * dur).toFixed(1)}s`} repeatCount="indefinite" calcMode="linear" keyPoints="0;0;1;1;0" keyTimes="0;0.1;0.5;0.6;1" />
            </circle>
          );
        }) : null}
        {graph.nodes.map((n) => {
          if (!visible(n.id)) return null;
          const p = posOf(n.id), pl = placements.get(n.id);
          if (!p || !pl) return null;
          const style = styleFor(n.style);
          const r = pl.radius;
          const planned = n.backing === "planned";
          const active = selected === n.id;
          return (
            <g key={n.id} transform={`translate(${p.x} ${p.y})`} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onSelect(n.id); }} className="cursor-pointer" role="button" tabIndex={0} aria-label={`${n.label}: ${n.stateLabel}${planned ? ", planned, not set up" : ""}`}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(n.id); } }}>
              {n.kind !== "moon" && style.ring !== null && !planned ? <ellipse rx={r * 1.9} ry={r * 0.6} fill="none" stroke={hex(style.ring)} strokeOpacity={0.5} strokeWidth={r * 0.18} /> : null}
              <circle r={r} fill={planned ? "none" : hex(style.base)} stroke={planned ? "#6b7686" : hex(style.accent)} strokeWidth={r * 0.1} strokeDasharray={planned ? `${r * 0.3} ${r * 0.3}` : undefined} />
              {!planned ? <circle r={r * 0.55} cx={-r * 0.2} cy={-r * 0.2} fill={hex(style.accent)} opacity={0.3} /> : null}
              <circle cx={r * 0.85} cy={-r * 0.85} r={Math.max(0.55, r * 0.22)} fill={STATE_HEX[n.state]} stroke="#05070f" strokeWidth={r * 0.06}><title>{n.stateLabel}</title></circle>
              {active ? <circle r={r * 1.5 + 0.6} fill="none" stroke="#ffffff" strokeWidth={r * 0.1} /> : null}
              <text y={r + font * 1.5} textAnchor="middle" fontSize={font * (n.kind === "moon" ? 0.85 : 1)} fill={planned ? "#8a94a6" : "#e8ecf6"} stroke="#05070f" strokeWidth={font * 0.28} paintOrder="stroke">
                {n.label}{planned ? " (planned)" : ""}
              </text>
            </g>
          );
        })}
        {plans.map((pl) => {
          const home = placements.get(pl.home);
          if (!home || !visible(pl.home)) return null;
          const dest = pl.destination ? placements.get(pl.destination) : null;
          const hp = homePoint(home);
          const at = dest ? visitPoint(hp, dest) : hp;
          const s = home.radius * 0.9;
          return (
            <g key={pl.character} transform={`translate(${at.x} ${at.z})`} opacity={pl.activity === "decorative-idle" ? 0.6 : 1} data-activity={pl.activity} pointerEvents="none">
              <image href={portrait(pl.character)} x={-s / 2} y={-s} width={s} height={s} preserveAspectRatio="xMidYMax meet" />
              <title>{`${pl.character}: ${pl.activity === "decorative-idle" ? "idle (decoration)" : pl.reason}`}</title>
            </g>
          );
        })}
        {beacons.map((b) => {
          const p = posOf(b.node), pl = placements.get(b.node);
          if (!p || !pl || !visible(b.node)) return null;
          return (
            <g key={`beacon:${b.node}`} transform={`translate(${p.x + pl.radius * 0.95} ${p.y - pl.radius * 0.95})`} pointerEvents="none" data-beacon={b.demo ? "demo" : "real"}>
              <circle r={Math.max(0.6, pl.radius * 0.2)} fill={b.demo ? "#8a7a55" : "#ffb02e"} opacity={b.demo ? 0.5 : 1} stroke="#05070f" strokeWidth={pl.radius * 0.05} />
              <title>{`${b.demo ? "Demonstration: " : ""}${b.count} pending ${b.count === 1 ? "approval" : "approvals"}`}</title>
            </g>
          );
        })}
        {ships.map((sh) => {
          const home = placements.get(sh.home);
          if (!home || !visible(sh.home)) return null;
          const hp = posOf(sh.home) ?? { x: home.pos.x, y: home.pos.z };
          const dest = sh.status === "in_transit" ? placements.get(sh.at) : null;
          const at = dest ? visitPoint(homePoint(home), dest) : { x: hp.x - home.radius * 1.45, y: 0, z: hp.y + home.radius * 1.05 };
          const style = SHIP_STYLES[sh.ship]!;
          const k = Math.max(0.9, home.radius * 0.36) * style.scale;
          const idle = mayIdle(sh);
          const h = hash01(sh.ship + ":loop");
          const loop = idle ? ({ "--u2d-dur": `${(40 + 30 * h).toFixed(1)}s`, "--u2d-delay": `-${(70 * h).toFixed(1)}s`, "--u2d-r": `${(k * 0.9).toFixed(2)}px` } as CSSProperties) : undefined;
          return (
            <g key={`ship:${sh.ship}`} transform={`translate(${at.x + (dest ? 1.4 : 0)} ${at.z})`} opacity={sh.available ? 1 : 0.4} data-ship={sh.ship} data-status={sh.status} pointerEvents="none">
              <g className={idle ? "u2d-idle" : undefined} style={loop} data-idle={idle ? "" : undefined}>
                <polygon points={`0,${-k} ${k * 0.75},${k * 0.8} 0,${k * 0.35} ${-k * 0.75},${k * 0.8}`} fill={hex(style.hull)} stroke={hex(style.accent)} strokeWidth={k * 0.16} />
              </g>
              <title>{`${sh.label}: ${sh.status === "in_transit" ? "in transit" : "docked"}${idle ? " · idle" : ""}`}</title>
            </g>
          );
        })}
        {askTraffic.map((t) => {
          // Ozo Ask, from the Ask records only: a dashed route and a ship at an AI that is answering, a ship back at Ozo
          // once it has answered, and a grey cross on an AI that is unavailable. A question still waiting sends nothing.
          // A folded-away moon (Codex) is aimed at its planet until it is expanded.
          const target = visible(t.world) ? t.world : graph.nodes.find((n) => n.id === t.world)?.parent ?? null;
          const from = posOf(OZO_WORLD), to = target ? posOf(target) : null, pl = target ? placements.get(target) : null;
          if (!from || !to || !pl || !target || !visible(target)) return null;
          const k = Math.max(0.9, pl.radius * 0.4);
          const at = t.status === "answered" ? { x: from.x + (to.x - from.x) * 0.12, y: from.y + (to.y - from.y) * 0.12 } : { x: to.x + (from.x - to.x) * 0.18, y: to.y + (from.y - to.y) * 0.18 };
          const angle = (Math.atan2(t.status === "answered" ? from.y - to.y : to.y - from.y, t.status === "answered" ? from.x - to.x : to.x - from.x) * 180) / Math.PI + 90;
          return (
            <g key={`ask:${t.world}`} data-ask-world={t.world} data-ask-status={t.status} pointerEvents="none">
              <title>{t.why}</title>
              {t.status === "answering" ? <line x1={from.x} y1={from.y} x2={at.x} y2={at.y} stroke="#ffd479" strokeWidth={k * 0.14} strokeDasharray={`${k * 0.6} ${k * 0.4}`} opacity={0.85} /> : null}
              {t.status === "answering" || t.status === "answered" ? <polygon transform={`translate(${at.x} ${at.y}) rotate(${angle})`} points={`0,${-k} ${k * 0.7},${k * 0.8} 0,${k * 0.35} ${-k * 0.7},${k * 0.8}`} fill="#ffd479" stroke="#05070f" strokeWidth={k * 0.12} /> : null}
              {t.status === "unavailable" ? <path transform={`translate(${to.x - pl.radius * 0.9} ${to.y - pl.radius * 0.9})`} d={`M${-k * 0.5},${-k * 0.5}L${k * 0.5},${k * 0.5}M${k * 0.5},${-k * 0.5}L${-k * 0.5},${k * 0.5}`} stroke="#9aa3b2" strokeWidth={k * 0.22} /> : null}
            </g>
          );
        })}
      </svg>
      <div className="absolute bottom-3 right-3 flex flex-col gap-1">
        <button type="button" onClick={() => zoom(0.75)} className="size-9 rounded-xl border border-border bg-surface text-lg text-fg" aria-label="Zoom in">+</button>
        <button type="button" onClick={() => zoom(1.33)} className="size-9 rounded-xl border border-border bg-surface text-lg text-fg" aria-label="Zoom out">−</button>
        <button type="button" onClick={() => setView(null)} className="size-9 rounded-xl border border-border bg-surface text-xs text-fg" aria-label="Show everything">All</button>
      </div>
    </div>
  );
}
