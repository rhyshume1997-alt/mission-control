import { z } from "zod";
import {
  RuntimeError,
  modelName,
  perfRecord,
  runtimeSnapshot,
  type LoadedModel,
  type ModelInfo,
  type PerfRecord,
  type RuntimeKind,
  type RuntimeSnapshot,
} from "./contracts.ts";

/**
 * Ollama adapter over its documented REST API. Every field is parsed defensively: an unknown or
 * malformed value becomes null, never a guess and never an exception that loses the rest of the
 * snapshot. Runtime output is untrusted data.
 */
export type StreamOptions = { signal?: AbortSignal; timeoutMs?: number; maxBytes?: number; maxLines?: number };
export type Transport = {
  request(method: "GET" | "POST" | "DELETE", path: string, body?: object): Promise<unknown>;
  /** Streamed newline-delimited JSON. Rejects with RuntimeError("cancelled") when the signal fires. Optional: test doubles may omit it. */
  stream?(method: "POST", path: string, body: object, onLine: (line: string) => void, options?: StreamOptions): Promise<void>;
};

/** The only paths this adapter ever uses. The production transport enforces the same list. */
export const ollamaPaths = ["/api/version", "/api/tags", "/api/ps", "/api/show", "/api/generate", "/api/chat", "/api/pull", "/api/delete"] as const;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const int = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const timeOf = (value: unknown): number | null => {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};
const safe = <T>(schema: z.ZodType<T>, value: unknown): T | null => {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
};
const label = (value: unknown) => safe(z.string().regex(/^[a-zA-Z0-9 ._()+/-]{1,48}$/), value);

/** "8.0B" -> 8, "70B" -> 70, "137M" -> 0.137, anything else -> null. */
export function parseParameterSize(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^([0-9]{1,4}(?:\.[0-9]{1,3})?)\s?([KMBT])$/i.exec(value.trim());
  if (!match) return null;
  const scale = { K: 1e-6, M: 1e-3, B: 1, T: 1000 }[match[2]!.toUpperCase() as "K" | "M" | "B" | "T"];
  return Number((Number(match[1]) * scale).toFixed(4));
}

export function parseVersion(json: unknown): string | null {
  return safe(z.string().regex(/^[0-9][0-9A-Za-z.+-]{0,31}$/), record(json).version);
}

const shortDigest = (value: unknown) => {
  const hex = typeof value === "string" ? value.replace(/^sha256:/, "").toLowerCase() : "";
  return /^[a-f0-9]{12,64}$/.test(hex) ? hex.slice(0, 12) : null;
};

export function parseTags(json: unknown): ModelInfo[] {
  const rows = record(json).models;
  if (!Array.isArray(rows)) throw new RuntimeError("bad_response");
  const seen = new Set<string>();
  const out: ModelInfo[] = [];
  for (const raw of rows.slice(0, 500)) {
    const row = record(raw);
    const details = record(row.details);
    const name = safe(modelName, row.name ?? row.model);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      digest: shortDigest(row.digest),
      sizeBytes: int(row.size) ?? 0,
      family: label(details.family),
      paramsB: parseParameterSize(details.parameter_size),
      quantization: safe(z.string().regex(/^[A-Za-z0-9_.-]{1,24}$/), details.quantization_level),
      format: safe(z.string().regex(/^[a-z0-9_.-]{1,16}$/), details.format),
      contextLength: null,
      layers: null,
      kvHeads: null,
      headDim: null,
      modifiedAt: timeOf(row.modified_at),
    });
  }
  return out;
}

export function parsePs(json: unknown): LoadedModel[] {
  const rows = record(json).models;
  if (!Array.isArray(rows)) throw new RuntimeError("bad_response");
  const out: LoadedModel[] = [];
  for (const raw of rows.slice(0, 32)) {
    const row = record(raw);
    const name = safe(modelName, row.name ?? row.model);
    if (!name) continue;
    const size = int(row.size) ?? 0;
    // A runtime can never hold more in GPU memory than the model occupies.
    const vram = Math.min(int(row.size_vram) ?? 0, size);
    out.push({
      name,
      sizeBytes: size,
      vramBytes: vram,
      contextConfigured: int(row.context_length),
      expiresAt: timeOf(row.expires_at),
    });
  }
  return out;
}

