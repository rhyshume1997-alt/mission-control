import { useState } from "react";
import { Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { characterIds, directionSummary, resolveVisual, stateIds, type CharacterId, type CharacterState, type VisualOptions } from "@/lib/mission/characters/manifest";
import { cast } from "@/lib/mission/characters/cast";
import { CharacterSprite } from "./sprite";
import { useCharacterManifest, useReducedMotion } from "./use-manifest";
import { clockSubscribers } from "./clock";
import { OfficeSimPreview } from "./office-sim-preview";
import { IsoFramesPreview } from "./iso-frames-preview";
import { ClipRegistryPreview } from "./clip-registry-preview";
import { SysPreview } from "./sys-preview";

const field = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";
const qualityText = {
  "dedicated": "Dedicated frame animation",
  "idle-loop": "Idle frame loop",
  "dedicated-preview": "Idle loop (animated preview)",
  "key-pose": "Single key pose with procedural motion",
  "procedural": "Procedural stand-in: not a frame animation",
  "frames-missing": "Frames missing: a plain still, never a fake walk",
  "still": "Still image",
} as const;

/**
 * The character laboratory. Everything here is a simulated preview driven by these controls. Nothing reads or changes
 * agent activity.
 */
export function CharacterLabPage() {
  const { manifest, error } = useCharacterManifest();
  const systemReduced = useReducedMotion();
  const [state, setState] = useState<CharacterState>("idle");
  const [size, setSize] = useState(128);
  const [facing, setFacing] = useState<"left" | "right">("right");
  const [speed, setSpeed] = useState(1);
  const [idleSource, setIdleSource] = useState<NonNullable<VisualOptions["idleSource"]>>("default");
  const [poses, setPoses] = useState(false);
  const [strips, setStrips] = useState(false);
  const [forceReduced, setForceReduced] = useState(false);
  const [light, setLight] = useState(false);
  const [replay, setReplay] = useState(0);
  const [walker, setWalker] = useState<CharacterId>("claude");
  const [walkAt, setWalkAt] = useState<"left" | "right">("left");
  const [walking, setWalking] = useState(false);
  const reducedMotion = systemReduced || forceReduced;
  const options: VisualOptions = { reducedMotion, idleSource, experimentalPoses: poses, preferStrip: strips };

  const walk = () => {
    setWalking(true);
    setWalkAt((at) => (at === "left" ? "right" : "left"));
  };
  const laneSeconds = 6 / cast[walker].walkSpeed;

  return (
    <div className="space-y-4">
      <div role="note" className="sticky top-0 z-20 rounded-2xl border border-warn bg-bg/95 px-4 py-2 text-sm font-medium text-warn backdrop-blur">
        Simulated preview: not agent activity. These characters are driven by the controls below, not by any agent.
      </div>
      <header>
        <p className="text-xs uppercase tracking-[0.2em] text-muted">Character lab</p>
        <h1 className="text-2xl font-medium tracking-tight">Preview every character and state</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Character pack {manifest?.version ?? "…"}. Most states use procedural motion until dedicated frame animations exist. Each card says which you are seeing.
        </p>
      </header>
      {error && <p role="alert" className="text-sm text-bad">The character manifest could not be loaded ({error}). Characters cannot be previewed.</p>}

      <Panel title="Controls">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <label className="text-sm">State
            <select className={field} value={state} onChange={(e) => { setState(e.target.value as CharacterState); setReplay((n) => n + 1); }}>
              {stateIds.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className="text-sm">Size: {size}px
            <input className="w-full" type="range" min={48} max={256} step={8} value={size} onChange={(e) => setSize(Number(e.target.value))} />
          </label>
          <label className="text-sm">Speed: {speed.toFixed(2)}×
            <input className="w-full" type="range" min={0.5} max={2} step={0.05} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
          </label>
          <label className="text-sm">Idle source
            <select className={field} value={idleSource} onChange={(e) => setIdleSource(e.target.value as typeof idleSource)}>
              <option value="default">Default (approved)</option>
              <option value="alternate">Alternate test (may drift)</option>
              <option value="still">Still</option>
            </select>
          </label>
          <div className="flex flex-col gap-1 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={poses} onChange={(e) => setPoses(e.target.checked)} />Key poses (Ozo, Claude)</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={strips} onChange={(e) => setStrips(e.target.checked)} />Play idle from frame strip</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={forceReduced} onChange={(e) => setForceReduced(e.target.checked)} />Reduced motion{systemReduced ? " (on in system)" : ""}</label>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setFacing((f) => (f === "left" ? "right" : "left"))}>Face {facing === "left" ? "right" : "left"}</Button>
            <Button type="button" variant="ghost" onClick={() => setReplay((n) => n + 1)}>Replay</Button>
            <Button type="button" variant="ghost" onClick={() => setLight((l) => !l)}>{light ? "Dark" : "Light"} floor</Button>
          </div>
        </div>
        {manifest && (
          <p className="mt-3 text-sm text-muted">
            <span className="font-medium text-fg">{state}</span>: {manifest.states[state]!.meaning}. {manifest.states[state]!.loop ? "Loops" : "Plays once"}, {Math.round(manifest.states[state]!.durationMs * speed)} ms.
            Animation clock subscribers: {clockSubscribers()}.
          </p>
        )}
      </Panel>

      {manifest && (
        <div className={`grid grid-cols-1 gap-3 rounded-3xl p-3 sm:grid-cols-2 xl:grid-cols-4 ${light ? "bg-stone text-fg" : ""}`} data-testid="lab-grid">
          {characterIds.map((id) => {
            const c = manifest.characters[id]!;
            const visual = resolveVisual(manifest, id, state, options);
            return (
              <article key={id} className="flex min-w-0 flex-col items-center rounded-2xl border border-border p-3 text-center">
                <CharacterSprite manifest={manifest} id={id} state={state} size={size} facing={facing} pace={cast[id].pace * speed} options={options} replay={replay} label={`${c.name}, simulated ${state}`} />
                <h2 className="mt-2 font-medium">{c.name} <span className="text-xs opacity-70">{c.role}</span></h2>
                <p className="text-xs opacity-80">{qualityText[visual.quality]}</p>
                <p className="text-xs opacity-80" data-testid={`lab-iso-${id}`}>{directionSummary(manifest, id, state)}</p>
                <p className="mt-1 text-xs opacity-70">{c.designStatus}</p>
                <p className="mt-1 text-xs opacity-70">{cast[id].temperament}</p>
              </article>
            );
          })}
        </div>
      )}

      {manifest && <IsoFramesPreview manifest={manifest} reducedMotion={reducedMotion} />}

      {manifest && <ClipRegistryPreview manifest={manifest} reducedMotion={reducedMotion} />}

      {manifest && <OfficeSimPreview manifest={manifest} />}

      <SysPreview />

      {manifest && (
        <Panel title="Walk test">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm">Character
              <select className={field} value={walker} onChange={(e) => setWalker(e.target.value as CharacterId)}>
                {characterIds.map((id) => <option key={id} value={id}>{manifest.characters[id]!.name}</option>)}
              </select>
            </label>
            <Button type="button" onClick={walk} disabled={walking}>Walk across</Button>
            <p className="text-sm text-muted">{manifest.characters[walker]!.name} walks at {cast[walker].walkSpeed} tiles a second ({laneSeconds.toFixed(1)} s across). The parent moves. {walker === "sys" ? "Sys steps with his own walk frames (converted, provisional)." : "This character has no walk frames yet, so the still glides without a fake step."}</p>
          </div>
          <div className="lab-lane relative mt-3 h-36 overflow-hidden rounded-2xl border border-border bg-[repeating-linear-gradient(90deg,transparent_0_47px,var(--mc-border)_47px_48px)]">
            <div
              className="lab-walker absolute bottom-1"
              data-at={walkAt}
              style={{ transitionDuration: reducedMotion ? "0ms" : `${laneSeconds}s` }}
              onTransitionEnd={() => setWalking(false)}
            >
              <CharacterSprite manifest={manifest} id={walker} state={walking && !reducedMotion ? "walk" : "idle"} size={112} facing={walkAt === "right" ? "right" : "left"} pace={cast[walker].pace} options={options} label={`${manifest.characters[walker]!.name}, simulated walk test`} showSignal={false} />
            </div>
          </div>
        </Panel>
      )}
    </div>
  );
}
