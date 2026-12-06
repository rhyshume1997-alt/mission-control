import { lookup as dnsLookup } from "node:dns";
import { isIP } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { RequestSpec, Result } from "../business/live/types.ts";

/**
 * The only outbound HTTP client for business integrations. Read requests only, to hosts that pass the rule for the request,
 * with no redirects, no cookies, bounded time and size, and the connection made to the address that was validated.
 */
export type AddressClass = "loopback" | "private" | "cgnat" | "link_local" | "unspecified" | "multicast" | "public";
export function classifyAddress(ip: string): AddressClass {
  const v4 = ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split(".").map(Number) as [number, number];
    if (a === 0) return "unspecified";
    if (a === 127) return "loopback";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "private";
    if (a === 100 && b >= 64 && b <= 127) return "cgnat";
    if (a === 169 && b === 254) return "link_local";
    if (a >= 224) return "multicast";
    return "public";
  }
  const x = v4.toLowerCase();
  if (x === "::" ) return "unspecified";
  if (x === "::1") return "loopback";
  if (x.startsWith("fe8") || x.startsWith("fe9") || x.startsWith("fea") || x.startsWith("feb")) return "link_local";
  if (x.startsWith("fc") || x.startsWith("fd")) return "private";
  if (x.startsWith("ff")) return "multicast";
  return "public";
}
/** A refusal reason for connecting to this address under this rule, or null if it is allowed. */
export function addressRefusal(rule: RequestSpec["rule"], ip: string): string | null {
  const c = classifyAddress(ip);
  if (c === "link_local" || c === "unspecified" || c === "multicast") return `address class ${c} is never allowed`;
  if (rule === "owner_service") return null;
  return c === "public" ? null : `address class ${c} is not allowed for this request`;
}
export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };
export function checkUrl(spec: Pick<RequestSpec, "url" | "rule">, vendorHosts: readonly string[]): UrlCheck {
  let url: URL;
  try { url = new URL(spec.url); } catch { return { ok: false, reason: "invalid url" }; }
  if (url.username || url.password) return { ok: false, reason: "credentials in url" };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const literal = isIP(host) !== 0;
  if (spec.rule === "owner_service") {
    if (url.protocol === "http:") {
      if (!literal) return { ok: false, reason: "plain http is only allowed to a private address literal" };
      const c = classifyAddress(host);
      if (c !== "loopback" && c !== "private" && c !== "cgnat") return { ok: false, reason: "plain http is only allowed to a private address literal" };
    } else if (url.protocol !== "https:") return { ok: false, reason: "scheme not allowed" };
    if (literal) { const r = addressRefusal("owner_service", host); if (r) return { ok: false, reason: r }; }
    return { ok: true, url };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "https required" };
  if (url.port !== "") return { ok: false, reason: "only the default https port is allowed" };
  if (spec.rule === "vendor" && !vendorHosts.includes(host)) return { ok: false, reason: "host is not an allowed vendor host" };
  if (literal) { const r = addressRefusal(spec.rule, host); if (r) return { ok: false, reason: r }; }
  return { ok: true, url };
}

export type Fetcher = (spec: RequestSpec, auth: Record<string, string>, signal?: AbortSignal) => Promise<Result>;
export type FetchOptions = { vendorHosts: readonly string[]; timeoutMs?: number; maxBytes?: number; resolver?: typeof dnsLookup };

