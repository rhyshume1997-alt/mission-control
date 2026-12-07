import { useEffect, useRef, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { CHARACTER_BASE, characterIds, frameAt, isoDirections, stateIds, type Animation, type CharacterManifest } from "@/lib/mission/characters/manifest";
import { PACK_V02_BASE, packDirections, parsePackManifest, usesPack, type PackManifest } from "@/lib/mission/characters/pack-v02";
import { subscribe } from "./clock";
import type { OfficePack } from "@/lib/mission/characters/office-pack";
import { loadOfficePacks } from "./office-pack-loader";

const directionName = { se: "south-east", ne: "north-east" } as const;
const mirrorName = { se: "south-west (mirrored)", ne: "north-west (mirrored)" } as const;

/** One directional strip, played from the shared clock with its own frame durations; optionally mirrored. Drawn at
 * `size` px tall, as wide as its frames are (a wide cell keeps room for an "!" beside the head). */
function Strip({ a, mirrored, size, label, reducedMotion }: { a: Animation; mirrored: boolean; size: number; label: string; reducedMotion: boolean }) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = el.current;
    if (!node || reducedMotion) return;
    const start = performance.now();
    let last = -1;
    return subscribe((now) => {
      // One-shot strips (sitting down) replay after a pause, so they can be watched.
      const total = a.durationMs.reduce((n, d) => n + d, 0);
      const t = a.loop ? now - start : (now - start) % (total + 900);
      const f = frameAt(a, t);
      if (f !== last) { last = f; node.style.backgroundPositionX = a.frames > 1 ? `${(f / (a.frames - 1)) * 100}%` : "0%"; }
    });
  }, [a, reducedMotion]);
  return (
    <span
      ref={el}
      role="img"
      aria-label={label}
      className="mcc-strip inline-block rounded-lg bg-[#d9b98f]"
      style={{ width: Math.round((size * a.frameSize[0]) / a.frameSize[1]), height: size, backgroundImage: `url(${CHARACTER_BASE}${a.sheet})`, backgroundSize: `${a.frames * 100}% 100%`, transform: mirrored ? "scaleX(-1)" : undefined }}
    />
  );
}

/**
 * The isometric office's directional frames, for the lab: every strip a character has, as drawn (south-east,
 * north-east) and mirrored (south-west, north-west), exactly as the isometric office shows them. Characters and states
 * without frames say so; the office shows their still instead, never a faked animation.
 */
export function IsoFramesPreview({ manifest, reducedMotion }: { manifest: CharacterManifest; reducedMotion: boolean }) {
  const rows = characterIds.flatMap((id) => stateIds.flatMap((state) => {
    const dirs = manifest.characters[id]!.states?.[state]?.directions;
    return dirs ? [{ id, state, dirs }] : [];
  }));
  const without = characterIds.filter((id) => !rows.some((r) => r.id === id)).map((id) => manifest.characters[id]!.name);
  return (
    <Panel title="Isometric frames (directional strips)">
      <p className="mb-3 max-w-3xl text-sm text-muted">
        Frames made by the asset pipeline (docs/ASSET-PIPELINE.md). Only south-east and north-east are drawn; the west-facing views are
        the same frames mirrored. {reducedMotion ? "Reduced motion is on, so each shows its first frame." : ""}
      </p>
      {rows.length === 0 && <p className="text-sm">No directional frames yet: frames missing for every character.</p>}
      <div className="space-y-4">
        {rows.map(({ id, state, dirs }) => (
          <section key={`${id}-${state}`} data-testid={`iso-frames-${id}-${state}`}>
            <h3 className="text-sm font-medium">{manifest.characters[id]!.name}: {state}</h3>
            <div className="mt-1 flex flex-wrap gap-3">
              {isoDirections.map((d) => {
                const a = dirs[d];
                if (!a) return <p key={d} className="self-center text-xs text-muted">{directionName[d]}: frames missing</p>;
                return [false, true].map((mirrored) => (
                  <figure key={`${d}-${mirrored}`} className="flex flex-col items-center text-xs">
                    <Strip a={a} mirrored={mirrored} size={112} reducedMotion={reducedMotion} label={`${manifest.characters[id]!.name}, ${state}, ${mirrored ? mirrorName[d] : directionName[d]}`} />
                    <figcaption className="mt-1">{mirrored ? mirrorName[d] : directionName[d]} · {a.frames} frames</figcaption>
                  </figure>
                ));
              })}
            </div>
            <p className="mt-1 text-xs text-muted">{[...new Set(Object.values(dirs).map((a) => a!.kind).filter(Boolean))].join("; ")}</p>
          </section>
        ))}
      </div>
      {without.length > 0 && <p className="mt-3 text-sm text-muted">No directional frames yet: {without.join(", ")}. The isometric office uses their own frames where they have any (Sys's walk) and otherwise their still, mirrored for left; never a faked walk.</p>}
      <PackSummary manifest={manifest} />
    </Panel>
  );
}

/** Which clips the owner's animation pack v0.2 has for each character, and what the isometric office does with them. */
function PackSummary({ manifest }: { manifest: CharacterManifest }) {
  const [pack, setPack] = useState<PackManifest | null | "error">(null);
  const [v03, setV03] = useState<OfficePack | null>(null);
  useEffect(() => {
    let live = true;
    fetch(`${PACK_V02_BASE}manifest.json`).then((r) => r.json()).then((j) => { if (live) setPack(parsePackManifest(j)); }).catch(() => { if (live) setPack("error"); });
    void loadOfficePacks().then((p) => { if (live) setV03(p.office); });
    return () => { live = false; };
  }, []);
  if (pack === null) return null;
  if (pack === "error") return <p className="mt-4 text-sm">Animation pack v0.2 could not be read, so the office uses v0.1 for everyone.</p>;
  const name = (id: (typeof characterIds)[number]) => manifest.characters[id]!.name;
  return (
    <section className="mt-5" data-testid="iso-pack-v02">
      <h3 className="text-sm font-medium">Animation pack v0.2 (provisional, from the owner)</h3>
      <ul className="mt-1 space-y-1 text-sm">
        {characterIds.map((id) => {
          const c = pack.characters[id];
          const clips = Object.keys(c?.clips ?? {});
          const kinds = ["walk", "stand", "sit", "seated", "type", "standup"];
          const missing = kinds.flatMap((k) => (k === "walk" || k === "stand" ? packDirections : (["NE", "NW"] as const)).map((d) => `${k}_${d}`)).filter((n) => !clips.includes(n));
          const mirrored = clips.filter((n) => c!.clips[n]!.mirrored);
          return (
            <li key={id} data-testid={`iso-pack-${id}`}>
              <strong>{name(id)}:</strong>{" "}
              {usesPack(pack, id)
                ? `the isometric office uses the pack: ${clips.length} clips (walk and stand in four directions; sit, seated, typing and standing up facing north-east and north-west${mirrored.length ? `; ${mirrored.length} of them are mirrored in the pack` : ""}).${missing.length ? ` Frames missing: ${missing.join(", ")}.` : ""} Typing plays only while a task is recorded.`
                : v03?.[id]?.source === "v0.3" && v03[id]!.drives
                  ? `pack v0.2 has only ${clips.join(", ") || "nothing"} for this character, so the isometric office uses pack v0.3 (rigged animation, ${Object.keys(v03[id]!.clips).length} clips); see the clip registry.`
                  : clips.length
                    ? `only ${clips.join(", ")} in the pack; the office keeps v0.1, and walking shows a still marked "frames missing".`
                    : `not in the pack; the office keeps v0.1.`}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
