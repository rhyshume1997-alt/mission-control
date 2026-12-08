import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { Price } from "../workspace/core.ts";
import type { OzoProvider } from "./ozo-provider.ts";
import { inferenceLimits } from "../ozo/policy.ts";

/**
 * Execution adapters for the AI workspace. Each adapter is one way of reaching one provider: an API, a local runtime,
 * or (later) an official CLI through the desktop worker. Mission Control keeps the conversation; an adapter only turns
 * a list of messages into a reply. Credentials stay on the server: an adapter never returns, logs or forwards a key.
 */
export type Turn = { role: "user" | "assistant"; content: string };
export type StreamHooks = { signal: AbortSignal; delta: (text: string) => void };
export type Reply = { text: string; inputTokens: number | null; outputTokens: number | null; stop: string; sources?: { url: string; title: string }[]; webSearches?: number };
export type AdapterModel = { id: string; label: string; local: boolean; price: Price | null; contextTokens: number | null };
export type AdapterStatus = { state: "connected" | "not_configured" | "unavailable"; detail: string };
export type Adapter = {
  id: string;
  provider: string;
  method: "api" | "local" | "worker";
  label: string;
  status(signal: AbortSignal): Promise<AdapterStatus>;
  models(signal: AbortSignal): Promise<AdapterModel[]>;
  stream(model: string, system: string, turns: Turn[], options: { maxTokens: number; webSearch?: boolean; effort?: "low" | "medium" | "high" }, hooks: StreamHooks): Promise<Reply>;
};

// ---- Credentials: one file per provider in the integration secrets folder, readable only by the service account. ----

