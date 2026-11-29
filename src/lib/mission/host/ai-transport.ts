import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIPv4 } from "node:net";
import { RuntimeError } from "../ai/contracts.ts";
import { ollamaPaths, type Transport } from "../ai/ollama.ts";
import { privateAddress } from "./ozo-provider.ts";

/** Loopback, RFC 1918 and the 100.64.0.0/10 tailnet range. Nothing else is ever contacted. */
export const runtimeAddress = (value: string) => isIPv4(value) && (value.startsWith("127.") || privateAddress(value));

export type Endpoint = { protocol: "http:" | "https:"; host: string; port: number };

/**
 * Accepts only `http(s)://<IPv4 literal>:<port>`. No hostname (so no DNS rebinding), no credentials,
 * no path, query or fragment. Returns null for anything else.
 */
export function parseEndpoint(value: string): Endpoint | null {
  // One strict shape. A hostname, userinfo, path, query, fragment, whitespace, a trailing slash, or any
  // non-canonical IPv4 spelling (octal, hex, short forms) fails the pattern.
  const match = /^(https?):\/\/((?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}):([1-9][0-9]{0,4})$/.exec(String(value));
  if (!match) return null;
  const port = Number(match[3]);
  if (port > 65535 || !runtimeAddress(match[2]!)) return null;
  return { protocol: `${match[1]}:` as Endpoint["protocol"], host: match[2]!, port };
}

export type TransportOptions = { timeoutMs?: number; maxBytes?: number; maxRequestBytes?: number };

/**
 * Production transport for a configured endpoint. Fixed paths only, bounded time and size, JSON only,
 * redirects refused, identity encoding only, and the address is re-checked on every request.
 */
