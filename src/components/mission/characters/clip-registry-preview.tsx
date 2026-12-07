import { useEffect, useRef, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { characterIds, type CharacterId, type CharacterManifest } from "@/lib/mission/characters/manifest";
import { coverage, registryFor, registryRows, type ClipInfo, type ClipLabel, type ClipRegistry } from "@/lib/mission/characters/clip-registry";
import type { OfficePack } from "@/lib/mission/characters/office-pack";
import { loadOfficePacks } from "./office-pack-loader";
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
  const [pack, setPack] = useState<OfficePack | null | "error">(null);
  const [atlases, setAtlases] = useState<Partial<Record<CharacterId, Atlas>>>({});
  useEffect(() => {
    let live = true;
    void loadOfficePacks().then(({ v02, v03, office }) => {
      if (!live) return;
      if (!v02 && !v03) { setPack("error"); return; }
      setPack(office);
      for (const id of characterIds) {
        const url = office[id]?.atlasUrl; // the full atlas: the lab shows every clip
        if (!url) continue;
        fetch(url).then((r) => r.json()).then((a: Atlas) => { if (live) setAtlases((x) => ({ ...x, [id]: a })); }).catch(() => {});
      }
    });
    return () => { live = false; };
  }, []);
  if (pack === null) return <Panel title="Clip registry"><p className="text-sm text-muted">Reading the animation packs…</p></Panel>;
  if (pack === "error") return <Panel title="Clip registry"><p className="text-sm">Neither animation pack could be read, so the office uses v0.1 for everyone.</p></Panel>;
  const registry: ClipRegistry = registryFor(pack);
  return (
    <Panel title="Clip registry (animation packs)">
      <p className="mb-3 max-w-3xl text-sm text-muted">
        Every clip the office can use, per character, read from the packs' manifests: pack v0.2 (original frames) for Ozo and Claude, pack v0.3
        (rigged animation) for the others it has. A character with a walk clip is drawn from its pack; the others keep v0.1, and a missing clip
        is never faked. The standard office, which is also the isometric office's fallback, keeps v0.1. {reducedMotion ? "Reduced motion is on, so each shows its first frame." : ""}
      </p>
      <div className="mb-3 max-w-3xl rounded-lg border border-warn px-3 py-2 text-sm" data-testid="clip-registry-notes">
        <p className="font-medium">Known weaknesses in pack v0.3 (provisional, shown as they are)</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          <li>Back views (north-east and north-west) are derived for ChatGPT, Gemini, Grok, Qwen and Meta: there is no approved back art, so the back of the head and body is made from the front art (marked "derived" below). Meta's is the roughest. Sys's back view comes from his approved back turnaround.</li>
          <li>Turns are a squeeze between two views rather than a body turning; the office does not play them yet and simply shows the new view's clip.</li>
          <li>Sitting down lowers the standing figure rather than bending it, and seated and typing are standing figures seen from behind, so at a desk these characters look as if they stand at their chair.</li>
          <li>Reactions, talking, listening, inspecting and sleeping are single front-facing clips. The office uses them in every direction, except sleeping at a desk, where it would face away from the screens.</li>
          <li>Grok's typing frames have no measurable hand, so he is not moved towards his desk when seated.</li>
          <li>No v0.3 character has sofa clips, so on the sofa they keep their v0.1 picture.</li>
        </ul>
      </div>
      <div className="space-y-2">
        {characterIds.map((id) => {
          const cov = coverage(registry, id);
          const rows = registryRows(registry, id);
          const atlas = atlases[id];
          const atlasPath = registry[id].atlas;
          const base = atlasPath ? atlasPath.slice(0, atlasPath.lastIndexOf("/") + 1) : "";
          return (
            <details key={id} className="rounded-xl border border-border p-2" data-testid={`clip-registry-${id}`}>
              <summary className="cursor-pointer text-sm font-medium">
                {manifest.characters[id]!.name}: {cov.produced} of {cov.of} clips produced{registry[id].source ? `, pack ${registry[id].source}` : " (no atlas: v0.1)"}
              </summary>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-xs">
                  <thead><tr className="text-muted"><th className="py-1">Clip</th><th>Direction</th><th>Frames</th><th>fps</th><th>Anchor</th><th>Plays</th><th>Made as</th><th>Preview</th><th>Use</th><th>Pack note</th></tr></thead>
                  <tbody>
                    {rows.map((row) => {
                      const name = row.kind === "missing" ? `${row.action}_${row.direction}` : row.clip.name;
                      if (row.kind === "missing") {
                        return (
                          <tr key={name} className="border-t border-border text-muted" data-clip={name} data-label="missing">
                            <td className="py-1 font-mono">{name}</td><td>{row.direction}</td><td colSpan={4}>not produced yet</td><td className={labelClass.missing}>missing</td><td /><td>{row.use}</td><td />
                          </tr>
                        );
                      }
                      const c = row.clip;
                      const src = pack[id]!.clips[c.name]!;
                      return (
                        <tr key={name} className="border-t border-border" data-clip={name} data-label={c.method} data-derived={c.derived ? "yes" : undefined}>
                          <td className="py-1 font-mono">{name}</td>
                          <td>{c.direction ?? "front"}</td>
                          <td>{c.frames}</td>
                          <td>{c.fps}</td>
                          <td>{c.anchor.join(", ")}</td>
                          <td>{c.loop ? "loop" : "once"}{c.mirrored ? ", mirrored" : ""}</td>
                          <td className={labelClass[c.method]}>{c.method}{c.derived ? ", derived view" : ""}</td>
                          <td>{atlas ? <ClipPlayer atlas={atlas} base={base} clip={c} frameIds={src.frameIds} durations={src.durationMs} size={56} reducedMotion={reducedMotion} label={`${manifest.characters[id]!.name}, ${name}`} /> : "…"}</td>
                          <td>{row.use}</td>
                          <td className="text-muted">{c.note}</td>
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
