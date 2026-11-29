import type { LoadedModel, ModelInfo } from "./contracts.ts";

const gib = 1024 ** 3;

/**
 * Approximate bits per weight for common GGUF quantisations. These are published approximations and
 * individual models differ, so they are only used when the runtime reports no on-disk size, and then
 * with a range.
 */
export const bitsPerWeight: Record<string, number> = {
  F32: 32,
  F16: 16,
  BF16: 16,
  Q8_0: 8.5,
  Q6_K: 6.56,
  Q5_K_M: 5.69,
  Q5_K_S: 5.54,
  Q5_0: 5.5,
  Q4_K_M: 4.85,
  Q4_K_S: 4.58,
  Q4_0: 4.5,
  Q3_K_M: 3.91,
  Q3_K_S: 3.5,
  Q2_K: 2.63,
};
export const kvBytesPerElement = { f16: 2, q8_0: 1.0625, q4_0: 0.5625 } as const;
export type KvCache = keyof typeof kvBytesPerElement;

export type Range = { low: number; high: number };
export type MemoryEvidence = {
  /** Same-sample dedicated VRAM, from a current hardware observation. */
  vramTotal: number | null;
  vramUsed: number | null;
  ramAvailable: number | null;
  at: number;
  /** Label for citations, for example "gpu-1a2b · windows_cim sample". */
  source: string;
};
export type EstimateInput = {
  model: Pick<ModelInfo, "name" | "sizeBytes" | "paramsB" | "quantization" | "layers" | "kvHeads" | "headDim" | "contextLength">;
  contextTokens: number;
  kvCache?: KvCache;
  memory: MemoryEvidence | null;
  /** Models the runtime currently holds. Their GPU memory is already inside vramUsed. */
  loaded?: LoadedModel[];
};
export type Verdict =
  | "fits_gpu"
  | "tight"
  | "fits_after_unload"
  | "partial_offload"
  | "does_not_fit"
  | "unknown";
export type Estimate = {
  /** Always "estimate". A measured value never uses this shape. */
  kind: "estimate";
  weights: (Range & { basis: "recorded_size" | "parameters_x_quantisation" }) | null;
  kvCache: (Range & { basis: "architecture" }) | null;
  overhead: Range;
  total: Range | null;
  freeNow: number | null;
  freeAfterUnload: number | null;
  spillToRam: Range | null;
  verdict: Verdict;
  confidence: "low" | "moderate";
  assumptions: string[];
  warnings: string[];
  missing: string[];
};

const fmt = (bytes: number) => `${(bytes / gib).toFixed(2)} GiB`;

/**
 * Estimates dedicated memory needed to run a model. It returns ranges and states its assumptions. The
 * verdict is guidance, not a guarantee: allocators, drivers, other processes and runtime versions all
 * move the real figure, and confidence is never reported above "moderate".
 */
