import { matchCatalogue, catalogue, type CatalogueEntry } from "./catalogue.ts";
import type { LoadedModel, ModelInfo, TaskKind } from "./contracts.ts";
import { estimate, type Estimate, type MemoryEvidence } from "./estimator.ts";

export type Task = {
  kind: TaskKind;
  contextTokens: number;
  latency: "interactive" | "batch";
  needsTools: boolean;
  /** Cloud and external providers are not activated in this release, so this does not widen the search. */
  localOnly: boolean;
  /** Monetary ceiling in USD. Local routes cost nothing in money. Cloud placeholders are disabled. */
  maxCostUsd: number | null;
};
export type MeasuredSpeed = { model: string; tokensPerSecond: number; at: number };
export type RouteContext = {
  installed: ModelInfo[];
  loaded: LoadedModel[];
  memory: MemoryEvidence | null;
  measured: MeasuredSpeed[];
  includeCatalogue: boolean;
};
export type Recommendation = {
  name: string;
  source: "installed" | "catalogue";
  loaded: boolean;
  score: number;
  /** Qualitative capability level for the task, or null when the model is not in the catalogue. */
  level: 0 | 1 | 2 | 3 | null;
  estimate: Estimate;
  measuredTokensPerSecond: number | null;
  /** True for a catalogued model that is not installed. Obtaining it needs a download that is not authorised. */
  requiresDownload: boolean;
  cost: { moneyUsd: 0; note: string };
  reasons: string[];
};
export type Rejection = { name: string; reason: string };
export type RouteResult = { ranked: Recommendation[]; rejected: Rejection[]; missing: string[] };

const fitPoints = { fits_gpu: 25, tight: 12, fits_after_unload: 14, partial_offload: 4, does_not_fit: 0, unknown: -8 } as const;

function candidateInfo(info: ModelInfo | null, entry: CatalogueEntry | null): { model: ModelInfo; fromCatalogue: boolean } {
  if (info) {
    const usesCatalogue = !(info.layers && info.kvHeads && info.headDim) && entry !== null;
    return {
      fromCatalogue: usesCatalogue,
      model: usesCatalogue
        ? { ...info, layers: entry!.layers, kvHeads: entry!.kvHeads, headDim: entry!.headDim, contextLength: info.contextLength ?? entry!.contextMax }
        : info,
    };
  }
  return {
    fromCatalogue: true,
    model: {
      name: entry!.aliases[0]!, digest: null, sizeBytes: 0, family: entry!.family, paramsB: entry!.paramsB,
      // A catalogue-only candidate is assumed to be the common 4-bit quantisation. The estimate says so.
      quantization: "Q4_K_M", format: "gguf", contextLength: entry!.contextMax, layers: entry!.layers,
      kvHeads: entry!.kvHeads, headDim: entry!.headDim, modifiedAt: null,
    },
  };
}

/** Deterministic routing. Recommends only. Nothing here contacts a runtime or loads a model. */
export function recommend(task: Task, context: RouteContext): RouteResult {
  const ranked: Recommendation[] = [];
  const rejected: Rejection[] = [];
  const missing: string[] = [];
  if (!context.memory) missing.push("Dedicated VRAM: no current hardware observation, so fit cannot be assessed.");
  if (!task.localOnly)
    rejected.push({ name: "External providers", reason: "Disabled. No cloud or external route is activated in this release, so only local models were considered." });
  if (task.maxCostUsd !== null && task.maxCostUsd < 0) missing.push("Cost limit is negative and was ignored.");

  const names = new Set<string>();
  const candidates: { info: ModelInfo | null; entry: CatalogueEntry | null; source: "installed" | "catalogue" }[] = [];
  for (const info of context.installed) {
    names.add(info.name);
    candidates.push({ info, entry: matchCatalogue(info.name), source: "installed" });
  }
  if (context.includeCatalogue)
    for (const entry of catalogue) {
      if (context.installed.some((info) => matchCatalogue(info.name)?.id === entry.id)) continue;
      candidates.push({ info: null, entry, source: "catalogue" });
    }

  for (const { info, entry, source } of candidates) {
    const name = info?.name ?? entry!.aliases[0]!;
    if (entry?.kind === "embedding") {
      rejected.push({ name, reason: "Embedding model: it produces vectors and cannot perform this task." });
      continue;
    }
    if (task.needsTools && entry && !entry.tools) {
      rejected.push({ name, reason: "Documented as lacking native tool calling." });
      continue;
    }
    const { model, fromCatalogue } = candidateInfo(info, entry);
    const contextMax = model.contextLength ?? entry?.contextMax ?? null;
    if (contextMax !== null && task.contextTokens > contextMax) {
      rejected.push({ name, reason: `Maximum context ${contextMax} is below the required ${task.contextTokens}.` });
      continue;
    }
    const est = estimate({ model, contextTokens: task.contextTokens, memory: context.memory, loaded: context.loaded });
    if (est.verdict === "does_not_fit") {
      rejected.push({ name, reason: "Estimated not to fit in the memory currently available." });
      continue;
    }
    const level = entry ? entry.capabilities[task.kind] : null;
    if (level === 0) {
      rejected.push({ name, reason: `Not suited to ${task.kind}.` });
      continue;
    }
    const loaded = context.loaded.some((m) => m.name === name);
    const speed = context.measured.filter((m) => m.model === name).sort((a, b) => b.at - a.at)[0] ?? null;
    const reasons: string[] = [];
    let score = (level ?? 1) * 30 + fitPoints[est.verdict];
    reasons.push(level === null ? "Capability unknown: not in the catalogue, assumed basic." : `Catalogue capability for ${task.kind}: level ${level} of 3 (qualitative).`);
    reasons.push(`Fit: ${est.verdict.replaceAll("_", " ")}${est.confidence === "low" ? " (low confidence)" : ""}.`);
    if (fromCatalogue && info) reasons.push("Architecture taken from the catalogue because the runtime did not report it.");
    if (task.latency === "interactive") {
      if (loaded) {
        score += 8;
        reasons.push("Already loaded, so there is no load delay.");
      }
      if (speed) {
        score += Math.min(10, speed.tokensPerSecond / 10);
        reasons.push(`Measured ${speed.tokensPerSecond.toFixed(1)} tokens per second at ${new Date(speed.at).toISOString()}.`);
      }
      if (est.verdict === "partial_offload") score -= 10;
    } else if (est.verdict === "partial_offload") reasons.push("Partial CPU offload is slower but acceptable for batch work.");
    if (source === "catalogue") {
      score -= 15;
      reasons.push("Not installed. Obtaining it requires a download, which Mission Control does not authorise in this release.");
    }
    if (!entry) missing.push(`${name}: not in the catalogue, so its capabilities and limitations are unverified.`);
    ranked.push({
      name, source, loaded, score: Math.round(score * 10) / 10, level, estimate: est,
      measuredTokensPerSecond: speed?.tokensPerSecond ?? null,
      requiresDownload: source === "catalogue",
      cost: { moneyUsd: 0, note: "Local inference has no per-request fee. It uses electricity, GPU time and storage." },
      reasons,
    });
  }
  ranked.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return { ranked, rejected, missing: [...new Set(missing)] };
}
