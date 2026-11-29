import type { TaskKind } from "./contracts.ts";

/**
 * Model catalogue. Architecture figures come from public model cards. Capability levels are qualitative
 * guidance written for routing and are NOT benchmark results: 0 unsuitable, 1 basic, 2 good, 3 strong.
 * Verify any entry against the model card before relying on it. Listing a model here does not mean it is
 * installed, licensed for your use, or downloadable by Mission Control.
 */
export type CatalogueEntry = {
  id: string;
  /** Ollama-style names this entry matches. A name without a tag matches any tag. */
  aliases: string[];
  family: string;
  label: string;
  kind: "chat" | "embedding";
  paramsB: number;
  layers: number;
  kvHeads: number;
  headDim: number;
  contextMax: number;
  tools: boolean;
  capabilities: Record<TaskKind, 0 | 1 | 2 | 3>;
  tags: string[];
  limitations: string[];
};

const caps = (coding: 0 | 1 | 2 | 3, reasoning: 0 | 1 | 2 | 3, summarisation: 0 | 1 | 2 | 3, research: 0 | 1 | 2 | 3, documents: 0 | 1 | 2 | 3, automation: 0 | 1 | 2 | 3) =>
  ({ coding, reasoning, summarisation, research, documents, automation }) as const;
const none = caps(0, 0, 0, 0, 0, 0);

export const catalogue: CatalogueEntry[] = [
  { id: "llama3.1-8b", aliases: ["llama3.1:8b", "llama3.1:latest"], family: "llama", label: "Llama 3.1 8B", kind: "chat", paramsB: 8.03, layers: 32, kvHeads: 8, headDim: 128, contextMax: 131072, tools: true,
    capabilities: caps(2, 2, 2, 1, 2, 2), tags: ["general", "tool-use", "long-context"], limitations: ["Smaller models make more factual errors than large ones.", "Long contexts need much more KV cache memory than the default."] },
  { id: "llama3.2-3b", aliases: ["llama3.2:3b", "llama3.2:latest"], family: "llama", label: "Llama 3.2 3B", kind: "chat", paramsB: 3.21, layers: 28, kvHeads: 8, headDim: 128, contextMax: 131072, tools: true,
    capabilities: caps(1, 1, 2, 1, 1, 2), tags: ["small", "fast", "tool-use"], limitations: ["Limited reasoning depth.", "Best for short, well-specified tasks on constrained hardware."] },
  { id: "qwen2.5-7b", aliases: ["qwen2.5:7b"], family: "qwen2", label: "Qwen2.5 7B", kind: "chat", paramsB: 7.62, layers: 28, kvHeads: 4, headDim: 128, contextMax: 131072, tools: true,
    capabilities: caps(2, 2, 2, 2, 2, 2), tags: ["general", "multilingual", "tool-use"], limitations: ["Quality varies by language.", "Verify structured output; it can drift on long generations."] },
  { id: "qwen2.5-14b", aliases: ["qwen2.5:14b"], family: "qwen2", label: "Qwen2.5 14B", kind: "chat", paramsB: 14.77, layers: 48, kvHeads: 8, headDim: 128, contextMax: 131072, tools: true,
    capabilities: caps(2, 3, 3, 2, 3, 2), tags: ["general", "multilingual", "tool-use"], limitations: ["Needs roughly 10 GiB or more of dedicated memory at modest context.", "Slower than 7B models on the same hardware."] },
  { id: "qwen2.5-coder-7b", aliases: ["qwen2.5-coder:7b"], family: "qwen2", label: "Qwen2.5 Coder 7B", kind: "chat", paramsB: 7.62, layers: 28, kvHeads: 4, headDim: 128, contextMax: 131072, tools: true,
    capabilities: caps(3, 1, 1, 1, 1, 2), tags: ["code", "tool-use"], limitations: ["Specialised for code. Prose and general knowledge are weaker.", "Generated code needs review and tests."] },
  { id: "qwen2.5-coder-14b", aliases: ["qwen2.5-coder:14b"], family: "qwen2", label: "Qwen2.5 Coder 14B", kind: "chat", paramsB: 14.77, layers: 48, kvHeads: 8, headDim: 128, contextMax: 131072, tools: true,
    capabilities: caps(3, 2, 1, 1, 2, 2), tags: ["code", "tool-use"], limitations: ["Specialised for code.", "Generated code needs review and tests."] },
  { id: "gemma2-9b", aliases: ["gemma2:9b"], family: "gemma2", label: "Gemma 2 9B", kind: "chat", paramsB: 9.24, layers: 42, kvHeads: 8, headDim: 256, contextMax: 8192, tools: false,
    capabilities: caps(1, 2, 3, 2, 2, 1), tags: ["general", "summarisation"], limitations: ["Short 8K context window.", "No native tool calling."] },
  { id: "mistral-7b", aliases: ["mistral:7b", "mistral:latest"], family: "llama", label: "Mistral 7B", kind: "chat", paramsB: 7.25, layers: 32, kvHeads: 8, headDim: 128, contextMax: 32768, tools: true,
    capabilities: caps(1, 1, 2, 1, 2, 2), tags: ["general", "fast", "tool-use"], limitations: ["Older generation. Newer models of similar size are generally stronger."] },
  { id: "phi3-mini", aliases: ["phi3:mini", "phi3:latest"], family: "phi3", label: "Phi-3 Mini 3.8B", kind: "chat", paramsB: 3.82, layers: 32, kvHeads: 32, headDim: 96, contextMax: 4096, tools: false,
    capabilities: caps(1, 1, 1, 0, 1, 0), tags: ["small", "fast"], limitations: ["4K context.", "Many KV heads make its KV cache large for its size.", "Weak world knowledge."] },
  { id: "deepseek-r1-14b", aliases: ["deepseek-r1:14b"], family: "qwen2", label: "DeepSeek R1 distill 14B", kind: "chat", paramsB: 14.77, layers: 48, kvHeads: 8, headDim: 128, contextMax: 131072, tools: false,
    capabilities: caps(2, 3, 1, 2, 2, 0), tags: ["reasoning"], limitations: ["Produces long reasoning traces, so latency and token use are high.", "Not suited to tool calling or strict output formats."] },
  { id: "nomic-embed-text", aliases: ["nomic-embed-text"], family: "nomic-bert", label: "Nomic Embed Text", kind: "embedding", paramsB: 0.137, layers: 12, kvHeads: 12, headDim: 64, contextMax: 8192, tools: false,
    capabilities: none, tags: ["embedding", "retrieval"], limitations: ["Embedding model: produces vectors, not text.", "Not a chat model."] },
];

