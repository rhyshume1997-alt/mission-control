import { useEffect, useMemo, useState } from "react";
import { Panel } from "@/components/mission/bits";
import { characterIds, type CharacterId, type CharacterManifest } from "@/lib/mission/characters/manifest";
import type { CharacterStatus } from "@/lib/mission/characters/office-state";
import type { ReadingStamps } from "@/lib/mission/characters/office-behaviour";
import { OfficeScene, type OfficeRenderer } from "./office-page";

const field = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";

/** Made-up statuses for the lab only. The real office takes its statuses from Mission Control's records. */
const scenarios = {
  available: "Everyone available (idle characters stroll)",
  oneLive: "Claude on a simulated task, the rest available",
  review: "Claude and Gemini at the table, the rest available",
  disconnected: "Everyone disconnected (asleep, nobody moves)",
  approval: "Claude waiting for a simulated approval, the rest available",
  mixed: "Mixed: Claude on a simulated task, ChatGPT awaiting approval, Grok not connected, simulated readings for Sys",
  ozoTask: "Ozo on a simulated task (his provisional frames), the rest available",
} as const;
type Scenario = keyof typeof scenarios;

function simulated(scenario: Scenario): CharacterStatus[] {
  const base = (id: CharacterId): CharacterStatus => ({
    id, presence: "available", state: "idle", reason: "Simulated: available.", place: "station", taskId: null, partner: null, oneShot: null,
    counts: { running: 0, waiting: 0, queued: 0 },
  });
  return characterIds.map((id) => {
    const s = base(id);
    if (scenario === "disconnected") return { ...s, presence: "disconnected", state: "sleep", reason: "Simulated: disconnected.", place: "rest" };
    if (scenario === "ozoTask" && id === "ozo") return { ...s, presence: "live", state: "type", reason: "Simulated task.", taskId: "simulated" };
    if ((scenario === "oneLive" || scenario === "mixed") && id === "claude") return { ...s, presence: "live", state: "type", reason: "Simulated task.", taskId: "simulated" };
    if ((scenario === "approval" && id === "claude") || (scenario === "mixed" && id === "chatgpt")) return { ...s, presence: "live", state: "wait", reason: "Simulated: waiting for approval.", place: "approvals", taskId: "simulated" };
    if (scenario === "mixed" && id === "grok") return { ...s, presence: "not_connected", reason: "Simulated: not connected.", place: "rest" };
    if (scenario === "review" && (id === "claude" || id === "gemini")) {
      return { ...s, presence: "live", state: id === "claude" ? "type" : "review", reason: "Simulated review.", place: "collab", taskId: "simulated", partner: id === "claude" ? "gemini" : "claude" };
    }
    return s;
  });
}

/** The real office scene driven by made-up statuses, so movement can be checked without any agent running. */
export function OfficeSimPreview({ manifest }: { manifest: CharacterManifest }) {
  const [scenario, setScenario] = useState<Scenario>("available");
  const [timeScale, setTimeScale] = useState(8);
  // ?renderer=canvas, pixi or iso opens that renderer directly (used by scripts/office-bench.mjs).
  const [renderer, setRenderer] = useState<OfficeRenderer>("dom");
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get("renderer");
    if (asked === "canvas" || asked === "pixi" || asked === "iso") setRenderer(asked);
  }, []);
  const statuses = useMemo(() => simulated(scenario), [scenario]);
  // Simulated monitoring readings for Sys (mixed situation only): a first one sets the baseline, a new one follows three
  // seconds later and then one every 40 seconds of office time, so his look at his screens can be checked.
  const [readings, setReadings] = useState<ReadingStamps | null>(null);
  useEffect(() => {
    if (scenario !== "mixed") { setReadings(null); return; }
    let n = 0;
    const tick = () => setReadings({ monitoring: Date.UTC(2026, 0, 1) + n++ * 30_000, windows: null });
    tick();
    let interval = 0;
    const first = window.setTimeout(() => { tick(); interval = window.setInterval(tick, 40_000 / timeScale); }, 3_000);
    return () => { window.clearTimeout(first); window.clearInterval(interval); };
  }, [scenario, timeScale]);
  const pendingApprovals = statuses.filter((s) => s.place === "approvals").length;
  return (
    <Panel title="Office movement test (simulated)">
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <label className="text-sm">Situation
          <select className={field} value={scenario} onChange={(e) => setScenario(e.target.value as Scenario)} data-testid="sim-scenario">
            {Object.entries(scenarios).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="text-sm">Time
          <select className={field} value={timeScale} onChange={(e) => setTimeScale(Number(e.target.value))} data-testid="sim-time">
            {[1, 4, 8, 16].map((n) => <option key={n} value={n}>{n === 1 ? "Real time" : `${n}× faster`}</option>)}
          </select>
        </label>
        <label className="text-sm">Renderer
          <select className={field} value={renderer} onChange={(e) => setRenderer(e.target.value as OfficeRenderer)} data-testid="sim-renderer">
            <option value="dom">DOM sprites (the office today)</option>
            <option value="canvas">Canvas 2D (comparison)</option>
            <option value="pixi">PixiJS, WebGL (comparison)</option>
            <option value="iso">Isometric, PixiJS (prototype)</option>
          </select>
        </label>
        <p className="max-w-2xl text-sm text-muted">The same simulation as the office, fed made-up statuses. Idle characters stroll every one to two minutes in real time; walking speed is unchanged when time runs faster.</p>
      </div>
      <OfficeScene manifest={manifest} statuses={statuses} snapshot={null} onOpen={() => {}} label="Simulated office movement test" timeScale={timeScale} renderer={renderer} readings={readings} pendingApprovals={pendingApprovals} />
    </Panel>
  );
}