/** Architecture facts from /api/show model_info, using the documented `<arch>.<key>` names. */
export function parseShow(json: unknown) {
  const info = record(record(json).model_info);
  const arch = typeof info["general.architecture"] === "string" ? info["general.architecture"] : "";
  if (!/^[a-z0-9_]{1,24}$/.test(arch)) return { contextLength: null, layers: null, kvHeads: null, headDim: null };
  const heads = int(info[`${arch}.attention.head_count`]);
  const embedding = int(info[`${arch}.embedding_length`]);
  const keyLength = int(info[`${arch}.attention.key_length`]);
  return {
    contextLength: int(info[`${arch}.context_length`]),
    layers: int(info[`${arch}.block_count`]),
    kvHeads: int(info[`${arch}.attention.head_count_kv`]) ?? heads,
    headDim: keyLength ?? (heads && embedding ? Math.floor(embedding / heads) : null),
  };
}

/** Timings from the final object of a real /api/chat or /api/generate response. */
export function parsePerf(runtime: string, model: string, at: number, json: unknown): PerfRecord | null {
  const r = record(json);
  const evalNs = int(r.eval_duration);
  const evalTokens = int(r.eval_count);
  if (!evalNs || evalTokens === null) return null;
  return safe(perfRecord, {
    runtime,
    model,
    at,
    evalTokens,
    evalNs,
    promptTokens: int(r.prompt_eval_count) ?? 0,
    promptNs: int(r.prompt_eval_duration) ?? 0,
    loadNs: int(r.load_duration) ?? 0,
    source: "runtime_reported",
  });
}

/** Build a snapshot from a transport. A partial failure keeps what was read and names the problem. */
export async function ollamaSnapshot(
  runtime: string,
  transport: Transport,
  now: number,
  source: RuntimeSnapshot["source"] = "runtime",
): Promise<RuntimeSnapshot> {
  const base = { runtime, kind: "ollama" as RuntimeKind, at: now, source };
  let version: string | null = null;
  try {
    version = parseVersion(await transport.request("GET", "/api/version"));
  } catch (error) {
    const code = error instanceof RuntimeError ? error.code : "unreachable";
    return runtimeSnapshotOf({ ...base, status: code === "unreachable" || code === "timeout" ? "unreachable" : "error", version: null, models: [], loaded: [], errors: [code] });
  }
  const errors: RuntimeSnapshot["errors"] = [];
  let models: ModelInfo[] = [];
  let loaded: LoadedModel[] = [];
  try {
    models = parseTags(await transport.request("GET", "/api/tags"));
  } catch (error) {
    errors.push(error instanceof RuntimeError ? error.code : "bad_response");
  }
  try {
    loaded = parsePs(await transport.request("GET", "/api/ps"));
  } catch (error) {
    errors.push(error instanceof RuntimeError ? error.code : "bad_response");
  }
  // Architecture needs one /api/show per model. Bounded, and a failure only lowers estimate confidence.
  const detailed: ModelInfo[] = [];
  for (const model of models.slice(0, 24)) {
    try {
      const shown = parseShow(await transport.request("POST", "/api/show", { model: model.name }));
      detailed.push({ ...model, ...shown });
    } catch (error) {
      if (!errors.includes("partial")) errors.push("partial");
      detailed.push(model);
      if (error instanceof RuntimeError && error.code === "refused_redirect") break;
    }
  }
  return runtimeSnapshotOf({
    ...base,
    status: "reachable",
    version,
    models: [...detailed, ...models.slice(24)],
    loaded,
    errors: errors.slice(0, 8),
  });
}

/** Final validation: a snapshot that breaks the contract is refused whole rather than stored. */
function runtimeSnapshotOf(value: unknown): RuntimeSnapshot {
  return runtimeSnapshot.parse(value);
}

/** A reading with no models. Stored when a fresh probe cannot be saved, so the previous model list is not still current. */
export function unreachableRuntimeReading(runtime: string, at: number): RuntimeSnapshot {
  return runtimeSnapshotOf({
    runtime, kind: "ollama", at, status: "unreachable", version: null, models: [], loaded: [], errors: ["unreachable"], source: "runtime",
  });
}

/**
 * Store the probe. If that store is refused, or the probe throws, store an unreachable reading with no models.
 * If the store refuses both, the previous reading stays and this returns "unchanged".
 */
export async function ingestFreshReading(
  ingest: (snapshot: RuntimeSnapshot) => void,
  read: () => Promise<RuntimeSnapshot>,
  runtime: string,
  at: number,
): Promise<"stored" | "unreachable" | "unchanged"> {
  try {
    ingest(await read());
    return "stored";
  } catch {
    try {
      ingest(unreachableRuntimeReading(runtime, at));
      return "unreachable";
    } catch {
      return "unchanged";
    }
  }
}

