/**
 * Usage and value summary. Three kinds of figure are kept apart and labelled:
 *   measured  : recorded by the system or returned by a provider
 *   manual    : typed in by the owner (subscription cost, hourly value, time-saved estimates)
 *   estimated : arithmetic over manual inputs
 * An unknown cost is never counted as zero, and no usage or saving is invented.
 */
export type TaskRecord = {
  id: string;
  providerId: string;
  modelId: string;
  locality: "local" | "cloud";
  success: boolean;
  /** Seconds of local inference measured by the runtime, or null if not recorded. */
  localInferenceSeconds: number | null;
  tokens: number | null;
  /** Spend reported by the provider for this task. Null means unknown, not free. */
  apiCostUsd: number | null;
  humanCorrections: number;
  /** The owner's own estimate of minutes saved. Null when not given. */
  minutesSavedManual: number | null;
};
export type ManualInputs = {
  subscriptions: { providerId: string; monthlyUsd: number }[];
  /** The owner's own value of an hour of their time. Null means no value is computed. */
  hourlyValueUsd: number | null;
};
export type Summary = {
  measured: {
    tasks: number; succeeded: number; failed: number; successRate: number | null;
    localInferenceSeconds: number; localTasksWithoutTiming: number;
    tokens: number; tasksWithoutTokens: number;
    apiSpendUsd: number; cloudTasksWithKnownCost: number; cloudTasksWithUnknownCost: number;
    humanCorrections: number; correctionsPerTask: number | null;
    byModel: { modelId: string; tasks: number; successRate: number }[];
  };
  manual: { subscriptionMonthlyUsd: number; subscriptionsEntered: number };
  estimated: {
    minutesSaved: number; tasksWithSavingEstimate: number;
    /** Null unless the owner entered an hourly value. */
    valueUsd: number | null;
    basis: string;
  };
  notes: string[];
};

export function summariseUsage(records: TaskRecord[], manual: ManualInputs): Summary {
  const ok = records.filter((r) => r.success).length;
  const local = records.filter((r) => r.locality === "local");
  const cloud = records.filter((r) => r.locality === "cloud");
  const known = cloud.filter((r) => r.apiCostUsd !== null);
  const corrections = records.reduce((n, r) => n + r.humanCorrections, 0);
  const saved = records.filter((r) => r.minutesSavedManual !== null);
  const minutes = saved.reduce((n, r) => n + (r.minutesSavedManual ?? 0), 0);
  const byModel = new Map<string, { tasks: number; ok: number }>();
  for (const r of records) { const e = byModel.get(r.modelId) ?? { tasks: 0, ok: 0 }; e.tasks++; e.ok += Number(r.success); byModel.set(r.modelId, e); }
  const notes: string[] = [];
  if (cloud.length > known.length) notes.push(`${cloud.length - known.length} cloud task(s) have no recorded cost. Spend is a lower bound, not a total.`);
  if (local.some((r) => r.localInferenceSeconds === null)) notes.push("Some local tasks have no recorded inference time.");
  if (!saved.length) notes.push("No time-saved estimate has been entered, so no saving or value is shown.");
  if (manual.hourlyValueUsd === null) notes.push("No hourly value has been entered, so no financial value is computed.");
  return {
    measured: {
      tasks: records.length, succeeded: ok, failed: records.length - ok, successRate: records.length ? ok / records.length : null,
      localInferenceSeconds: local.reduce((n, r) => n + (r.localInferenceSeconds ?? 0), 0), localTasksWithoutTiming: local.filter((r) => r.localInferenceSeconds === null).length,
      tokens: records.reduce((n, r) => n + (r.tokens ?? 0), 0), tasksWithoutTokens: records.filter((r) => r.tokens === null).length,
      apiSpendUsd: known.reduce((n, r) => n + (r.apiCostUsd ?? 0), 0), cloudTasksWithKnownCost: known.length, cloudTasksWithUnknownCost: cloud.length - known.length,
      humanCorrections: corrections, correctionsPerTask: records.length ? corrections / records.length : null,
      byModel: [...byModel].map(([modelId, e]) => ({ modelId, tasks: e.tasks, successRate: e.ok / e.tasks })).sort((a, b) => b.tasks - a.tasks || a.modelId.localeCompare(b.modelId)),
    },
    manual: { subscriptionMonthlyUsd: manual.subscriptions.reduce((n, s) => n + s.monthlyUsd, 0), subscriptionsEntered: manual.subscriptions.length },
    estimated: {
      minutesSaved: minutes, tasksWithSavingEstimate: saved.length,
      valueUsd: manual.hourlyValueUsd === null || !saved.length ? null : (minutes / 60) * manual.hourlyValueUsd,
      basis: "The owner's own time-saved estimates multiplied by the owner's own hourly value. It is not a measured saving.",
    },
    notes,
  };
}