/** Match a runtime's model name to a catalogue entry. A bare name matches the entry that lists it. */
export function matchCatalogue(name: string): CatalogueEntry | null {
  const lower = name.toLowerCase();
  const bare = lower.split(":")[0]!;
  return (
    catalogue.find((entry) => entry.aliases.includes(lower)) ??
    catalogue.find((entry) => entry.aliases.some((alias) => !alias.includes(":") && alias === bare)) ??
    null
  );
}

export type CatalogueQuery = { text?: string; capability?: TaskKind; minLevel?: 1 | 2 | 3; maxParamsB?: number; tag?: string };
export function searchCatalogue(query: CatalogueQuery): CatalogueEntry[] {
  const text = query.text?.trim().toLowerCase().slice(0, 64) ?? "";
  return catalogue
    .filter((entry) => {
      if (text && ![entry.id, entry.label, entry.family, ...entry.tags, ...entry.aliases].some((value) => value.toLowerCase().includes(text))) return false;
      if (query.capability && entry.capabilities[query.capability] < (query.minLevel ?? 1)) return false;
      if (query.maxParamsB !== undefined && entry.paramsB > query.maxParamsB) return false;
      if (query.tag && !entry.tags.includes(query.tag)) return false;
      return true;
    })
    .sort((a, b) => (query.capability ? b.capabilities[query.capability] - a.capabilities[query.capability] : 0) || a.paramsB - b.paramsB);
}
