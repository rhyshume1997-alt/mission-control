import type { Provider, ProviderModel } from "./providers.ts";
import type { WireMessage } from "./workforce.ts";

/**
 * Cloud model adapters (agents v1.5). Each vendor is a request builder and a response parser over its documented HTTP API,
 * so adding a vendor means adding one entry here. Nothing in this file sends anything: the host sends through the guarded
 * client, and only after every gate in `cloudBlockers` is clear. All of them are closed by default.
 *
 * Endpoints and request shapes must be re-checked against each vendor's official documentation when the owner commissions it.
 */
/**
 * `endpointConfirmed` records whether the request path was confirmed on the vendor's official documentation (checked
 * 6 December 2026). An unconfirmed endpoint is a commissioning blocker, so nothing is sent to a guessed URL.
 * Meta: the Llama API (api.llama.com) was wound down in July 2026; Meta's Muse models are served by the paid Meta Model
 * API at https://api.meta.ai/v1, described as OpenAI-compatible, but its chat path and UK availability were not confirmed.
 */
export const cloudVendors = {
  openai: { label: "ChatGPT models (OpenAI API)", host: "api.openai.com", endpointConfirmed: true },
  anthropic: { label: "Claude models (Anthropic API)", host: "api.anthropic.com", endpointConfirmed: true },
  google: { label: "Gemini models (Google Gemini API)", host: "generativelanguage.googleapis.com", endpointConfirmed: true },
  meta: { label: "Muse models (Meta Model API, unconfirmed endpoint)", host: "api.meta.ai", endpointConfirmed: false },
} as const;
export type CloudVendor = keyof typeof cloudVendors;
export const cloudVendorIds = Object.keys(cloudVendors) as CloudVendor[];
export const isCloudVendor = (v: string): v is CloudVendor => (cloudVendorIds as string[]).includes(v);

export type CloudRequest = { url: string; headers: Record<string, string>; auth: Record<string, string>; json: object };
export type CloudReply = { text: string; inputTokens: number | null; outputTokens: number | null };

/** Merge consecutive messages of the same role and split out the system text; some vendors require strict alternation. */
function alternate(messages: WireMessage[]) {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const turns: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    const last = turns[turns.length - 1];
    if (last && last.role === m.role) last.content += `\n\n${m.content}`;
    else turns.push({ role: m.role, content: m.content });
  }
  if (turns[0]?.role === "assistant") turns.unshift({ role: "user", content: "(conversation continues)" });
  return { system, turns };
}

export function buildCloudRequest(vendor: CloudVendor, model: string, messages: WireMessage[], maxTokens: number, key: string): CloudRequest {
  const host = cloudVendors[vendor].host;
  if (vendor === "openai") {
    return { url: `https://${host}/v1/chat/completions`, headers: {}, auth: { authorization: `Bearer ${key}` }, json: { model, messages, max_completion_tokens: maxTokens, stream: false } };
  }
  if (vendor === "meta") {
    return { url: `https://${host}/v1/chat/completions`, headers: {}, auth: { authorization: `Bearer ${key}` }, json: { model, messages, max_completion_tokens: maxTokens, stream: false } };
  }
  const { system, turns } = alternate(messages);
  if (vendor === "anthropic") {
    // Bearer is Anthropic's preferred header (x-api-key is the legacy fallback). The version is pinned to the one tested.
    return { url: `https://${host}/v1/messages`, headers: { "anthropic-version": "2023-06-01" }, auth: { authorization: `Bearer ${key}` }, json: { model, max_tokens: maxTokens, system, messages: turns } };
  }
  return {
    url: `https://${host}/v1beta/models/${encodeURIComponent(model)}:generateContent`, headers: {}, auth: { "x-goog-api-key": key },
    json: { systemInstruction: { parts: [{ text: system }] }, contents: turns.map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.content }] })), generationConfig: { maxOutputTokens: maxTokens } },
  };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** Throws on a response that is not the documented shape. Text is returned raw; the host treats it as untrusted. */
