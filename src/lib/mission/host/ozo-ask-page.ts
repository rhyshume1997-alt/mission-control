import { lookup } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/**
 * Fetches one public web page for an Ask "look at my website" request, so the AIs can review it without any tool of their
 * own. Read only: one GET, no cookies, no credentials, no scripts run. Only the public internet is reachable: an address on
 * the home network, the tailnet, loopback, link-local or any other reserved range is refused, and the check is made on the
 * address actually connected to (a custom DNS lookup), so a name that resolves to a private address, or a redirect to one,
 * cannot reach anything inside. Ports 80 and 443 only, at most 3 redirects, 1.5 MB and 15 seconds.
 */
export const pageLimits = { bytes: 1_500_000, timeoutMs: 15_000, redirects: 3, text: 12_000 };

// Two lists: a single BlockList also matches IPv4 addresses against IPv6 rules (::ffff:0:0/96 would block every IPv4 address).
const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [net, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) blocked4.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [["::", 128], ["::1", 128], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["100::", 64], ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) blocked6.addSubnet(net, prefix, "ipv6");

/** Whether an address is somewhere this fetch may not go (anything that is not the public internet). */
export function privateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked4.check(address, "ipv4");
  // IPv4-mapped IPv6 (::ffff:a.b.c.d) is refused outright: a public site has no reason to resolve to one.
  if (family === 6) return /^::ffff:/i.test(address) || blocked6.check(address, "ipv6");
  return true;
}

export class PageError extends Error {}

/** The URL problems found before any network use, in plain words; null when it may be fetched. */
export function urlProblem(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return "That doesn't look like a web address."; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "Only ordinary web pages (http or https) can be looked at.";
  if (url.username || url.password) return "A web address with a login in it can't be looked at.";
  if (url.port && url.port !== "80" && url.port !== "443") return "Only ordinary web pages on the usual ports can be looked at.";
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host) ? privateAddress(host) : /(^|\.)(localhost|local|lan|home|internal|intranet|ts\.net|home\.arpa)$/.test(host) || !host.includes(".")) return "That address is on your own network, so it can't be looked at. Only public websites can.";
  return null;
}

/** A DNS lookup that refuses every non-public address, so the connection itself can only reach the public internet. */
export const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    const list = (Array.isArray(addresses) ? addresses : []) as { address: string; family: number }[];
    if (!list.length || list.some((a) => privateAddress(a.address))) return callback(Object.assign(new Error("private address"), { code: "EPRIVATE" }), "", 4);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
};

type Got = { status: number; location: string | null; type: string; body: string };
function getOnce(url: URL, lookupFn: LookupFunction, signal: AbortSignal): Promise<Got> {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
      method: "GET", lookup: lookupFn, signal, agent: false,
      headers: { "user-agent": "MissionControl-Ozo/1 (page review)", accept: "text/html,text/plain;q=0.9", "accept-encoding": "identity" },
    }, (response: IncomingMessage) => {
      const status = response.statusCode ?? 0;
      const location = typeof response.headers.location === "string" ? response.headers.location : null;
      const type = String(response.headers["content-type"] ?? "");
      if (status >= 300 && status < 400) { response.resume(); return resolve({ status, location, type, body: "" }); }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > pageLimits.bytes) { response.destroy(); return; }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({ status, location, type, body: Buffer.concat(chunks).toString("utf8") }));
      response.on("close", () => resolve({ status, location, type, body: Buffer.concat(chunks).toString("utf8") }));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end();
  });
}

/** Fetches the page and returns its readable text, or throws a PageError with a plain-English reason. */
export async function fetchPublicPage(raw: string, deps: { lookup?: LookupFunction; get?: typeof getOnce } = {}): Promise<{ url: string; text: string }> {
  const get = deps.get ?? getOnce;
  const lookupFn = deps.lookup ?? publicOnlyLookup;
  const signal = AbortSignal.timeout(pageLimits.timeoutMs);
  let current = raw;
  for (let hop = 0; hop <= pageLimits.redirects; hop++) {
    const problem = urlProblem(current);
    if (problem) throw new PageError(problem);
    let got: Got;
    try { got = await get(new URL(current), lookupFn, signal); } catch (error) {
      if ((error as { code?: string }).code === "EPRIVATE") throw new PageError("That website points at an address on a private network, so it wasn't looked at.");
      throw new PageError("The page couldn't be reached.");
    }
    if (got.status >= 300 && got.status < 400 && got.location) { current = new URL(got.location, current).toString(); continue; }
    if (got.status < 200 || got.status >= 300) throw new PageError(`The page answered with an error (${got.status}).`);
    if (!/text\/html|text\/plain|application\/xhtml/i.test(got.type)) throw new PageError("That address isn't a web page.");
    return { url: current, text: pageText(got.body) };
  }
  throw new PageError("The page redirected too many times.");
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => e[0] === "#" ? (() => { const n = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ""; })() : entities[e.toLowerCase()] ?? m);
const squash = (s: string) => decode(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

/**
 * The parts of a page a reviewer needs, as plain text: title, description, headings, link and image counts (with images
 * missing alt text), and the visible text. Scripts, styles and comments are dropped, never run.
 */
export function pageText(html: string): string {
  const clean = html.replace(/<!--[^]*?-->/g, " ").replace(/<(script|style|noscript|template|svg)\b[^]*?<\/\1\s*>/gi, " ");
  const title = squash(/<title\b[^>]*>([^]*?)<\/title>/i.exec(clean)?.[1] ?? "");
  const description = decode(/<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i.exec(clean)?.[1] ?? /<meta\b[^>]*content=["']([^"']*)["'][^>]*name=["']description["']/i.exec(clean)?.[1] ?? "").trim();
  const headings = [...clean.matchAll(/<(h[1-3])\b[^>]*>([^]*?)<\/\1\s*>/gi)].slice(0, 40).map((m) => `${m[1]!.toUpperCase()}: ${squash(m[2]!)}`).filter((h) => h.length > 4);
  const images = [...clean.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const noAlt = images.filter((tag) => !/\balt\s*=\s*["'][^"']+["']/i.test(tag)).length;
  const links = (clean.match(/<a\b[^>]*href=/gi) ?? []).length;
  const body = squash(/<body\b[^>]*>([^]*)<\/body>/i.exec(clean)?.[1] ?? clean);
  return [
    `Title: ${title || "(none)"}`,
    `Meta description: ${description || "(none)"}`,
    `Headings: ${headings.length ? headings.join(" | ") : "(none)"}`,
    `Links: ${links}. Images: ${images.length}, of which ${noAlt} have no alt text.`,
    "Visible text:",
    body,
  ].join("\n").slice(0, pageLimits.text);
}
