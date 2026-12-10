import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

/**
 * Research tools for missions. Every tool is read-only, reaches only the public internet, and returns text that is
 * treated as untrusted data. None needs a key or costs money. Each result carries the sources it came from, so a
 * deliverable can cite real pages.
 */
export type Source = { url: string; title: string; excerpt: string };
export type ToolResult = { ok: boolean; text: string; sources: Source[]; error?: string };
export type Tool = { id: string; label: string; description: string; run: (input: string, signal: AbortSignal) => Promise<ToolResult> };
export type Fetcher = (url: string, signal: AbortSignal, opts?: { accept?: string; maxBytes?: number }) => Promise<{ status: number; contentType: string; body: string; finalUrl: string }>;

const USER_AGENT = "MissionControl-research/1.0 (personal, read-only)";

/** Addresses a public fetch must never reach: this machine, the private network, Tailscale, link-local, multicast and so on. */
export function isPrivateAddress(address: string): boolean {
  const v = isIP(address);
  if (v === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number, number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (v === 6) {
    const x = address.toLowerCase();
    if (x === "::" || x === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (mapped) return isPrivateAddress(mapped[1]!);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x) || x.startsWith("64:ff9b:") || x.startsWith("2001:db8");
  }
  return true;
}

/** The DNS answer is checked at connection time, so a name cannot pass the check and then resolve somewhere private. */
function guardedLookup(hostname: string, options: object, callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void) {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const list = addresses as LookupAddress[];
    const bad = list.find((a) => isPrivateAddress(a.address));
    if (!list.length || bad) return callback(Object.assign(new Error("blocked_private_address"), { code: "EBLOCKED" }), "", 0);
    if ((options as { all?: boolean }).all) return callback(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
}

/** Fetch a public http(s) page: no credentials, at most 3 redirects (each checked again), a size cap and a time limit. */
export const publicFetch: Fetcher = async (url, signal, opts = {}) => {
  const maxBytes = opts.maxBytes ?? 1_500_000;
  let current = new URL(url);
  for (let hop = 0; hop < 4; hop++) {
    if (current.protocol !== "https:" && current.protocol !== "http:") throw new Error("Only http and https addresses can be fetched.");
    if (current.username || current.password) throw new Error("Addresses with credentials are refused.");
    if (isIP(current.hostname.replace(/^\[|\]$/g, "")) && isPrivateAddress(current.hostname.replace(/^\[|\]$/g, ""))) throw new Error("Private addresses are refused.");
    if (/(^|\.)(localhost|local|internal|ts\.net|home\.arpa)$/i.test(current.hostname)) throw new Error("Private addresses are refused.");
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = (current.protocol === "https:" ? httpsRequest : httpRequest)(current, {
        method: "GET",
        lookup: guardedLookup as never,
        headers: { "user-agent": USER_AGENT, accept: opts.accept ?? "text/html,application/json;q=0.9,text/plain;q=0.8", "accept-encoding": "identity" },
        signal,
        timeout: 15_000,
      }, resolve);
      req.on("timeout", () => req.destroy(new Error("The page took too long to respond.")));
      req.on("error", reject);
      req.end();
    });
    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      current = new URL(res.headers.location, current);
      continue;
    }
    const contentType = String(res.headers["content-type"] ?? "");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res) {
      size += (chunk as Buffer).length;
      if (size > maxBytes) { res.destroy(); break; }
      chunks.push(chunk as Buffer);
    }
    return { status: res.statusCode ?? 0, contentType, body: Buffer.concat(chunks).toString("utf8"), finalUrl: current.toString() };
  }
  throw new Error("Too many redirects.");
};

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
/** Readable text from HTML. Scripts, styles and markup are removed; nothing from the page is ever run. */
export function htmlToText(html: string): { title: string; text: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? "";
  const text = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|form)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|p|div|li|h[1-6]|tr|section|article)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => entities[e.toLowerCase()] ?? (e.startsWith("#x") ? String.fromCodePoint(parseInt(e.slice(2), 16)) : e.startsWith("#") ? String.fromCodePoint(Number(e.slice(1))) : m))
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
  return { title: decode(title), text };
}
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_m, e: string) => entities[e] ?? _m);

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function researchTools(fetcher: Fetcher = publicFetch): Tool[] {
  const json = async (url: string, signal: AbortSignal) => {
    const r = await fetcher(url, signal, { accept: "application/json" });
    if (r.status !== 200) throw new Error(`The service answered ${r.status}.`);
    return JSON.parse(r.body) as Record<string, unknown>;
  };
  const fail = (error: unknown): ToolResult => ({ ok: false, text: "", sources: [], error: error instanceof Error ? error.message : "failed" });
  return [
    {
      id: "hacker_news",
      label: "Hacker News search",
      description: "Recent technology stories and discussion, with points and comment counts (Algolia's public Hacker News API).",
      async run(query, signal) {
        try {
          const since = Math.floor(Date.now() / 1000) - 180 * 86_400;
          const data = await json(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=8&numericFilters=created_at_i>${since}`, signal);
          const hits = (data.hits as { title?: string; url?: string; points?: number; num_comments?: number; created_at?: string; objectID: string }[]) ?? [];
          const sources = hits.filter((h) => h.title).map((h) => ({
            url: `https://news.ycombinator.com/item?id=${h.objectID}`,
            title: clip(h.title!, 160),
            excerpt: `${h.points ?? 0} points, ${h.num_comments ?? 0} comments, ${String(h.created_at ?? "").slice(0, 10)}${h.url ? `; links to ${new URL(h.url).hostname}` : ""}`,
          }));
          return { ok: true, sources, text: sources.map((s) => `${s.title} (${s.excerpt})`).join("\n") || "No stories found." };
        } catch (e) { return fail(e); }
      },
    },
    {
      id: "github",
      label: "GitHub repository search",
      description: "Popular public repositories for a topic, with stars and descriptions (GitHub's public search API, no sign-in).",
      async run(query, signal) {
        try {
          const data = await json(`https://api.github.com/search/repositories?q=${encodeURIComponent(`${query} stars:>50 pushed:>${new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10)}`)}&sort=stars&order=desc&per_page=6`, signal);
          const items = (data.items as { full_name: string; html_url: string; description?: string; stargazers_count: number; pushed_at?: string }[]) ?? [];
          const sources = items.map((i) => ({ url: i.html_url, title: i.full_name, excerpt: clip(`${i.stargazers_count.toLocaleString("en-GB")} stars; last push ${String(i.pushed_at ?? "").slice(0, 10)}. ${i.description ?? ""}`, 300) }));
          return { ok: true, sources, text: sources.map((s) => `${s.title}: ${s.excerpt}`).join("\n") || "No repositories found." };
        } catch (e) { return fail(e); }
      },
    },
    {
      id: "wikipedia",
      label: "Wikipedia search",
      description: "Background on a topic from English Wikipedia (public API).",
      async run(query, signal) {
        try {
          const data = await json(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=4&srsearch=${encodeURIComponent(query)}`, signal);
          const items = ((data.query as { search?: { title: string; snippet: string }[] } | undefined)?.search) ?? [];
          const sources = items.map((i) => ({ url: `https://en.wikipedia.org/wiki/${encodeURIComponent(i.title.replace(/ /g, "_"))}`, title: `Wikipedia: ${i.title}`, excerpt: clip(htmlToText(i.snippet).text, 300) }));
          return { ok: true, sources, text: sources.map((s) => `${s.title}: ${s.excerpt}`).join("\n") || "No articles found." };
        } catch (e) { return fail(e); }
      },
    },
    {
      id: "fetch_page",
      label: "Read a public web page",
      description: "Fetch one public web page and return its readable text. Private and local addresses are refused.",
      async run(url, signal) {
        try {
          const r = await fetcher(url, signal);
          if (r.status !== 200) throw new Error(`The page answered ${r.status}.`);
          const { title, text } = /json/.test(r.contentType) ? { title: r.finalUrl, text: r.body } : htmlToText(r.body);
          return { ok: true, sources: [{ url: r.finalUrl, title: clip(title || r.finalUrl, 160), excerpt: clip(text, 300) }], text: clip(text, 8000) };
        } catch (e) { return fail(e); }
      },
    },
  ];
}