export function createFetcher(options: FetchOptions): Fetcher {
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  const resolve = options.resolver ?? dnsLookup;
  return (spec, auth, signal) => new Promise<Result>((done) => {
    const started = Date.now();
    const elapsed = () => Date.now() - started;
    if (signal?.aborted) return done({ ok: false, status: null, code: "cancelled", ms: 0 });
    const checked = checkUrl(spec, options.vendorHosts);
    if (!checked.ok) return done({ ok: false, status: null, code: "target_refused", ms: 0 });
    const url = checked.url;
    let settled = false;
    const finish = (r: Result) => { if (settled) return; settled = true; clearTimeout(deadline); signal?.removeEventListener("abort", onAbort); done(r); };
    const onAbort = () => { finish({ ok: false, status: null, code: "cancelled", ms: elapsed() }); outbound.destroy(); };
    signal?.addEventListener("abort", onAbort);
    if (spec.form && spec.json) return done({ ok: false, status: null, code: "target_refused", ms: 0 });
    const body = spec.form ? new URLSearchParams(spec.form).toString() : spec.json ? JSON.stringify(spec.json) : undefined;
    const bodyType = spec.form ? "application/x-www-form-urlencoded" : "application/json";
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const safeLookup = ((hostname: string, opts: { all?: boolean }, cb: (...a: unknown[]) => void) => {
      const host = hostname.replace(/^\[|\]$/g, "");
      const give = (address: string, family: number) => (opts?.all ? cb(null, [{ address, family }]) : cb(null, address, family));
      if (isIP(host)) return addressRefusal(spec.rule, host) ? cb(new Error("target_refused")) : give(host, isIP(host));
      resolve(host, { all: true }, (err, addrs) => {
        if (err || !addrs.length) return cb(err ?? new Error("unreachable"));
        for (const a of addrs) if (addressRefusal(spec.rule, a.address)) return cb(new Error("target_refused"));
        give(addrs[0]!.address, addrs[0]!.family);
      });
    }) as never;
    const outbound = send({
      host: url.hostname.replace(/^\[|\]$/g, ""), port: url.port || (url.protocol === "https:" ? 443 : 80), method: spec.method, path: url.pathname + url.search, agent: false, lookup: safeLookup,
      headers: { accept: "application/json", "accept-encoding": "identity", "user-agent": "MissionControl-readonly/1", ...(spec.headers ?? {}), ...auth, ...(body ? { "content-type": bodyType, "content-length": Buffer.byteLength(body) } : {}) },
    }, (response) => {
      const status = response.statusCode ?? 0;
      let ssl: number | null = null;
      try {
        const cert = (response.socket as { getPeerCertificate?: () => { valid_to?: string } }).getPeerCertificate?.();
        if (cert?.valid_to) ssl = Math.floor((Date.parse(cert.valid_to) - Date.now()) / 86_400_000);
      } catch { /* no certificate information */ }
      if (spec.probe) {
        // An availability probe reads a little, measures time, and never follows a redirect: a redirect still means the site answered.
        let got = 0;
        response.on("data", (c: Buffer) => { got += c.length; if (got > 65_536) { finish({ ok: true, status, json: null, ms: elapsed(), sslDaysLeft: ssl }); response.destroy(); } });
        response.on("end", () => finish({ ok: true, status, json: null, ms: elapsed(), sslDaysLeft: ssl }));
        response.on("error", () => finish({ ok: false, status, code: "unreachable", ms: elapsed() }));
        return;
      }
      if (spec.page) {
        const headers: Record<string, string> = {};
        for (const k of ["location", "strict-transport-security", "x-content-type-options", "content-security-policy", "x-frame-options", "server", "content-type", "last-modified"]) { const v = response.headers[k]; if (typeof v === "string") headers[k] = v.slice(0, 300); }
        const type = (headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
        if (status >= 300 && status < 400) { finish({ ok: true, status, json: { headers, body: "", truncated: false }, ms: elapsed(), sslDaysLeft: ssl }); return response.destroy(); }
        if (status !== 200 && status < 400) { finish({ ok: true, status, json: { headers, body: "", truncated: false }, ms: elapsed(), sslDaysLeft: ssl }); return response.destroy(); }
        if (status >= 400) { finish({ ok: true, status, json: { headers, body: "", truncated: false }, ms: elapsed(), sslDaysLeft: ssl }); return response.destroy(); }
        if (!["text/html", "application/xhtml+xml", "text/plain", "application/json", "text/markdown"].includes(type)) { finish({ ok: false, status, code: "bad_content_type", ms: elapsed() }); return response.destroy(); }
        const parts: Buffer[] = [];
        let size = 0;
        let cut = false;
        response.on("data", (c: Buffer) => { if (size >= 512 * 1024) { cut = true; return; } parts.push(c); size += c.length; if (size > 512 * 1024) cut = true; });
        response.on("error", () => finish({ ok: false, status, code: "unreachable", ms: elapsed() }));
        response.on("end", () => finish({ ok: true, status, json: { headers, body: Buffer.concat(parts).toString("utf8").slice(0, 512 * 1024), truncated: cut }, ms: elapsed(), sslDaysLeft: ssl }));
        return;
      }
      if (status >= 300 && status < 400) { finish({ ok: false, status, code: "refused_redirect", ms: elapsed() }); return response.destroy(); }
      const type = String(response.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      const encoding = String(response.headers["content-encoding"] ?? "identity").toLowerCase();
      if (status !== 200 || encoding !== "identity") { finish({ ok: false, status, code: "bad_response", ms: elapsed() }); return response.destroy(); }
      if (type !== "application/json" && !type.endsWith("+json")) { finish({ ok: false, status, code: "bad_content_type", ms: elapsed() }); return response.destroy(); }
      const chunks: Buffer[] = [];
      let length = 0;
      response.on("data", (c: Buffer) => { length += c.length; if (length > maxBytes) { finish({ ok: false, status, code: "too_large", ms: elapsed() }); response.destroy(); } else chunks.push(c); });
      response.on("error", () => finish({ ok: false, status, code: "unreachable", ms: elapsed() }));
      response.on("end", () => { try { finish({ ok: true, status, json: JSON.parse(Buffer.concat(chunks).toString("utf8")), ms: elapsed() }); } catch { finish({ ok: false, status, code: "bad_response", ms: elapsed() }); } });
    });
    const deadline = setTimeout(() => { finish({ ok: false, status: null, code: "timeout", ms: elapsed() }); outbound.destroy(); }, timeoutMs);
    outbound.on("error", (e) => finish({ ok: false, status: null, code: /target_refused/.test(String(e.message)) ? "target_refused" : "unreachable", ms: elapsed() }));
    outbound.end(body);
  });
}