export function estimate(input: EstimateInput): Estimate {
  const { model, contextTokens } = input;
  const assumptions: string[] = [];
  const warnings: string[] = [];
  const missing: string[] = [];

  let weights: Estimate["weights"] = null;
  if (model.sizeBytes > 0) {
    weights = { low: model.sizeBytes * 0.98, high: model.sizeBytes * 1.02, basis: "recorded_size" };
    assumptions.push("Weights are taken from the on-disk size the runtime reports, with a 2% margin.");
  } else if (model.paramsB && model.quantization && bitsPerWeight[model.quantization]) {
    const nominal = (model.paramsB * 1e9 * bitsPerWeight[model.quantization]!) / 8;
    weights = { low: nominal * 0.95, high: nominal * 1.08, basis: "parameters_x_quantisation" };
    assumptions.push(
      `Weights are parameters x approximate ${bitsPerWeight[model.quantization]} bits per weight for ${model.quantization}, with a -5% to +8% range.`,
    );
  } else {
    missing.push("Weight size: no on-disk size, or no parameter count with a known quantisation.");
  }

  let kvCache: Estimate["kvCache"] = null;
  const cache = input.kvCache ?? "f16";
  if (model.layers && model.kvHeads && model.headDim) {
    const exact = 2 * model.layers * model.kvHeads * model.headDim * contextTokens * kvBytesPerElement[cache];
    kvCache = { low: exact, high: exact * 1.1, basis: "architecture" };
    assumptions.push(
      `KV cache is 2 x layers x KV heads x head size x context tokens x ${kvBytesPerElement[cache]} bytes (${cache}), plus up to 10% allocator slack.`,
    );
  } else {
    missing.push("KV cache: layer count, KV head count or head size is not known for this model.");
  }
  if (model.contextLength && contextTokens > model.contextLength)
    warnings.push(`Requested context ${contextTokens} exceeds the model's maximum of ${model.contextLength}.`);

  const overhead: Range = {
    low: 0.4 * gib,
    high: 1.0 * gib + (weights ? weights.high * 0.05 : 0),
  };
  assumptions.push("Runtime overhead is assumed to be 0.4 to 1.0 GiB (GPU context and compute buffers) plus up to 5% of the weights.");

  const total: Range | null =
    weights && kvCache
      ? { low: weights.low + kvCache.low + overhead.low, high: weights.high + kvCache.high + overhead.high }
      : null;

  const memory = input.memory;
  const free =
    memory && memory.vramTotal !== null && memory.vramUsed !== null && memory.vramUsed <= memory.vramTotal
      ? memory.vramTotal - memory.vramUsed
      : null;
  if (!memory) missing.push("Dedicated VRAM: no current hardware observation for this GPU.");
  else if (free === null) missing.push("Dedicated VRAM: total and used are not both available in one sample.");
  const held = (input.loaded ?? []).reduce((sum, m) => sum + m.vramBytes, 0);
  const freeAfterUnload = free === null ? null : Math.min(memory!.vramTotal!, free + held);
  if (free !== null) assumptions.push("Free VRAM is total minus used in the same hardware sample. Competing processes are already inside the used figure.");

  let verdict: Verdict = "unknown";
  let spill: Range | null = null;
  if (total && free !== null) {
    if (total.high <= free * 0.95) verdict = "fits_gpu";
    else if (total.low <= free) verdict = "tight";
    else if (freeAfterUnload !== null && total.high <= freeAfterUnload * 0.95) verdict = "fits_after_unload";
    else {
      spill = { low: Math.max(0, total.low - free), high: Math.max(0, total.high - free) };
      const ram = memory!.ramAvailable;
      if (ram === null) {
        verdict = "does_not_fit";
        missing.push("System RAM: not known, so partial CPU offload cannot be assessed.");
      } else verdict = spill.high + 1 * gib <= ram * 0.8 ? "partial_offload" : "does_not_fit";
    }
  }
  const measured = weights?.basis === "recorded_size" && kvCache !== null && free !== null;
  return {
    kind: "estimate",
    weights,
    kvCache,
    overhead,
    total,
    freeNow: free,
    freeAfterUnload,
    spillToRam: spill,
    verdict,
    confidence: measured ? "moderate" : "low",
    assumptions,
    warnings,
    missing,
  };
}

const verdictText: Record<Verdict, string> = {
  fits_gpu: "is estimated to fit in free dedicated VRAM",
  tight: "may fit in free dedicated VRAM, but the margin is uncertain",
  fits_after_unload: "is estimated to fit only if the runtime's currently loaded models are unloaded first",
  partial_offload: "is estimated not to fit entirely in VRAM, but could run with part of it offloaded to the CPU, which is slower",
  does_not_fit: "is estimated not to fit with the memory currently available",
  unknown: "cannot be assessed from the available evidence",
};

export function describe(name: string, e: Estimate): string {
  const range = e.total ? ` Estimated need ${fmt(e.total.low)} to ${fmt(e.total.high)}.` : "";
  const free = e.freeNow !== null ? ` Free dedicated VRAM now: ${fmt(e.freeNow)}.` : "";
  return `${name} ${verdictText[e.verdict]}.${range}${free} This is an estimate with stated assumptions, not a guarantee.`;
}
