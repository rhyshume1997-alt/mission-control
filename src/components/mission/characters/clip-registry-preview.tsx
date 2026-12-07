import { useEffect, useRef, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { characterIds, type CharacterId, type CharacterManifest } from "@/lib/mission/characters/manifest";
import { PACK_V02_BASE, parsePackManifest, type PackManifest } from "@/lib/mission/characters/pack-v02";
import { buildRegistry, coverage, registryRows, type ClipInfo, type ClipLabel, type ClipRegistry } from "@/lib/mission/characters/clip-registry";
import { subscribe } from "./clock";

type AtlasFrame = { frame: { x: number; y: number; w: number; h: number } };
type Atlas = { frames: Record<string, AtlasFrame>; meta: { image: string; size: { w: number; h: number } } };

const labelClass: Record<ClipLabel, string> = {
  "original frames": "text-fg",
  "rigged animation": "text-fg",
  "procedural effect": "text-warn",
  "missing": "text-muted",
};

/** One clip played from its character's atlas, on the shared clock, with its own frame durations. */
function ClipPlayer({ atlas, base, clip, frameIds, durations, size, reducedMotion, label }: {
  atlas: Atlas; base: string; clip: ClipInfo; frameIds: string[]; durations: number[]; size: number; reducedMotion: boolean; label: string;
}) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const k = size / 256;
    const show = (i: number) => {
      const f = atlas.frames[frameIds[i]!]?.frame;
      if (f) node.style.backgroundPosition = `-${f.x * k}px -${f.y * k}px`;
    };
    show(0);
    if (reducedMotion || frameIds.length < 2) return;
    const start = performance.now();
    const total = durations.reduce((n, d) => n + d, 0);
    let last = -1;
    return subscribe((now) => {
      // One-shot clips replay after a pause, so they can be watched.
      let t = clip.loop ? (now - start) % total : (now - start) % (total + 900);
      let i = 0;
      while (i < durations.length - 1 && t >= durations[i]!) { t -= durations[i]!; i++; }
      if (i !== last) { last = i; show(i); }
    });
  }, [atlas, clip, frameIds, durations, size, reducedMotion]);
  const k = size / 256;
  return (
    <span
      ref={el}
      role="img"
      aria-label={label}
      className="inline-block rounded bg-[#d9b98f]"
      style={{ width: size, height: size, backgroundImage: `url(${base}${atlas.meta.image})`, backgroundSize: `${atlas.meta.size.w * k}px ${atlas.meta.size.h * k}px` }}
    />
  );
}

/**
 * The Character lab's view of the clip registry (clip-registry.ts): every clip the office can use, for every character,
 * from the animation pack's manifest. Each row says its direction, frame count, frame rate, anchor, whether it loops
 * or plays once, and how it was made (original frames, rigged animation or procedural effect); a slot with no clip says
 * "not produced yet". New clips from the art pipeline appear here with no code change.
 */
export function ClipRegistryPreview({ manifest, reducedMotion }: { manifest: CharacterManifest; reducedMotion: boolean }) {
  const [pack, setPack] = useState<PackManifest | null | "error">(null);
  const [atlases, setAtlases] = useState<Partial<Record<CharacterId, Atlas>>>({});
  useEffect(() => {
    let live = true;
    fetch(`${PACK_V02_BASE}manifest.json`).then((r) => r.json()).then((j) => {
      if (!live) return;
      const m = parsePackManifest(j);
      setPack(m);
      for (const id of characterIds) {
        const atlas = m.characters[id]?.atlas;
        if (!atlas) continue;
        fetch(`${PACK_V02_BASE}${atlas}`).then((r) => r.json()).then((a: Atlas) => { if (live) setAtlases((x) => ({ ...x, [id]: a })); }).catch(() => {});
      }
    }).catch(() => { if (live) setPack("error"); });
    return () => { live = false; };
  }, []);
  if (pack === null) return <Panel title="Clip registry"><p className="text-sm text-muted">Reading the animation pack…</p></Panel>;
  if (pack === "error") return <Panel title="Clip registry"><p className="text-sm">The animation pack could not be read, so the office uses v0.1 for everyone.</p></Panel>;
  const registry: ClipRegistry = buildRegistry(pack);
  return (
    <Panel title="Clip registry (animation pack)">
      <p className="mb-3 max-w-3xl text-sm text-muted">
        Every clip the office can use, per character, read from the pack's manifest. A character with a walk clip is drawn from the pack;
        the others keep v0.1, and a missing clip is never faked. {reducedMotion ? "Reduced motion is on, so each shows its first frame." : ""}
      </p>
      <div className="space-y-2">
        {characterIds.map((id) => {
          const cov = coverage(registry, id);
          const rows = registryRows(registry, id);
          const atlas = atlases[id];
          const atlasPath = registry[id].atlas;
          const base = atlasPath ? `${PACK_V02_BASE}${atlasPath.slice(0, atlasPath.lastIndexOf("/") + 1)}` : "";
          return (
            <details key={id} className="rounded-xl border border-border p-2" data-testid={`clip-registry-${id}`}>
              <summary className="cursor-pointer text-sm font-medium">
                {manifest.characters[id]!.name}: {cov.produced} of {cov.of} clips produced{registry[id].atlas ? "" : " (no atlas)"}
              </summary>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-xs">
                  <thead><tr className="text-muted"><th className="py-1">Clip</th><th>Direction</th><th>Frames</th><th>fps</th><th>Anchor</th><th>Plays</th><th>Made as</th><th>Preview</th><th>Use</th></tr></thead>
                  <tbody>
                    {rows.map((row) => {
                      const name = row.kind === "missing" ? `${row.action}_${row.direction}` : row.clip.name;
                      if (row.kind === "missing") {
                        return (
                          <tr key={name} className="border-t border-border text-muted" data-clip={name} data-label="missing">
                            <td className="py-1 font-mono">{name}</td><td>{row.direction}</td><td colSpan={4}>not produced yet</td><td className={labelClass.missing}>missing</td><td /><td>{row.use}</td>
                          </tr>
                        );
                      }
                      const c = row.clip;
                      const src = pack.characters[id]!.clips[c.name]!;
                      return (
                        <tr key={name} className="border-t border-border" data-clip={name} data-label={c.method}>
                          <td className="py-1 font-mono">{name}</td>
                          <td>{c.direction ?? "front"}</td>
                          <td>{c.frames}</td>
                          <td>{c.fps}</td>
                          <td>{c.anchor.join(", ")}</td>
                          <td>{c.loop ? "loop" : "once"}{c.mirrored ? ", mirrored" : ""}</td>
                          <td className={labelClass[c.method]}>{c.method}</td>
                          <td>{atlas ? <ClipPlayer atlas={atlas} base={base} clip={c} frameIds={src.frameIds} durations={src.durationMs} size={56} reducedMotion={reducedMotion} label={`${manifest.characters[id]!.name}, ${name}`} /> : "…"}</td>
                          <td>{row.use}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          );
        })}
      </div>
    </Panel>
  );
}
