/**
 * Operating modes for a shared desktop that is also used for gaming and video editing. A mode decides
 * which AI workloads may be admitted. Admission is advisory: the result never contains an action that
 * changes the machine. There is no process termination, operating-system change or GPU configuration
 * change anywhere in this module, and `actions` is always empty by type.
 */
export const workloads = ["interactive_ai", "batch_ai", "embedding", "agent_run", "evaluation", "maintenance_job"] as const;
export type Workload = (typeof workloads)[number];
export const modeIds = ["gaming", "editing", "ai_development", "overnight_automation", "balanced", "maintenance", "low_resource"] as const;
export type ModeId = (typeof modeIds)[number];

export type Mode = {
  label: string;
  permitted: readonly Workload[];
  /** Local runs allowed at once. */
  maxLocalConcurrency: number;
  /** Fraction of dedicated VRAM kept free for the foreground application. */
  vramReserveFraction: number;
  /** Local hours during which work may start, or null for any time. Wraps past midnight. */
  window: { from: number; to: number } | null;
  allowCloudEscalation: boolean;
  note: string;
};

export const modes: Record<ModeId, Mode> = {
  gaming: { label: "Gaming", permitted: [], maxLocalConcurrency: 0, vramReserveFraction: 1, window: null, allowCloudEscalation: false, note: "No local AI work. The GPU belongs to the game." },
  editing: { label: "Editing", permitted: ["embedding", "maintenance_job"], maxLocalConcurrency: 1, vramReserveFraction: 0.6, window: null, allowCloudEscalation: false, note: "Light background work only, leaving most VRAM to the editor." },
  ai_development: { label: "AI development", permitted: ["interactive_ai", "batch_ai", "embedding", "agent_run", "evaluation"], maxLocalConcurrency: 2, vramReserveFraction: 0.05, window: null, allowCloudEscalation: true, note: "The GPU is available for AI work." },
  overnight_automation: { label: "Overnight automation", permitted: ["batch_ai", "agent_run", "embedding", "evaluation", "maintenance_job"], maxLocalConcurrency: 2, vramReserveFraction: 0.1, window: { from: 23, to: 7 }, allowCloudEscalation: false, note: "Batch work between 23:00 and 07:00 only." },
  balanced: { label: "Balanced", permitted: ["interactive_ai", "embedding", "agent_run"], maxLocalConcurrency: 1, vramReserveFraction: 0.35, window: null, allowCloudEscalation: true, note: "Interactive work with a reserve kept free." },
  maintenance: { label: "Maintenance", permitted: ["maintenance_job", "evaluation"], maxLocalConcurrency: 1, vramReserveFraction: 0.2, window: null, allowCloudEscalation: false, note: "Housekeeping and approved evaluations." },
  low_resource: { label: "Low resource", permitted: [], maxLocalConcurrency: 0, vramReserveFraction: 1, window: null, allowCloudEscalation: false, note: "No local AI work and no background passes. Everything else keeps working." },
};

/**
 * The owner's four plain names for what Ozo's small local model may do. Normal (balanced or AI development) allows it. Creative
 * (the editing mode) and Gaming stop it from loading. Low resource stops it too, and also stops background passes. Any other mode
 * does not permit interactive work, so the local model stays unloaded there as well.
 */
export const ozoLocalPolicy = (mode: ModeId): { allowed: boolean; background: boolean; name: "Normal" | "Creative" | "Gaming" | "Low resource" | "Paused" } => ({
  allowed: modes[mode].permitted.includes("interactive_ai"),
  background: mode !== "low_resource",
  name: mode === "balanced" || mode === "ai_development" ? "Normal" : mode === "editing" ? "Creative" : mode === "gaming" ? "Gaming" : mode === "low_resource" ? "Low resource" : "Paused",
});

export type AdmissionState = {
  vramTotal: number | null;
  vramUsed: number | null;
  /** Local runs already in progress. */
  runningLocal: number;
  /** Local hour of day, 0 to 23. */
  hour: number;
  /** VRAM the new work is estimated to need, if known. */
  estimatedVram?: number | null;
};
export type Admission = { allowed: boolean; reasons: string[]; /** Always empty: admission can only advise. */ actions: readonly [] };

export const inWindow = (hour: number, window: Mode["window"]) =>
  window === null || (window.from <= window.to ? hour >= window.from && hour < window.to : hour >= window.from || hour < window.to);

export function admit(mode: ModeId, workload: Workload, state: AdmissionState): Admission {
  const m = modes[mode];
  const reasons: string[] = [];
  if (!m.permitted.includes(workload)) reasons.push(`${m.label} mode does not permit ${workload.replaceAll("_", " ")} work.`);
  if (state.runningLocal >= m.maxLocalConcurrency) reasons.push(`${m.label} mode allows ${m.maxLocalConcurrency} concurrent local run(s) and ${state.runningLocal} ${state.runningLocal === 1 ? "is" : "are"} running.`);
  if (!inWindow(state.hour, m.window)) reasons.push(`${m.label} mode only starts work between ${String(m.window!.from).padStart(2, "0")}:00 and ${String(m.window!.to).padStart(2, "0")}:00.`);
  if (state.vramTotal !== null && state.vramUsed !== null) {
    const spare = state.vramTotal * (1 - m.vramReserveFraction) - state.vramUsed;
    if (state.estimatedVram != null && state.estimatedVram > spare) reasons.push(`Keeping ${Math.round(m.vramReserveFraction * 100)}% of VRAM free leaves ${Math.max(0, Math.round(spare / 1024 ** 3 * 10) / 10)} GiB, which is less than the ${Math.round(state.estimatedVram / 1024 ** 3 * 10) / 10} GiB needed.`);
    else if (state.estimatedVram == null && spare <= 0) reasons.push("The VRAM reserve for this mode is already in use.");
  } else if (m.vramReserveFraction > 0 && m.permitted.includes(workload)) reasons.push("Free VRAM is not known, so the reserve cannot be honoured.");
  return { allowed: reasons.length === 0, reasons, actions: [] };
}
