import { useEffect, useRef } from "react";
import { Panel } from "@/components/mission/bits";
import { CHARACTER_BASE, frameAt, type Animation } from "@/lib/mission/characters/manifest";
import { subscribe } from "./clock";

/** Sys's frames converted from the reference sheet (public/characters/v0.1/sys/README.md). Provisional until approved. */
const strips: { name: string; animation: Animation }[] = [
  { name: "Idle", animation: { frames: 6, frameSize: [138, 138], durationMs: [400, 400, 400, 400, 400, 400], loop: true, sheet: "sys/sys-idle.png" } },
  { name: "Walk", animation: { frames: 6, frameSize: [138, 138], durationMs: [117, 117, 117, 117, 117, 117], loop: true, sheet: "sys/sys-walk.png" } },
  { name: "Patrol", animation: { frames: 6, frameSize: [138, 138], durationMs: [150, 150, 150, 150, 150, 150], loop: true, sheet: "sys/sys-patrol.png" } },
];

function Strip({ animation, size }: { animation: Animation; size: number }) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const start = performance.now();
    let last = -1;
    return subscribe((now) => {
      const f = frameAt(animation, now - start);
      if (f !== last && el.current) { last = f; el.current.style.backgroundPositionX = `${(f / (animation.frames - 1)) * 100}%`; }
    });
  }, [animation]);
  return (
    <span
      ref={el}
      role="img"
      aria-label="Sys"
      className="block"
      style={{ width: size, height: size, backgroundImage: `url(${CHARACTER_BASE}${animation.sheet})`, backgroundSize: `${animation.frames * 100}% 100%`, backgroundRepeat: "no-repeat" }}
    />
  );
}

export function SysPreview() {
  return (
    <Panel title="Sys frames (provisional, converted from the reference sheet)">
      <p className="mb-3 max-w-3xl text-sm text-muted">
        Real frame animations cut from the owner's reference sheet by a script, not yet approved for the office. Judge the
        edges, the ground line and the step. Known limit: the sheet draws Sys taller standing than walking.
      </p>
      <div className="flex flex-wrap gap-6">
        {strips.map((s) => (
          <figure key={s.name} className="text-center">
            <div className="rounded-xl border border-border bg-[#5b4636] p-2"><Strip animation={s.animation} size={160} /></div>
            <figcaption className="mt-1 text-sm">{s.name} · {s.animation.frames} frames</figcaption>
          </figure>
        ))}
      </div>
    </Panel>
  );
}
