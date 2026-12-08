import { request } from "node:https";
import type { IncomingMessage } from "node:http";
import { checkServerIdentity, type PeerCertificate } from "node:tls";
import { isIPv4 } from "node:net";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { inferenceLimits as limits } from "../ozo/policy.ts";

export const ollamaVersion = "0.40.19";
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type Model = { name: string; digest: string };
export type OzoProvider = {
  models: (signal: AbortSignal) => Promise<Model[]>;
  chat: (
    model: string,
    messages: ChatMessage[],
    hooks: {
      signal: AbortSignal;
      started: () => void;
      activity: () => void;
      delta: (text: string) => void;
      terminated: () => void;
    },
  ) => Promise<void>;
  /** Ask the runtime to unload a model now (an empty chat with keep_alive 0). Used when the desktop is under resource pressure. */
  unload?: (model: string, signal: AbortSignal) => Promise<void>;
  /**
   * One short, non-streamed answer with explicit load options (context window, keep-alive, JSON schema). Used by Ozo's small
   * local brain only. Providers that cannot honour the options omit it, and the caller then treats the local model as unavailable.
   */
  complete?: (model: string, messages: ChatMessage[], options: CompleteOptions, signal: AbortSignal) => Promise<string>;
};
export type CompleteOptions = { numCtx: number; numPredict: number; temperature: number; keepAlive: string | 0; format?: object; think: false };

export const modelName = z
  .string()
  .max(100)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*:[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
  .refine((name) => !/cloud|remote/i.test(name));
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const model = z.object({
  name: modelName,
  digest,
  remote_host: z.literal("").optional(),
  remote_model: z.literal("").optional(),
});
const entries = z
  .array(z.strictObject({ name: modelName, digest }))
  .min(1)
  .max(16)
  .refine((models) => new Set(models.map((item) => item.name)).size === models.length);
const frame = z.object({
  model: modelName,
  done: z.boolean(),
  message: z.object({
    role: z.literal("assistant"),
    content: z.string(),
    thinking: z.literal("").optional(),
    tool_calls: z.array(z.never()).max(0).optional(),
    images: z.array(z.never()).max(0).optional(),
  }),
  error: z.never().optional(),
  remote_host: z.literal("").optional(),
  remote_model: z.literal("").optional(),
  done_reason: z.enum(["stop", "length"]).optional(),
  eval_count: z.number().int().min(0).max(limits.outputTokens).optional(),
  prompt_eval_count: z.number().int().min(0).max(limits.inputTokens).optional(),
});

export function privateAddress(value: string): boolean {
  if (!isIPv4(value)) return false;
  const [a, b] = value.split(".").map(Number);
  return (
    a === 10 ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b! >= 64 && b! <= 127)
  );
}

function parseJson(text: string): unknown {
  return JSON.parse(text);
}

export async function readChat(
  res: AsyncIterable<Uint8Array> & { readonly complete?: boolean },
  name: string,
  hooks: Parameters<OzoProvider["chat"]>[2],
) {
  let buffered = Buffer.alloc(0);
  let received = 0;
  let output = 0;
  let terminalText: string | null = null;
  const decode = new TextDecoder("utf-8", { fatal: true });
  for await (const part of res) {
    hooks.signal.throwIfAborted();
    if (part.byteLength === 0) continue;
    if (terminalText !== null) throw new Error("provider_terminal");
    received += part.byteLength;
    if (received > limits.wireBytes) throw new Error("provider_wire_limit");
    buffered = Buffer.concat([buffered, part]);
    let end: number;
    while ((end = buffered.indexOf(10)) >= 0) {
      if (end > limits.frameBytes) throw new Error("provider_frame_limit");
      const parsed = frame.parse(parseJson(decode.decode(buffered.subarray(0, end))));
      buffered = buffered.subarray(end + 1);
      if (parsed.model !== name) throw new Error("provider_model_mismatch");
      output += Buffer.byteLength(parsed.message.content);
      if (output > limits.outputBytes) throw new Error("provider_output_limit");
      if (parsed.done) {
        if (
          !parsed.done_reason ||
          parsed.eval_count === undefined ||
          parsed.prompt_eval_count === undefined ||
          buffered.length !== 0
        )
          throw new Error("provider_terminal");
        terminalText = parsed.message.content;
        hooks.activity();
        break;
      }
      hooks.activity();
      if (parsed.message.content) hooks.delta(parsed.message.content);
    }
    if (buffered.length > limits.frameBytes) throw new Error("provider_frame_limit");
  }
  hooks.signal.throwIfAborted();
  if (terminalText === null || res.complete === false) throw new Error("provider_incomplete");
  // A terminal frame is only evidence once the entire HTTP body has been validated.
  if (terminalText) hooks.delta(terminalText);
  hooks.signal.throwIfAborted();
  hooks.terminated();
}