export function createPrivateTransport(endpoint: string, options: TransportOptions = {}): Transport {
  const timeoutMs = options.timeoutMs ?? 3000;
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  return {
    request(method, path, body) {
      return new Promise((resolve, reject) => {
        const target = parseEndpoint(endpoint);
        if (!target || !runtimeAddress(target.host)) return reject(new RuntimeError("not_private"));
        if (!(ollamaPaths as readonly string[]).includes(path)) return reject(new RuntimeError("path_not_allowed"));
        const payload = body === undefined ? undefined : JSON.stringify(body);
        if (payload !== undefined && payload.length > (options.maxRequestBytes ?? 16_384)) return reject(new RuntimeError("too_large"));
        const send = target.protocol === "https:" ? httpsRequest : httpRequest;
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          fn();
        };
        const outbound = send(
          {
            host: target.host,
            port: target.port,
            method,
            path,
            agent: false,
            headers: {
              accept: "application/json",
              "accept-encoding": "identity",
              ...(payload === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }),
            },
          },
          (response) => {
            const status = response.statusCode ?? 0;
            if (status >= 300 && status < 400) {
              response.destroy();
              return finish(() => reject(new RuntimeError("refused_redirect")));
            }
            const type = String(response.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
            const encoding = String(response.headers["content-encoding"] ?? "identity").toLowerCase();
            if (status !== 200 || encoding !== "identity") {
              response.destroy();
              return finish(() => reject(new RuntimeError("bad_response")));
            }
            if (type !== "application/json") {
              response.destroy();
              return finish(() => reject(new RuntimeError("bad_content_type")));
            }
            const chunks: Buffer[] = [];
            let length = 0;
            response.on("data", (chunk: Buffer) => {
              length += chunk.length;
              if (length > maxBytes) {
                response.destroy();
                finish(() => reject(new RuntimeError("too_large")));
              } else chunks.push(chunk);
            });
            response.on("error", () => finish(() => reject(new RuntimeError("unreachable"))));
            response.on("end", () =>
              finish(() => {
                try {
                  resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
                } catch {
                  reject(new RuntimeError("bad_response"));
                }
              }),
            );
          },
        );
        const deadline = setTimeout(() => {
          outbound.destroy();
          finish(() => reject(new RuntimeError("timeout")));
        }, timeoutMs);
        outbound.on("error", () => finish(() => reject(new RuntimeError("unreachable"))));
        outbound.end(payload);
      });
    },
    stream(method, path, body, onLine, streamOptions = {}) {
      return new Promise<void>((resolve, reject) => {
        const target = parseEndpoint(endpoint);
        if (!target || !runtimeAddress(target.host)) return reject(new RuntimeError("not_private"));
        if (path !== "/api/chat" && path !== "/api/generate") return reject(new RuntimeError("path_not_allowed"));
        const payload = JSON.stringify(body);
        if (payload.length > (options.maxRequestBytes ?? 16_384)) return reject(new RuntimeError("too_large"));
        if (streamOptions.signal?.aborted) return reject(new RuntimeError("cancelled"));
        const limit = streamOptions.maxBytes ?? 4 * 1024 * 1024;
        const maxLines = streamOptions.maxLines ?? 20_000;
        const send = target.protocol === "https:" ? httpsRequest : httpRequest;
        let settled = false;
        let outbound: ReturnType<typeof httpRequest> | null = null;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          streamOptions.signal?.removeEventListener("abort", onAbort);
          fn();
        };
        const onAbort = () => { finish(() => reject(new RuntimeError("cancelled"))); outbound?.destroy(); };
        streamOptions.signal?.addEventListener("abort", onAbort);
        outbound = send(
          { host: target.host, port: target.port, method, path, agent: false, headers: { accept: "application/x-ndjson, application/json", "accept-encoding": "identity", "content-type": "application/json", "content-length": Buffer.byteLength(payload) } },
          (response) => {
            const status = response.statusCode ?? 0;
            if (status >= 300 && status < 400) { finish(() => reject(new RuntimeError("refused_redirect"))); return response.destroy(); }
            const type = String(response.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
            const encoding = String(response.headers["content-encoding"] ?? "identity").toLowerCase();
            if (status !== 200 || encoding !== "identity") { finish(() => reject(new RuntimeError("bad_response"))); return response.destroy(); }
            if (type !== "application/x-ndjson" && type !== "application/json") { finish(() => reject(new RuntimeError("bad_content_type"))); return response.destroy(); }
            let received = 0;
            let lines = 0;
            let pending = "";
            const emit = (line: string) => { if (line.trim()) { lines += 1; if (lines > maxLines) throw new RuntimeError("too_large"); onLine(line); } };
            response.setEncoding("utf8");
            response.on("data", (chunk: string) => {
              received += Buffer.byteLength(chunk);
              if (received > limit) { finish(() => reject(new RuntimeError("too_large"))); return response.destroy(); }
              pending += chunk;
              if (pending.length > 1024 * 1024 && !pending.includes("\n")) { finish(() => reject(new RuntimeError("too_large"))); return response.destroy(); }
              try {
                let nl = pending.indexOf("\n");
                while (nl >= 0) { emit(pending.slice(0, nl)); pending = pending.slice(nl + 1); nl = pending.indexOf("\n"); }
              } catch (error) {
                finish(() => reject(error instanceof RuntimeError ? error : new RuntimeError("bad_response")));
                response.destroy();
              }
            });
            response.on("error", () => finish(() => reject(new RuntimeError("unreachable"))));
            response.on("aborted", () => finish(() => reject(new RuntimeError("unreachable"))));
            response.on("end", () => finish(() => { try { emit(pending); resolve(); } catch (error) { reject(error instanceof RuntimeError ? error : new RuntimeError("bad_response")); } }));
          },
        );
        const deadline = setTimeout(() => { finish(() => reject(new RuntimeError("timeout"))); outbound?.destroy(); }, streamOptions.timeoutMs ?? timeoutMs);
        outbound.on("error", () => finish(() => reject(new RuntimeError("unreachable"))));
        outbound.end(payload);
      });
    },
  };
}
