import { z } from "zod";

/** Runtime kinds. Only `ollama` has an implemented adapter. The others are declared contracts. */
export const runtimeKinds = ["ollama", "llamacpp", "lmstudio"] as const;
export type RuntimeKind = (typeof runtimeKinds)[number];

export const identifier = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
/** Model names come from a runtime and are untrusted. They are matched, never interpreted. */
export const modelName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/);
const bytes = z.number().int().min(0).max(2 ** 50);
const count = z.number().int().min(0).max(1_000_000);
const text = z.string().regex(/^[a-zA-Z0-9 ._()+/-]{1,48}$/);

/** Fixed error vocabulary. A runtime's own error text never reaches storage or the UI. */
export const runtimeErrorCodes = [
  "unreachable",
  "cancelled",
  "timeout",
  "bad_response",
  "too_large",
  "refused_redirect",
  "bad_content_type",
  "not_private",
  "unsupported_runtime",
  "path_not_allowed",
  "partial",
] as const;
export type RuntimeErrorCode = (typeof runtimeErrorCodes)[number];
export class RuntimeError extends Error {
  readonly code: RuntimeErrorCode;
  constructor(code: RuntimeErrorCode) {
    super(code);
    this.code = code;
  }
}

export const modelInfo = z.strictObject({
  name: modelName,
  digest: z.string().regex(/^[a-f0-9]{12}$/).nullable(),
  /** Bytes the runtime reports for the model on disk. This is the best measure of weight size. */
  sizeBytes: bytes,
  family: text.nullable(),
  /** Billions of parameters, parsed from the runtime's label such as "8.0B". Null when not reported. */
  paramsB: z.number().min(0).max(5000).nullable(),
  quantization: z.string().regex(/^[A-Za-z0-9_.-]{1,24}$/).nullable(),
  format: z.string().regex(/^[a-z0-9_.-]{1,16}$/).nullable(),
  /** Architectural maximum context from model metadata. */
  contextLength: count.nullable(),
  layers: count.nullable(),
  kvHeads: count.nullable(),
  headDim: count.nullable(),
  modifiedAt: z.number().int().min(0).nullable(),
});
export type ModelInfo = z.infer<typeof modelInfo>;

export const loadedModel = z.strictObject({
  name: modelName,
  sizeBytes: bytes,
  /** Portion held in dedicated GPU memory. The remainder is CPU and system RAM. */
  vramBytes: bytes,
  contextConfigured: count.nullable(),
  expiresAt: z.number().int().min(0).nullable(),
});
export type LoadedModel = z.infer<typeof loadedModel>;

export const runtimeStatus = z.enum(["reachable", "unreachable", "error"]);
export const runtimeSnapshot = z
  .strictObject({
    runtime: identifier,
    kind: z.enum(runtimeKinds),
    at: z.number().int().min(0),
    status: runtimeStatus,
    version: z.string().regex(/^[0-9][0-9A-Za-z.+-]{0,31}$/).nullable(),
    models: z.array(modelInfo).max(500),
    loaded: z.array(loadedModel).max(32),
    errors: z.array(z.enum(runtimeErrorCodes)).max(8),
    /** "fixture" for deterministic test data. "runtime" for data read from a configured endpoint. */
    source: z.enum(["fixture", "runtime"]),
  })
  .refine((s) => s.status === "reachable" || (s.models.length === 0 && s.loaded.length === 0), {
    message: "an unreachable runtime reports no models",
  })
  .refine((s) => new Set(s.models.map((m) => m.name)).size === s.models.length);
export type RuntimeSnapshot = z.infer<typeof runtimeSnapshot>;

/** A measured performance record. Only a runtime-reported timing from a real generation qualifies. */
export const perfRecord = z.strictObject({
  runtime: identifier,
  model: modelName,
  at: z.number().int().min(0),
  evalTokens: count,
  evalNs: z.number().int().min(1).max(2 ** 53 - 1),
  promptTokens: count,
  promptNs: z.number().int().min(0).max(2 ** 53 - 1),
  loadNs: z.number().int().min(0).max(2 ** 53 - 1),
  source: z.literal("runtime_reported"),
});
export type PerfRecord = z.infer<typeof perfRecord>;
export const tokensPerSecond = (p: PerfRecord) => (p.evalTokens * 1e9) / p.evalNs;

export const endpointSchema = z.string().max(64);
export const runtimeConfig = z.strictObject({
  id: identifier,
  kind: z.enum(runtimeKinds),
  label: z.string().trim().min(1).max(48).regex(/^[\w .()+-]+$/),
  endpoint: endpointSchema,
  enabled: z.boolean(),
});
export type RuntimeConfig = z.infer<typeof runtimeConfig>;

export const gateNames = ["inspect", "models", "inference"] as const;
export type Gate = (typeof gateNames)[number];
export const gatesSchema = z.strictObject({ inspect: z.boolean(), models: z.boolean(), inference: z.boolean() });
export type Gates = z.infer<typeof gatesSchema>;

export const taskKinds = ["coding", "reasoning", "summarisation", "research", "documents", "automation"] as const;
export type TaskKind = (typeof taskKinds)[number];

export const actionRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("probe"), runtime: identifier }),
  z.strictObject({ action: z.literal("load"), runtime: identifier, model: modelName, keepAlive: z.enum(["5m", "30m"]).default("5m") }),
  z.strictObject({ action: z.literal("unload"), runtime: identifier, model: modelName }),
  z.strictObject({ action: z.literal("pull"), runtime: identifier, model: modelName, confirm: z.string().max(64).optional() }),
  z.strictObject({ action: z.literal("delete"), runtime: identifier, model: modelName, confirm: z.string().max(64).optional() }),
  z.strictObject({
    action: z.literal("infer"),
    runtime: identifier,
    model: modelName,
    prompt: z.string().min(1).max(4000),
    contextTokens: z.number().int().min(256).max(262144).default(4096),
  }),
]);
export type ActionRequest = z.infer<typeof actionRequest>;
/** Actions that remove or add data on disk. They require a typed confirmation of the model name. */
export const destructive = new Set<ActionRequest["action"]>(["pull", "delete"]);
/** Which independent gate each action needs. */
export const gateFor: Record<ActionRequest["action"], Gate> = {
  probe: "inspect",
  load: "models",
  unload: "models",
  pull: "models",
  delete: "models",
  infer: "inference",
};