const metadataLimit = 128 * 1024;

export function verifyOllamaPeer(host: string, fingerprint: string, certificate: PeerCertificate) {
  return (
    checkServerIdentity(host, certificate) ??
    (certificate.fingerprint256 === fingerprint ? undefined : new Error("provider_identity"))
  );
}

export function allowsOllamaResponse(
  status: number | undefined,
  contentType: string | undefined,
  encoding: string | undefined,
  chat: boolean,
) {
  const expected = chat ? "application/x-ndjson" : "application/json";
  return (
    status === 200 &&
    contentType?.split(";")[0]?.trim() === expected &&
    (!encoding || encoding === "identity")
  );
}

export function configuredOllama(env: NodeJS.ProcessEnv): OzoProvider | undefined {
  if (env.MC_OZO_INFERENCE !== "1") return undefined;
  const host = env.MC_OZO_HOST ?? "";
  const address = env.MC_OZO_IPV4 ?? "";
  const fingerprint = env.MC_OZO_CERT_SHA256 ?? "";
  if (
    host.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+internal$/.test(host) ||
    !privateAddress(address) ||
    !/^[A-F0-9]{2}(?::[A-F0-9]{2}){31}$/.test(fingerprint)
  ) {
    throw new Error("Invalid Ozo private transport configuration");
  }

  let allowed: Model[];
  let tls: { ca: Buffer; cert: Buffer; key: Buffer };
  try {
    function file(name: string) {
      const data = readFileSync(env[name] ?? "");
      if (!data.length || data.length > 64 * 1024) throw new Error("credential_size");
      return data;
    }
    allowed = entries.parse(parseJson(env.MC_OZO_MODELS ?? ""));
    tls = {
      ca: file("MC_OZO_CA_FILE"),
      cert: file("MC_OZO_CLIENT_CERT_FILE"),
      key: file("MC_OZO_CLIENT_KEY_FILE"),
    };
  } catch {
    throw new Error("Invalid Ozo model allowlist or transport credentials");
  }
  // The exact Ollama release Ozo accepts. It stays an exact pin; the operator may name the
  // release actually installed on the private host instead of the one Ozo was built against.
  const version = env.MC_OZO_OLLAMA_VERSION ?? ollamaVersion;
  if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)) {
    throw new Error("Invalid Ozo private transport configuration");
  }
  return privateOllama({ host, address, port: 443, fingerprint, tls, allowed, version });
}

/**
 * The mTLS transport behind configuredOllama. Production always reaches it through
 * configuredOllama, which fixes port 443 and a private address; tests call it directly so a
 * real TLS server on an ephemeral loopback port can exercise pinning and client certificates.
 */