const keyName = (provider: string) => `workspace.${provider}`;
export function readKey(secretsDir: string, provider: string): string | null {
  try {
    const file = join(secretsDir, keyName(provider));
    if (statSync(file).size > 4096) return null;
    const key = readFileSync(file, "utf8").trim();
    return key || null;
  } catch {
    return null;
  }
}
export function keySavedAt(secretsDir: string, provider: string): number | null {
  try {
    return statSync(join(secretsDir, keyName(provider))).mtimeMs;
  } catch {
    return null;
  }
}
/** Write atomically with owner-only permissions. The key is never echoed back. */
export function writeKey(secretsDir: string, provider: string, key: string): void {
  mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
  const target = join(secretsDir, keyName(provider));
  const temp = `${target}.${process.pid}.tmp`;
  writeFileSync(temp, key.trim() + "\n", { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, target);
}
export function removeKey(secretsDir: string, provider: string): void {
  rmSync(join(secretsDir, keyName(provider)), { force: true });
}
export const keyShape: Record<string, RegExp> = {
  anthropic: /^sk-ant-[A-Za-z0-9_-]{20,300}$/,
};

// ---- Anthropic (Claude API), through the official SDK. ----

/**
 * Prices in US dollars per million tokens, from Anthropic's published price list (checked 6 December 2026). The Models
 * API has no prices, so these are configuration the owner can change in Settings; a model with no price is not offered
 * for cloud work, because its cost could not be limited.
 */
export const anthropicPrices: Record<string, Price> = {
  "claude-opus-5-5": { inputPerM: 4, outputPerM: 20 },
  "claude-sonnet-5-5": { inputPerM: 2, outputPerM: 10 },
  "claude-haiku-5-5": { inputPerM: 0.1, outputPerM: 0.5 },
  "claude-fable-5-2": { inputPerM: 8, outputPerM: 40 },
};

export function anthropicAdapter(options: { secretsDir: string; prices: () => Record<string, Price>; client?: (key: string) => Anthropic }): Adapter {
  const make = options.client ?? ((key: string) => new Anthropic({ apiKey: key, maxRetries: 1, timeout: 10 * 60_000 }));
  const client = () => {
    const key = readKey(options.secretsDir, "anthropic");
    return key ? make(key) : null;
  };
  let catalogue: { at: number; models: AdapterModel[] } | null = null;
  async function models(signal: AbortSignal): Promise<AdapterModel[]> {
    const c = client();
    if (!c) return [];
    if (catalogue && Date.now() - catalogue.at < 10 * 60_000) return catalogue.models;
    const prices = options.prices();
    const out: AdapterModel[] = [];
    for await (const m of c.models.list({ limit: 100 }, { signal })) {
      out.push({ id: m.id, label: m.display_name, local: false, price: prices[m.id] ?? null, contextTokens: (m as { max_input_tokens?: number }).max_input_tokens ?? null });
      if (out.length >= 100) break;
    }
    catalogue = { at: Date.now(), models: out };
    return out;
  }
  return {
    id: "anthropic",
    provider: "anthropic",
    method: "api",
    label: "Claude API",
    async status(signal) {
      if (!readKey(options.secretsDir, "anthropic")) return { state: "not_configured", detail: "No API key saved yet." };
      try {
        const list = await models(signal);
        return { state: "connected", detail: `${list.length} models available to this key.` };
      } catch (error) {
        catalogue = null;
        if (error instanceof Anthropic.AuthenticationError) return { state: "unavailable", detail: "The saved key was refused. Replace it in Connections." };
        if (error instanceof Anthropic.PermissionDeniedError) return { state: "unavailable", detail: "The key has no permission for the Models API." };
        if (error instanceof Anthropic.RateLimitError) return { state: "unavailable", detail: "Rate limited by Anthropic. Try again shortly." };
        if (error instanceof Anthropic.APIConnectionError) return { state: "unavailable", detail: "Could not reach api.anthropic.com." };
        return { state: "unavailable", detail: "The connection test failed." };
      }
    },
    models,
    async stream(model, system, turns, opts, hooks) {
      const c = client();
      if (!c) throw new AdapterError("not_configured", "No Claude API key is saved.");
      const tools = opts.webSearch ? [{ type: "web_search_20260209" as const, name: "web_search" as const, max_uses: 5 }, { type: "web_fetch_20260209" as const, name: "web_fetch" as const, max_uses: 5 }] : undefined;
      const sources = new Map<string, string>();
      let text = "";
      try {
        const stream = c.messages.stream(
          {
            model,
            max_tokens: opts.maxTokens,
            system,
            messages: turns,
            ...(opts.effort ? { output_config: { effort: opts.effort } } : {}),
            ...(tools ? { tools } : {}),
          } as Anthropic.MessageStreamParams,
          { signal: hooks.signal },
        );
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            text += event.delta.text;
            hooks.delta(event.delta.text);
          }
        }
        const final = await stream.finalMessage();
        for (const block of final.content as unknown as { type: string; content?: unknown; citations?: { url?: string; title?: string }[] }[]) {
          if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
            for (const r of block.content as { type: string; url?: string; title?: string }[]) if (r.type === "web_search_result" && r.url) sources.set(r.url, r.title ?? r.url);
          }
          for (const cite of block.citations ?? []) if (cite.url) sources.set(cite.url, cite.title ?? cite.url);
        }
        if (final.stop_reason === "refusal") throw new AdapterError("refused", "Claude declined this request.");
        return {
          text,
          inputTokens: final.usage.input_tokens + (final.usage.cache_read_input_tokens ?? 0) + (final.usage.cache_creation_input_tokens ?? 0),
          outputTokens: final.usage.output_tokens,
          stop: final.stop_reason ?? "end_turn",
          sources: [...sources].map(([url, title]) => ({ url, title })),
          webSearches: (final.usage as { server_tool_use?: { web_search_requests?: number } }).server_tool_use?.web_search_requests ?? 0,
        };
      } catch (error) {
        if (error instanceof AdapterError) throw error;
        if (hooks.signal.aborted) throw new AdapterError("cancelled", "Stopped.");
        if (error instanceof Anthropic.AuthenticationError) throw new AdapterError("auth", "The Claude API key was refused.");
        if (error instanceof Anthropic.RateLimitError) throw new AdapterError("rate_limited", "Anthropic is rate limiting this key. Try again shortly.");
        if (error instanceof Anthropic.BadRequestError) throw new AdapterError("bad_request", "Anthropic refused the request as invalid.");
        if (error instanceof Anthropic.APIConnectionError) throw new AdapterError("connection", "Could not reach api.anthropic.com.");
        if (error instanceof Anthropic.APIError) throw new AdapterError("provider", `Anthropic returned an error (${error.status ?? "unknown"}).`);
        throw new AdapterError("provider", "The Claude request failed.");
      }
    },
  };
}

// ---- Local models through Ollama: the same private transport Ozo uses, or a loopback runtime on this machine. ----

