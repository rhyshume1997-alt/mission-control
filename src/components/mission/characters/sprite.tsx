import { useEffect, useRef, useState } from "react";
import { CHARACTER_BASE, frameAt, resolveVisual, type CharacterId, type CharacterManifest, type CharacterState, type VisualOptions } from "@/lib/mission/characters/manifest";
import { subscribe } from "./clock";
import "./characters.css";

/** Small status glyphs, decorative only. The accessible description is the label. */
const signals: Partial<Record<CharacterState, string>> = {
  sleep: "Zz", wake: "!", think: "?", type: "⌨", read: "▤", research: "⌕", draw: "✎", build: "⚙", review: "✓?", pass: "→", receive: "←", task: "!",
  celebrate: "✓", frustrated: "!", mistake: "!", confused: "?", wait: "···", wave: "✋",
};

export type SpriteProps = {
  manifest: CharacterManifest;
  id: CharacterId;
  state: CharacterState;
  size: number;
  facing?: "left" | "right";
  /** Multiplier on procedural motion durations (the character's pace, times any lab speed). */
  pace?: number;
  options: VisualOptions;
  /** Accessible description, for example "Claude: working on a task". */
  label: string;
  /** Bumped to replay a one-shot state. */
  replay?: number;
  showSignal?: boolean;
  dimmed?: boolean;
};

/**
 * One character. Frame strips are stepped from the shared clock with each frame's own duration, and only while the
 * sprite is on screen. Everything else is a single image with a scoped CSS motion. Any image failure falls back to the
 * still; if that fails too, the sprite shows the character's initial so the layout never breaks.
 */
export function CharacterSprite({ manifest, id, state, size, facing = "right", pace = 1, options, label, replay = 0, showSignal = true, dimmed = false }: SpriteProps) {
  const c = manifest.characters[id]!;
  const spec = manifest.states[state]!;
  const visual = resolveVisual(manifest, id, state, options);
  const root = useRef<HTMLSpanElement>(null);
  const strip = useRef<HTMLSpanElement>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const [lost, setLost] = useState(false);
  const src = visual.kind === "image" ? (broken === visual.src ? c.still : visual.src) : null;

  useEffect(() => { setBroken(null); setLost(false); }, [id, state]);

  useEffect(() => {
    if (visual.kind !== "strip" || !strip.current || !root.current) return;
    const a = visual.animation;
    const el = strip.current;
    const start = performance.now();
    let last = -1;
    let unsubscribe: (() => void) | null = null;
    const tick = (now: number) => {
      const f = frameAt(a, (now - start) / Math.max(0.25, pace));
      if (f !== last) { last = f; el.style.backgroundPositionX = a.frames > 1 ? `${(f / (a.frames - 1)) * 100}%` : "0%"; }
    };
    tick(start);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) unsubscribe ??= subscribe(tick);
      else { unsubscribe?.(); unsubscribe = null; }
    });
    observer.observe(root.current);
    return () => { observer.disconnect(); unsubscribe?.(); };
  }, [visual.kind === "strip" ? visual.animation.sheet : "", pace, replay]);

  const style = {
    "--mcc-size": `${size}px`,
    "--mcc-accent": c.colour,
    "--mcc-scale": String(c.scale),
    "--mcc-speed": `${Math.round(spec.durationMs * pace)}ms`,
    "--mcc-repeat": spec.loop ? "infinite" : "1",
  } as React.CSSProperties;
  const glyph = showSignal ? signals[state] : undefined;

  return (
    <span ref={root} className="mcc" data-facing={facing} data-dimmed={dimmed || undefined} style={style} role="img" aria-label={label}>
      <span className="mcc-shadow" aria-hidden="true" />
      <span className="mcc-flip" aria-hidden="true">
        {lost ? (
          <span className="mcc-missing">{c.name.slice(0, 1)}</span>
        ) : visual.kind === "strip" ? (
          <span
            ref={strip}
            key={`${visual.animation.sheet}-${replay}`}
            className="mcc-strip"
            style={{ backgroundImage: `url(${CHARACTER_BASE}${visual.animation.sheet})`, backgroundSize: `${visual.animation.frames * 100}% 100%` }}
          />
        ) : (
          <img
            key={`${src}-${replay}`}
            className="mcc-actor"
            data-motion={visual.motion ?? undefined}
            src={`${CHARACTER_BASE}${src}`}
            alt=""
            draggable={false}
            decoding="async"
            width={256}
            height={256}
            onError={() => { if (src !== c.still) setBroken(visual.src); else setLost(true); }}
          />
        )}
      </span>
      {glyph && <span className="mcc-signal" aria-hidden="true">{glyph}</span>}
    </span>
  );
}