export function parseCloudReply(vendor: CloudVendor, json: unknown): CloudReply {
  const body = obj(json);
  let text = "";
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  if (vendor === "openai" || vendor === "meta") {
    const choice = obj((body.choices as unknown[] | undefined)?.[0]);
    const content = obj(choice.message).content;
    text = typeof content === "string" ? content : "";
    inputTokens = num(obj(body.usage).prompt_tokens);
    outputTokens = num(obj(body.usage).completion_tokens);
  } else if (vendor === "anthropic") {
    text = ((body.content as unknown[] | undefined) ?? []).map(obj).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => String(c.text)).join("");
    inputTokens = num(obj(body.usage).input_tokens);
    outputTokens = num(obj(body.usage).output_tokens);
  } else {
    const candidate = obj((body.candidates as unknown[] | undefined)?.[0]);
    text = ((obj(candidate.content).parts as unknown[] | undefined) ?? []).map(obj).filter((p) => typeof p.text === "string").map((p) => String(p.text)).join("");
    inputTokens = num(obj(body.usageMetadata).promptTokenCount);
    outputTokens = num(obj(body.usageMetadata).candidatesTokenCount);
  }
  if (!text.trim()) throw new Error("bad_response");
  return { text, inputTokens, outputTokens };
}

/** Micro-dollars, rounded up. An unknown price is never treated as free: the caller must refuse instead. */
export function costMicro(price: NonNullable<ProviderModel["price"]>, inputTokens: number, outputTokens: number): number {
  return Math.ceil(inputTokens * price.inputPerMTokUsd + outputTokens * price.outputPerMTokUsd);
}

export type CloudCheck = {
  hostLive: boolean; cloudLive: boolean; provider: Provider | undefined; modelId: string; keyPresent: boolean;
  /** The template's privacy: client-confidential or local-scope work never leaves local models. */
  localOnly: boolean; requestedUsdMicro: number; estimatedInputTokens: number; maxOutputTokens: number;
  /** Room left in the global cloud spending cap (micro-dollars), or null when the owner has not set one. */
  capRemaining: number | null;
};
/** Every reason a cloud run may not start. Empty means every gate is open. */
export function cloudBlockers(c: CloudCheck): string[] {
  const out: string[] = [];
  if (!c.hostLive || !c.cloudLive) out.push("cloud providers are switched off on this host (MC_AGENTS_CLOUD_LIVE)");
  const p = c.provider;
  if (!p) return [...out, "the provider is not registered"];
  if (p.locality !== "cloud" || !isCloudVendor(p.vendor)) out.push("the provider is not a supported cloud vendor");
  else if (!cloudVendors[p.vendor].endpointConfirmed) out.push("the vendor's API endpoint has not been confirmed in its official documentation");
  if (p.integration !== "official_api" && p.integration !== "openai_compatible") out.push("the provider has no documented API integration");
  if (p.billing.kind !== "metered_api") out.push("the provider is not set up as a metered API");
  if (p.status !== "connected" || p.verifiedAt === null) out.push("the provider has not been commissioned (status connected and verified by the owner)");
  if (p.privacy !== "third_party_reviewed") out.push("the provider's privacy terms have not been reviewed");
  if (p.billing.approvedBudgetUsd <= 0) out.push("no spending has been approved for this provider");
  const model = p.models.find((m) => m.id === c.modelId);
  if (!model) out.push("the model is not registered for this provider");
  else if (!model.price) out.push("the model's price has not been recorded from the vendor's price list");
  else {
    const worst = costMicro(model.price, c.estimatedInputTokens, c.maxOutputTokens);
    if (c.requestedUsdMicro < worst) out.push(`the task's API budget (${c.requestedUsdMicro} micro-dollars) is below the worst-case cost of ${worst}`);
  }
  if (c.localOnly) out.push("this agent's data must stay on local models");
  if (!c.keyPresent) out.push("no API key file is installed for this provider");
  if (c.capRemaining === null) out.push("the global cloud spending cap (budget cloud-cap) has not been set");
  else if (c.capRemaining < c.requestedUsdMicro) out.push("the global cloud spending cap does not cover this task");
  return out;
}

/** Disabled starting points for the owner. Prices, models and approval are left empty on purpose. */
export function cloudPresets(): Provider[] {
  return cloudVendorIds.map((vendor) => ({
    id: `cloud-${vendor}`, label: cloudVendors[vendor].label, locality: "cloud" as const, vendor, auth: "api_key" as const,
    integration: vendor === "meta" ? ("openai_compatible" as const) : ("official_api" as const),
    billing: { kind: "metered_api" as const, subscriptionCoversApi: false as const, monthlyUsdManual: null, approvedBudgetUsd: 0 },
    status: "disabled" as const, verifiedAt: null, privacy: "third_party_unreviewed" as const,
    usage: { source: "manual" as const, note: "Not commissioned. Add models and prices from the vendor's official price list, review its data terms, then approve a budget." },
    models: [],
  }));
}
