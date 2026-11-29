import { clean } from "./report.ts";

/**
 * A small, linear-time HTML fact extractor. It is not a parser for rendering: it reads tags and attributes with a
 * single forward scan (no backtracking patterns), caps the input and the number of tags, and returns bounded facts.
 */
export type PageFacts = {
  title: string; metaDescription: string; h1: string[]; h2: string[]; canonical: string; lang: string; viewport: boolean; robots: string; generator: string;
  ogTitle: string; ogImage: boolean; images: { total: number; missingAlt: number }; links: { internal: number; external: number }; scripts: number; forms: number;
  copyrightYear: number | null; contactHint: boolean; pricingHint: boolean; textChars: number; truncated: boolean;
};
const MAX_BYTES = 512 * 1024;
const MAX_TAGS = 20_000;
const skip = new Set(["script", "style", "noscript", "template"]);

function attrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  const n = raw.length;
  while (i < n) {
    while (i < n && /\s|\//.test(raw[i]!)) i++;
    let j = i;
    while (j < n && !/[\s=/>]/.test(raw[j]!)) j++;
    const name = raw.slice(i, j).toLowerCase();
    i = j;
    while (i < n && /\s/.test(raw[i]!)) i++;
    let value = "";
    if (raw[i] === "=") {
      i++;
      while (i < n && /\s/.test(raw[i]!)) i++;
      if (raw[i] === '"' || raw[i] === "'") { const q = raw[i]!; const end = raw.indexOf(q, i + 1); value = raw.slice(i + 1, end < 0 ? n : end); i = end < 0 ? n : end + 1; }
      else { j = i; while (j < n && !/\s/.test(raw[j]!)) j++; value = raw.slice(i, j); i = j; }
    }
    if (name && Object.keys(out).length < 24) out[name] = value;
  }
  return out;
}
const decode = (s: string) => s.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&nbsp;", " ").replaceAll("&copy;", "©");

export function extractFacts(html: string, pageUrl: string): PageFacts {
  const truncated = html.length > MAX_BYTES;
  const src = truncated ? html.slice(0, MAX_BYTES) : html;
  let origin = "";
  try { origin = new URL(pageUrl).hostname; } catch { /* leave empty */ }
  const f: PageFacts = { title: "", metaDescription: "", h1: [], h2: [], canonical: "", lang: "", viewport: false, robots: "", generator: "", ogTitle: "", ogImage: false, images: { total: 0, missingAlt: 0 }, links: { internal: 0, external: 0 }, scripts: 0, forms: 0, copyrightYear: null, contactHint: false, pricingHint: false, textChars: 0, truncated };
  let pos = 0;
  let tags = 0;
  let text = "";
  const textRead = (stop: string): string => { const end = src.toLowerCase().indexOf(stop, pos); const slice = src.slice(pos, end < 0 ? Math.min(src.length, pos + 400) : Math.min(end, pos + 400)); return clean(decode(slice.replace(/<[^>]*>/g, " ")), 200); };
  while (pos < src.length && tags < MAX_TAGS) {
    const lt = src.indexOf("<", pos);
    if (lt < 0) { text += src.slice(pos, pos + 50_000); break; }
    if (lt > pos && text.length < 200_000) text += src.slice(pos, lt);
    if (src.startsWith("<!--", lt)) { const end = src.indexOf("-->", lt + 4); pos = end < 0 ? src.length : end + 3; continue; }
    const gt = src.indexOf(">", lt + 1);
    if (gt < 0) break;
    tags += 1;
    const body = src.slice(lt + 1, gt);
    pos = gt + 1;
    if (body[0] === "/" || body[0] === "!") continue;
    let k = 0;
    while (k < body.length && !/[\s/]/.test(body[k]!)) k++;
    const name = body.slice(0, k).toLowerCase();
    const a = attrs(body.slice(k));
    if (skip.has(name)) { if (name === "script") f.scripts += 1; const end = src.toLowerCase().indexOf(`</${name}`, pos); pos = end < 0 ? src.length : end; continue; }
    if (name === "html") f.lang = clean(a.lang, 20);
    else if (name === "title" && !f.title) f.title = textRead("</title");
    else if (name === "h1" && f.h1.length < 6) { const t = textRead("</h1"); if (t) f.h1.push(t); }
    else if (name === "h2" && f.h2.length < 8) { const t = textRead("</h2"); if (t) f.h2.push(t); }
    else if (name === "meta") {
      const key = (a.name ?? a.property ?? "").toLowerCase();
      if (key === "description") f.metaDescription = clean(decode(a.content ?? ""), 300);
      else if (key === "viewport") f.viewport = /width\s*=\s*device-width/i.test(a.content ?? "");
      else if (key === "robots") f.robots = clean(a.content, 60).toLowerCase();
      else if (key === "generator") f.generator = clean(a.content, 60);
      else if (key === "og:title") f.ogTitle = clean(decode(a.content ?? ""), 120);
      else if (key === "og:image") f.ogImage = Boolean(a.content);
    } else if (name === "link" && (a.rel ?? "").toLowerCase() === "canonical") f.canonical = clean(a.href, 200);
    else if (name === "img") { f.images.total += 1; if (a.alt === undefined || a.alt.trim() === "") f.images.missingAlt += 1; }
    else if (name === "form") f.forms += 1;
    else if (name === "a" && a.href) {
      const href = a.href.trim();
      const lower = href.toLowerCase();
      if (lower.startsWith("mailto:") || lower.startsWith("tel:") || lower.includes("contact")) f.contactHint = true;
      if (lower.includes("pricing") || lower.includes("plans")) f.pricingHint = true;
      if (/^https?:\/\//i.test(href)) {
        try {
          if (new URL(href).hostname === origin) f.links.internal += 1;
          else f.links.external += 1;
        } catch { /* an unparsable link is not counted */ }
      }
      else if (!lower.startsWith("#") && !lower.startsWith("javascript:") && !lower.startsWith("mailto:") && !lower.startsWith("tel:")) f.links.internal += 1;
    }
  }
  const plain = decode(text.replace(/<[^>]*>/g, " "));
  f.textChars = plain.replace(/\s+/g, " ").trim().length;
  const year = /(?:©|copyright)\s{0,3}(?:\d{4}\s{0,3}[-–]\s{0,3})?(20\d\d|19\d\d)/i.exec(plain.slice(0, 200_000));
  f.copyrightYear = year ? Number(year[1]) : null;
  if (/\b(contact us|get in touch|email us|call us)\b/i.test(plain.slice(0, 200_000))) f.contactHint = true;
  return f;
}
