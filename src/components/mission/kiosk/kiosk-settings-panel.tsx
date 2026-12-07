import { Maximize2, Minimize2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DIM_LEVELS, PANEL_IDS, PANEL_LABELS, type KioskSettings } from "@/lib/mission/kiosk/settings";
import { wakeText, type WakeStatus } from "@/lib/mission/kiosk/wake-lock";

const field = "h-12 rounded-xl border border-border bg-surface px-3 text-base";
const row = "flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-4";

/** A number box that lets the owner type freely and applies (and clamps) the value when they leave it. */
function NumberField({ id, value, min, max, onCommit }: { id: string; value: number; min: number; max: number; onCommit: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return <input id={id} type="number" inputMode="numeric" min={min} max={max} className={`${field} w-28`} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => { const n = Number(text); if (text.trim() !== "" && Number.isFinite(n)) onCommit(n); else setText(String(value)); }} />;
}

function Toggle({ label, on, onChange, hint }: { label: string; on: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className={`${row} min-h-14 cursor-pointer`}>
      <span><span className="block text-base font-medium">{label}</span>{hint ? <span className="block text-sm text-muted">{hint}</span> : null}</span>
      <input type="checkbox" className="size-7" checked={on} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/** Settings for this device only. They live in this browser's localStorage and hold nothing secret. */
export function KioskSettingsPanel({ settings, set, wake, retryWake, fullscreen, toggleFullscreen, onClose }: {
  settings: KioskSettings;
  set: (patch: Partial<KioskSettings>) => void;
  wake: WakeStatus;
  retryWake: () => void;
  fullscreen: boolean;
  toggleFullscreen: () => void;
  onClose: () => void;
}) {
  const togglePanel = (id: (typeof PANEL_IDS)[number]) => {
    const has = settings.panels.includes(id);
    if (has && settings.panels.length === 1) return; // at least one panel stays on
    set({ panels: PANEL_IDS.filter((p) => (p === id ? !has : settings.panels.includes(p))) });
  };
  const root = useRef<HTMLElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  // Focus moves into the dialog, stays inside it, Escape closes it, and focus returns to what opened it.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    done.current?.focus();
    return () => opener?.focus?.();
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); onClose(); return; }
    if (e.key !== "Tab" || !root.current) return;
    const items = [...root.current.querySelectorAll<HTMLElement>("button, input, select, [href], [tabindex]:not([tabindex='-1'])")].filter((el) => !(el as HTMLInputElement).disabled);
    if (!items.length) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  return (
    <section ref={root} role="dialog" aria-modal="true" aria-label="Kiosk settings" onKeyDown={onKeyDown} className="fixed inset-0 z-[80] overflow-y-auto bg-bg p-4">
      <div className="mx-auto grid max-w-2xl gap-3">
        <header className="flex items-center justify-between gap-3">
          <div><h2 className="text-xl font-medium">Kiosk settings</h2><p className="text-sm text-muted">Saved on this tablet only. Nothing secret is stored.</p></div>
          <button ref={done} type="button" className="h-12 rounded-xl bg-accent-fill px-5 text-base text-accent-fg" onClick={onClose}>Done</button>
        </header>

        <div className={row}>
          <span><span className="block text-base font-medium">Full screen</span><span className="block text-sm text-muted">Hides the browser bars. Adding to the home screen does the same for good.</span></span>
          <button type="button" className={`${field} inline-flex items-center gap-2`} onClick={toggleFullscreen}>{fullscreen ? <Minimize2 className="size-5" /> : <Maximize2 className="size-5" />}{fullscreen ? "Leave full screen" : "Go full screen"}</button>
        </div>

        <Toggle label="Keep the screen awake" on={settings.wakeLock} onChange={(wakeLock) => set({ wakeLock })} hint={wakeText(wake)} />
        {settings.wakeLock && (wake === "refused" || wake === "off") ? <button type="button" className={field} onClick={retryWake}>Try keeping awake again</button> : null}

        <fieldset className={`${row} grid`}>
          <legend className="sr-only">Panels</legend>
          <p className="text-base font-medium">Panels shown and rotated</p>
          <div className="flex flex-wrap gap-2">
            {PANEL_IDS.map((id) => (
              <label key={id} className="flex min-h-12 items-center gap-2 rounded-xl border border-border px-3 text-base">
                <input type="checkbox" className="size-6" checked={settings.panels.includes(id)} onChange={() => togglePanel(id)} /> {PANEL_LABELS[id]}
              </label>
            ))}
          </div>
        </fieldset>
        <Toggle label="Rotate between panels" on={settings.rotate} onChange={(rotate) => set({ rotate })} hint="A touch pauses rotation, then it resumes." />
        <div className={row}>
          <label htmlFor="k-rot" className="text-base">Seconds on each panel</label>
          <NumberField id="k-rot" value={settings.rotateSeconds} min={10} max={300} onCommit={(n) => set({ rotateSeconds: n })} />
        </div>
        <div className={row}>
          <label htmlFor="k-pause" className="text-base">Resume rotation after a touch (seconds)</label>
          <NumberField id="k-pause" value={settings.pauseAfterTouchSeconds} min={10} max={600} onCommit={(n) => set({ pauseAfterTouchSeconds: n })} />
        </div>

        <Toggle label="Dim at night" on={settings.dimEnabled} onChange={(dimEnabled) => set({ dimEnabled })} hint="A dark layer over the screen between these times. Touch to brighten briefly." />
        <div className={row}>
          <label htmlFor="k-start" className="text-base">Dim from</label>
          <input id="k-start" type="time" className={field} value={settings.dimStart} onChange={(e) => { if (e.target.value) set({ dimStart: e.target.value }); }} />
          <label htmlFor="k-end" className="text-base">until</label>
          <input id="k-end" type="time" className={field} value={settings.dimEnd} onChange={(e) => { if (e.target.value) set({ dimEnd: e.target.value }); }} />
        </div>
        <div className={row}>
          <span className="text-base">How dark</span>
          <div role="group" aria-label="Dim level" className="flex gap-2">
            {DIM_LEVELS.map((level) => (
              <button key={level} type="button" aria-pressed={settings.dimLevel === level} className={`${field} capitalize ${settings.dimLevel === level ? "bg-accent-fill text-accent-fg" : ""}`} onClick={() => set({ dimLevel: level })}>{level}</button>
            ))}
          </div>
        </div>
        <div className={row}>
          <label htmlFor="k-wake" className="text-base">A touch brightens the screen for (seconds)</label>
          <NumberField id="k-wake" value={settings.wakeTouchSeconds} min={5} max={120} onCommit={(n) => set({ wakeTouchSeconds: n })} />
        </div>
      </div>
    </section>
  );
}