/** A loopback-only Ollama client for running Mission Control on the same machine as Ollama (development, or a single-PC setup). */
export function loopbackOllama(base: string, fetcher: typeof fetch = fetch): OzoProvider {
  const url = new URL(base);
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) throw new Error("Loopback Ollama must be http on 127.0.0.1");
  // Ollama can list a cloud model under an ordinary-looking local name; its tags and details then carry remote_host or
  // remote_model. Any such model is left out and refused, as the private transport does, so a prompt never leaves the
  // machine through an alias. Redirects are refused too, so a loopback answer cannot send the request elsewhere.
  const remote = (m: { remote_host?: unknown; remote_model?: unknown }) => Boolean(m.remote_host) || Boolean(m.remote_model);
  return {
    async models(signal) {
      const res = await fetcher(new URL("/api/tags", url), { signal, redirect: "error" });
      if (!res.ok) throw new Error("ollama_tags");
      const json = (await res.json()) as { models?: { name: string; digest: string; remote_host?: unknown; remote_model?: unknown }[] };
      return (json.models ?? []).filter((m) => !remote(m)).map((m) => ({ name: m.name, digest: m.digest }));
    },
    async unload(model, signal) {
      const res = await fetcher(new URL("/api/chat", url), { method: "POST", signal, redirect: "error", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, messages: [], stream: false, keep_alive: 0 }) });
      if (!res.ok) throw new Error("ollama_unload");
      await res.arrayBuffer();
    },
    async complete(model, messages, o, signal) {
      const shown = await fetcher(new URL("/api/show", url), { method: "POST", signal, redirect: "error", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }) });
      if (!shown.ok) throw new Error("ollama_show");
      if (remote((await shown.json()) as { remote_host?: unknown; remote_model?: unknown })) throw new Error("ollama_remote_model");
      const res = await fetcher(new URL("/api/chat", url), { method: "POST", signal, redirect: "error", headers: { "content-type": "application/json" }, body: JSON.stringify({
        model, messages, stream: false, think: o.think, keep_alive: o.keepAlive, truncate: false, shift: false,
        ...(o.format ? { format: o.format } : {}),
        options: { num_ctx: o.numCtx, num_predict: o.numPredict, temperature: o.temperature },
      }) });
      if (!res.ok) throw new Error("ollama_chat");
      const json = (await res.json()) as { message?: { content?: unknown }; error?: unknown };
      if (json.error || typeof json.message?.content !== "string") throw new Error("ollama_chat");
      return json.message.content;
    },
    async chat(model, messages, hooks) {
      const shown = await fetcher(new URL("/api/show", url), { method: "POST", signal: hooks.signal, redirect: "error", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }) });
      if (!shown.ok) throw new Error("ollama_show");
      if (remote((await shown.json()) as { remote_host?: unknown; remote_model?: unknown })) throw new Error("ollama_remote_model");
      const res = await fetcher(new URL("/api/chat", url), { method: "POST", signal: hooks.signal, redirect: "error", headers: { "content-type": "application/json" }, body: JSON.stringify({
        model, messages, stream: true, keep_alive: "5m", think: false,
        // The same window as the private Ozo transport, and an error rather than silent truncation when a prompt is too long.
        truncate: false, shift: false,
        options: { num_ctx: inferenceLimits.providerContext, num_predict: inferenceLimits.outputTokens },
      }) });
      if (!res.ok || !res.body) throw new Error("ollama_chat");
      hooks.started();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          hooks.activity();
          const chunk = JSON.parse(line) as { message?: { content?: string }; done?: boolean; prompt_eval_count?: number; eval_count?: number };
          if (chunk.message?.content) hooks.delta(chunk.message.content);
          if (chunk.done) {
            usage.last = { input: chunk.prompt_eval_count ?? null, output: chunk.eval_count ?? null };
            hooks.terminated();
          }
        }
      }
    },
  };
}
const usage: { last: { input: number | null; output: number | null } | null } = { last: null };

const localLabel = (name: string) => {
  const [base, tag] = name.split(":");
  const nice = (base ?? name).replace(/qwen(\d)/i, "Qwen $1").replace(/-coder/i, " Coder").replace(/(^|\s)(\w)/g, (_, a, b) => a + b.toUpperCase());
  return tag && tag !== "latest" ? `${nice} ${tag.toUpperCase()}` : nice;
};

export function ollamaAdapter(options: { provider: () => OzoProvider | undefined; via: string; lease: { acquire: (id: string) => boolean; release: (id: string) => void } }): Adapter {
  return {
    id: "ollama",
    provider: "local",
    method: "local",
    label: "Local models (Ollama)",
    async status(signal) {
      const p = options.provider();
      if (!p) return { state: "not_configured", detail: "No local model runtime is configured for this server." };
      try {
        const list = await p.models(signal);
        return { state: "connected", detail: `${list.length} local model${list.length === 1 ? "" : "s"} via ${options.via}.` };
      } catch {
        return { state: "unavailable", detail: `The local runtime did not answer (${options.via}). Is the desktop on?` };
      }
    },
    async models(signal) {
      const p = options.provider();
      if (!p) return [];
      return (await p.models(signal)).map((m) => ({ id: m.name, label: localLabel(m.name), local: true, price: null, contextTokens: null }));
    },
    async stream(model, system, turns, _opts, hooks) {
      const p = options.provider();
      if (!p) throw new AdapterError("not_configured", "No local model runtime is configured.");
      const leaseId = `ws-${Math.random().toString(36).slice(2)}`;
      if (!options.lease.acquire(leaseId)) throw new AdapterError("busy", "Your local model is busy with another job. Try again in a moment, or pick a cloud model.");
      let text = "";
      usage.last = null;
      try {
        await p.chat(model, [{ role: "system", content: system }, ...turns], { signal: hooks.signal, started() {}, activity() {}, terminated() {}, delta(t) { text += t; hooks.delta(t); } });
        const counted = usage.last as { input: number | null; output: number | null } | null;
        return { text, inputTokens: counted?.input ?? null, outputTokens: counted?.output ?? null, stop: "end_turn" };
      } catch (error) {
        if (hooks.signal.aborted) throw new AdapterError("cancelled", "Stopped.");
        throw new AdapterError("provider", error instanceof AdapterError ? error.message : "The local model did not complete the reply.");
      } finally {
        options.lease.release(leaseId);
      }
    },
  };
}

export class AdapterError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
