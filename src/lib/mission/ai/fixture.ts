import type { PerfRecord, RuntimeSnapshot } from "./contracts.ts";
import { matchCatalogue } from "./catalogue.ts";

/** Deterministic demonstration data. Never presented as live. Sizes are typical 4-bit GGUF sizes. */
const catalogued = (name: string, sizeBytes: number, quantization: string, digest: string) => {
  const entry = matchCatalogue(name)!;
  return {
    name,
    digest,
    sizeBytes,
    family: entry.family,
    paramsB: entry.paramsB,
    quantization,
    format: "gguf",
    contextLength: entry.contextMax,
    layers: entry.layers,
    kvHeads: entry.kvHeads,
    headDim: entry.headDim,
    modifiedAt: Date.UTC(2026, 0, 15),
  };
};

export function aiFixture(now: number): { snapshot: RuntimeSnapshot; perf: PerfRecord[] } {
  return {
    snapshot: {
      runtime: "workstation",
      kind: "ollama",
      at: now - 20_000,
      status: "reachable",
      version: "0.0.0-fixture",
      models: [
        catalogued("llama3.1:8b", 4_920_753_328, "Q4_K_M", "46e0c10c039e"),
        catalogued("qwen2.5-coder:7b", 4_683_087_332, "Q4_K_M", "2b0496514337"),
        catalogued("qwen2.5:14b", 8_988_124_069, "Q4_K_M", "7cdf5a0187d5"),
        { ...catalogued("nomic-embed-text:latest", 274_302_450, "F16", "0a109f422b47"), contextLength: 8192 },
      ],
      loaded: [{ name: "llama3.1:8b", sizeBytes: 6_100_000_000, vramBytes: 6_100_000_000, contextConfigured: 8192, expiresAt: now + 240_000 }],
      errors: [],
      source: "fixture",
    },
    perf: [
      { runtime: "workstation", model: "llama3.1:8b", at: now - 600_000, evalTokens: 512, evalNs: 8_000_000_000, promptTokens: 120, promptNs: 150_000_000, loadNs: 0, source: "runtime_reported" },
    ],
  };
}
