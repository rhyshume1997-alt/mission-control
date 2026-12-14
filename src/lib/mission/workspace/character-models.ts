import type { ModelOption } from "./client.ts";

export function questionTarget(value: unknown) {
  return value === "qwen" || value === "meta" || value === "claude" ? value : undefined;
}

export function matchingModels(target: "qwen" | "meta", models: ModelOption[]) {
  // The portrait mapper uses Qwen as a default. Require a matching model family as well.
  const family = target === "qwen" ? /^qwen(?:\d|[.:-]|$)/i : /^llama(?:\d|[.:-]|$)/i;
  return models.filter(m => m.adapter === "ollama" && m.local && m.price === null &&
    m.character === target && !/cloud/i.test(m.model) && /^[a-z0-9._-]+(?::[a-z0-9._-]+)?$/i.test(m.model) && family.test(m.model));
}