export function privateOllama(options: {
  host: string;
  address: string;
  port: number;
  fingerprint: string;
  tls: { ca: Buffer; cert: Buffer; key: Buffer };
  allowed: Model[];
  version: string;
}): OzoProvider {
  const { host, address, port, fingerprint, tls, allowed, version } = options;

  function exchange(
    path: "/api/version" | "/api/tags" | "/api/show" | "/api/chat",
    signal: AbortSignal,
    payload?: object,
    started?: () => void,
  ): Promise<IncomingMessage> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const body = payload ? JSON.stringify(payload) : undefined;
      started?.(); // From here a failure is treated as ambiguous.
      const outbound = request(
        {
          ...tls,
          hostname: address,
          servername: host,
          port,
          path,
          agent: false,
          minVersion: "TLSv1.2",
          rejectUnauthorized: true,
          signal,
          maxHeaderSize: 8192,
          method: body ? "POST" : "GET",
          headers: {
            host,
            accept: path === "/api/chat" ? "application/x-ndjson" : "application/json",
            "accept-encoding": "identity",
            ...(body
              ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) }
              : {}),
          },
          checkServerIdentity: (_name, certificate) =>
            verifyOllamaPeer(host, fingerprint, certificate),
        },
        (res) => {
          clearTimeout(connect);
          if (
            !allowsOllamaResponse(
              res.statusCode,
              res.headers["content-type"],
              res.headers["content-encoding"],
              path === "/api/chat",
            )
          ) {
            res.destroy();
            reject(new Error("provider_response"));
            return;
          }
          resolve(res);
        },
      );
      const connect = setTimeout(
        () => outbound.destroy(new Error("provider_connect_timeout")),
        limits.connectionMs,
      );
      outbound.once("socket", (socket) =>
        socket.once("secureConnect", () => clearTimeout(connect)),
      );
      outbound.once("error", (error) => {
        clearTimeout(connect);
        reject(error);
      });
      outbound.end(body);
    });
  }

  async function json(
    path: "/api/version" | "/api/tags" | "/api/show",
    signal: AbortSignal,
    body?: object,
  ) {
    const res = await exchange(
      path,
      AbortSignal.any([signal, AbortSignal.timeout(limits.connectionMs)]),
      body,
    );
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const part of res) {
      const chunk = Buffer.from(part);
      size += chunk.length;
      if (size > metadataLimit) throw new Error("provider_metadata_limit");
      chunks.push(chunk);
    }
    return parseJson(Buffer.concat(chunks).toString("utf8"));
  }

  async function models(signal: AbortSignal) {
    const descriptor = z
      .object({ version: z.string().max(32) })
      .parse(await json("/api/version", signal));
    if (descriptor.version !== version) return [];
    const inventory = z
      .object({ models: z.array(z.unknown()).max(256) })
      .parse(await json("/api/tags", signal));
    return allowed.filter((entry) =>
      inventory.models.some((candidate) => {
        const installed = model.safeParse(candidate);
        return (
          installed.success &&
          installed.data.name === entry.name &&
          installed.data.digest === entry.digest
        );
      }),
    );
  }

  return {
    models,
    async unload(name, signal) {
      const res = await exchange(
        "/api/chat",
        AbortSignal.any([signal, AbortSignal.timeout(limits.connectionMs)]),
        { model: name, messages: [], stream: false, keep_alive: 0 },
      );
      let size = 0;
      for await (const part of res) {
        size += Buffer.from(part).length;
        if (size > metadataLimit) throw new Error("provider_metadata_limit");
      }
    },
    async chat(name, messages, hooks) {
      if (!(await models(hooks.signal)).some((entry) => entry.name === name))
        throw new Error("provider_model_unavailable");
      const description = z
        .object({
          capabilities: z.array(z.string()).max(64),
          model_info: z.record(z.string(), z.unknown()),
          remote_model: z.literal("").optional(),
          remote_host: z.literal("").optional(),
        })
        .parse(await json("/api/show", hooks.signal, { model: name }));
      const arch = description.model_info["general.architecture"];
      const ctx =
        typeof arch === "string" ? description.model_info[`${arch}.context_length`] : undefined;
      if (
        !description.capabilities.includes("completion") ||
        typeof ctx !== "number" ||
        ctx < limits.providerContext
      ) {
        throw new Error("provider_context_unavailable");
      }
      const res = await exchange(
        "/api/chat",
        hooks.signal,
        {
          model: name,
          messages,
          stream: true,
          think: false,
          truncate: false,
          shift: false,
          // Owner decision (6 December 2026): keep the model loaded for 5 minutes so follow-up replies are quick; Ollama still unloads it after that.
          keep_alive: "5m",
          options: { num_ctx: limits.providerContext, num_predict: limits.outputTokens },
        },
        hooks.started,
      );
      try {
        await readChat(res, name, hooks);
      } finally {
        res.destroy();
      }
    },
  };
}
