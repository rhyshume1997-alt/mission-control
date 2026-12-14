import { useEffect, useRef, useState } from "react";
import type { UniverseNode } from "@/lib/mission/universe/model";
import { contactFor, crewPortrait, roomRecords, rooms } from "@/lib/mission/universe/habitat";
import { CharacterSprite } from "../../characters/sprite";
import { useCharacterManifest } from "../../characters/use-manifest";

export function Habitat({ world, active, animate, verified, leave }: {
  world: UniverseNode; active: boolean; animate: boolean; verified: boolean; leave: () => void;
}) {
  const [room, setRoom] = useState(active ? 0 : world.badge?.approvals ? 2 : 1);
  const dialog = useRef<HTMLDialogElement>(null);
  const portrait = useRef<HTMLSpanElement>(null);
  const { manifest } = useCharacterManifest();
  const id = world.character!;
  const contact = contactFor(id);
  const [still, pause] = useState(false);
  const flying = animate && !still;
  const rows = roomRecords(world, room);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (!flying) return;
    const animation = portrait.current?.animate(
      [{ transform: "translateY(0)" }, { transform: "translateY(-10px)" }],
      { duration: 1200, easing: "ease-in-out", iterations: Infinity, direction: "alternate" },
    );
    return () => animation?.cancel();
  }, [flying]);
  return <dialog ref={dialog} onCancel={leave} className="m-auto max-h-[80vh] w-[min(92vw,30rem)] space-y-5 overflow-auto rounded-2xl border border-sky-200/25 bg-slate-950/95 p-5 text-slate-100 backdrop:bg-black/30" data-testid="habitat" aria-label={world.label + " station"}>
    <header className="flex flex-wrap items-center gap-3">
      <button type="button" onClick={leave}>Back to orbit</button>
      <strong>{world.label}</strong>
      {animate && <button type="button" onClick={() => pause(!still)}>{still ? "Resume motion" : "Pause motion"}</button>}
      <span>{verified ? world.stateLabel : world.source === "fixture" ? "Fixture data" : "Unverified"}</span>
    </header>
    <div className="space-y-3">
      <span ref={portrait} className="mx-auto block w-28" data-flying={flying}>
        {manifest ? <CharacterSprite manifest={manifest} id={id} state={active ? "type" : "idle"} size={108}
          label={world.label} options={{ reducedMotion: !flying, preferStrip: flying, idleSource: flying ? "default" : "still" }} showSignal={false} />
          : <img src={crewPortrait(id)} alt={world.label} />}
      </span>
      <div className="flex flex-wrap justify-center gap-2" role="group" aria-label="Explore the station">
        {rooms.map((r, i) => <button key={r.label} type="button" aria-pressed={room === i} onClick={() => setRoom(i)}><span>{r.label}</span></button>)}
      </div>
    </div>
    <div className="space-y-3 break-words" aria-live="polite" key={room} tabIndex={0}>
      <div className="flex flex-wrap justify-between gap-2"><strong>{rooms[room]!.title}</strong>
        {verified && contact && <a className="text-sky-200 underline" href={contact.href}>{contact.label} ↗</a>}
      </div>
      {!verified && <p>Read-only preview. No verified activity or direct chat.</p>}
      {verified && !contact && <p>Direct chat is unavailable for this character. No other model will answer in its place.</p>}
      {rows.length ? <ul>{rows.map((row, i) => <li key={i}>{row}</li>)}</ul> : <p>{rooms[room]!.empty}</p>}
    </div>
  </dialog>;
}