/** Planned requests for the controlled actions. Building a plan never contacts the runtime. */
export type PlannedRequest = { method: "GET" | "POST" | "DELETE"; path: string; body?: object; summary: string };
export const ollamaPlans = {
  load: (model: string, keepAlive: string): PlannedRequest => ({
    method: "POST",
    path: "/api/generate",
    body: { model, keep_alive: keepAlive },
    summary: `Load ${model} into memory for ${keepAlive}`,
  }),
  unload: (model: string): PlannedRequest => ({
    method: "POST",
    path: "/api/generate",
    body: { model, keep_alive: 0 },
    summary: `Unload ${model} from memory`,
  }),
  pull: (model: string): PlannedRequest => ({
    method: "POST",
    path: "/api/pull",
    body: { model, stream: false },
    summary: `Download ${model} to the runtime's storage`,
  }),
  delete: (model: string): PlannedRequest => ({
    method: "DELETE",
    path: "/api/delete",
    body: { model },
    summary: `Delete ${model} from the runtime's storage`,
  }),
  infer: (model: string, prompt: string, contextTokens: number): PlannedRequest => ({
    method: "POST",
    path: "/api/chat",
    body: { model, stream: false, messages: [{ role: "user", content: prompt }], options: { num_ctx: contextTokens } },
    summary: `Run one generation on ${model} with a ${contextTokens} token context`,
  }),
};

// --- v1.1: bounded, streamed chat execution -------------------------------------------------------------
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type ChatOptions = { contextTokens: number; maxTokens: number; temperature: number; keepAlive?: string };

/** A streamed chat request. Building it never contacts the runtime. */
export function chatPlan(model: string, messages: ChatMessage[], o: ChatOptions): PlannedRequest {
  return {
    method: "POST",
    path: "/api/chat",
    body: { model, stream: true, messages, keep_alive: o.keepAlive ?? "5m", options: { num_ctx: o.contextTokens, num_predict: o.maxTokens, temperature: o.temperature } },
    summary: `Stream one chat on ${model} with a ${o.contextTokens} token context and at most ${o.maxTokens} generated tokens`,
  };
}

/** A deliberately conservative token estimate: three characters per token. Over-counting only ever trims more. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 3);

export type Fitted = { messages: ChatMessage[]; truncated: boolean; inputTokens: number; droppedChars: number };
/**
 * Keep the request inside the context window. The system message and the closing instruction are never trimmed; the
 * data block between them is cut in the middle, keeping its start and end, and the cut is announced in the text itself.
 */
export function fitMessages(system: string, preamble: string, data: string, closing: string, contextTokens: number, reserveOutput: number): Fitted {
  const budget = Math.max(0, contextTokens - reserveOutput - 64);
  const fixed = estimateTokens(system) + estimateTokens(preamble) + estimateTokens(closing);
  const room = Math.max(0, (budget - fixed) * 3);
  let body = data;
  let dropped = 0;
  if (data.length > room) {
    const marker = "\n[... middle of the input removed to fit the model's context ...]\n";
    const keep = Math.max(0, room - marker.length);
    const head = Math.ceil(keep * 0.6);
    body = data.slice(0, head) + marker + data.slice(data.length - (keep - head));
    dropped = data.length - (keep > 0 ? keep : 0);
    if (keep <= 0) body = "";
  }
  const user = `${preamble}\n<<<DATA\n${body}\nDATA>>>\n${closing}`;
  return { messages: [{ role: "system", content: system }, { role: "user", content: user }], truncated: dropped > 0, inputTokens: estimateTokens(system) + estimateTokens(user), droppedChars: dropped };
}

export type StreamEvent = { delta: string; done: boolean; final: unknown | null };
/** One line of Ollama's newline-delimited stream. A malformed line is an error, never skipped silently. */
export function parseStreamLine(line: string): StreamEvent | null {
  let json: unknown;
  try { json = JSON.parse(line); } catch { return null; }
  const r = record(json);
  if (typeof r.error === "string") return null;
  const message = record(r.message);
  const delta = typeof message.content === "string" ? message.content : typeof r.response === "string" ? r.response : "";
  const done = r.done === true;
  return { delta, done, final: done ? r : null };
}

/** DeepSeek R1 style reasoning appears between think tags. Keep it separate from the answer and treat it as untrusted. */
export function splitReasoning(text: string): { answer: string; reasoning: string } {
  const reasoning: string[] = [];
  const answer = text.replace(/<think>([\s\S]*?)(?:<\/think>|$)/g, (_m, inner: string) => { reasoning.push(inner.trim()); return ""; }).trim();
  return { answer, reasoning: reasoning.join("\n\n") };
}
