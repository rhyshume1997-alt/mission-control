// Validator for an M3U playlist and an XMLTV guide, both treated as UNTRUSTED input. Nothing here fetches anything:
// it reads a file you already have and says whether it is safe to hand to Jellyfin's Live TV. Legitimate, authorised
// sources only: this tool does not find, fetch or include any playlist.
//
//   node deploy/homelab/jellyfin/iptv/iptv-validate.mjs --m3u playlist.m3u [--xmltv guide.xml] [--allow-host name-or-ip]... [--max-bytes N]
//
// Rejects: a file over the size limit; any stream URL that is not http or https (file:, ftp:, data:, javascript:, rtsp: ...);
// user:password inside a URL; hosts that are loopback, private, link-local, carrier-grade NAT, multicast, "localhost", a
// bare name with no dot, or .local/.internal/.lan/.home.arpa, unless that exact host is passed with --allow-host (for a
// tuner on your own network); numeric tricks (decimal, hex or octal addresses) because URL parsing normalises them first.
// It cannot see what a name resolves to. Whatever fetches the playlist later must re-check the resolved address.
// XMLTV: size limit, no DOCTYPE or ENTITY (no entity expansion), must look like <tv>...</tv>.
// Errors never print a whole URL (a URL can hold an access token): only the scheme and host.
import { readFileSync, statSync } from "node:fs";
import { isIP } from "node:net";

export const LIMITS = { m3uBytes: 5 * 1024 * 1024, xmltvBytes: 50 * 1024 * 1024, maxEntries: 20000, maxLineChars: 4096, maxUrlChars: 2048 };
const BAD_SUFFIXES = [".local", ".internal", ".lan", ".home.arpa", ".localhost", ".localdomain", ".corp", ".intranet"];

function v4Parts(h) { const p = h.split(".").map(Number); return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null; }
function privateV4(h) {
  const p = v4Parts(h);
  if (!p) return false;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 192 && b === 0 && p[2] === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}
function privateV6(h) {
  const x = h.replace(/^\[|\]$/g, "").toLowerCase();
  if (x === "::" || x === "::1") return true;
  const mapped = x.match(/^::ffff:(.+)$/); // IPv4-mapped: judge the IPv4 part (URL parsing may give hex groups)
  if (mapped) {
    const g = mapped[1];
    if (g.includes(".")) return privateV4(g);
    const [hi, lo] = g.split(":").map((s) => parseInt(s, 16));
    if (Number.isInteger(hi) && Number.isInteger(lo)) return privateV4([hi >> 8, hi & 255, lo >> 8, lo & 255].join("."));
    return true;
  }
  const first = parseInt(x.split(":")[0] || "0", 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00 || x.startsWith("64:ff9b:") || x.startsWith("2001:db8");
}
/** Is this hostname (as URL parsing gives it) one that points inside a network? */
export function isInternalHost(hostname) {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (isIP(h.replace(/^\[|\]$/g, "")) === 4) return privateV4(h);
  if (h.startsWith("[") || isIP(h) === 6) return privateV6(h);
  if (h === "localhost" || !h.includes(".")) return true;
  return BAD_SUFFIXES.some((s) => h.endsWith(s));
}
/** Judges one stream or logo URL. Returns { ok: true } or { ok: false, reason } with no full URL in the reason. */
export function checkUrl(raw, allowHosts = new Set()) {
  if (typeof raw !== "string" || raw.length === 0) return { ok: false, reason: "empty address" };
  if (raw.length > LIMITS.maxUrlChars) return { ok: false, reason: "address longer than " + LIMITS.maxUrlChars + " characters" };
  if (/[\u0000-\u001f\u007f\s]/.test(raw)) return { ok: false, reason: "address holds spaces or control characters" };
  const scheme = (raw.match(/^([A-Za-z][A-Za-z0-9+.-]*):/) ?? [])[1];
  if (!scheme) return { ok: false, reason: "no scheme (a relative address is not accepted)" };
  if (!["http", "https"].includes(scheme.toLowerCase())) return { ok: false, reason: `scheme "${scheme.toLowerCase()}" is not allowed (http or https only)` };
  let u;
  try { u = new URL(raw); } catch { return { ok: false, reason: "address does not parse" }; }
  if (u.username || u.password) return { ok: false, reason: "address carries a user name or password" };
  const host = u.hostname.toLowerCase();
  if (!host) return { ok: false, reason: "no host" };
  const allowed = allowHosts.has(host) || allowHosts.has(host.replace(/^\[|\]$/g, ""));
  if (isInternalHost(host) && !allowed) return { ok: false, reason: `host ${host} is on a private, loopback or link-local network and is not in the allow-list` };
  return { ok: true, host };
}
/** Parses an M3U (extended) text. Never throws on bad content; it reports. */
export function validateM3u(text, { allowHosts = [], maxBytes = LIMITS.m3uBytes, maxEntries = LIMITS.maxEntries } = {}) {
  const allow = new Set(allowHosts.map((h) => h.toLowerCase()));
  const res = { ok: false, entries: 0, errors: [], warnings: [] };
  if (Buffer.byteLength(text, "utf8") > maxBytes) { res.errors.push(`file is larger than ${maxBytes} bytes`); return res; }
  if (text.includes("\u0000")) { res.errors.push("file holds NUL bytes (not a text playlist)"); return res; }
  const lines = text.replace(/^﻿/, "").split(/\r\n|\n|\r/);
  if (!lines.some((l) => l.trim() === "#EXTM3U" || l.startsWith("#EXTM3U "))) res.errors.push("no #EXTM3U header");
  let pendingInfo = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.length > LIMITS.maxLineChars) { res.errors.push(`line ${i + 1}: longer than ${LIMITS.maxLineChars} characters`); continue; }
    if (!line) continue;
    if (line.startsWith("#")) {
      if (line.startsWith("#EXTINF")) pendingInfo = true;
      for (const m of line.matchAll(/(?:tvg-logo|tvg-url|url-tvg|x-tvg-url)="([^"]*)"/gi)) {
        if (!m[1]) continue;
        const c = checkUrl(m[1], allow);
        if (!c.ok) res.errors.push(`line ${i + 1}: logo or guide address rejected: ${c.reason}`);
      }
      continue;
    }
    res.entries++;
    if (res.entries > maxEntries) { res.errors.push(`more than ${maxEntries} entries`); break; }
    if (!pendingInfo) res.warnings.push(`line ${i + 1}: address without an #EXTINF line`);
    pendingInfo = false;
    const c = checkUrl(line, allow);
    if (!c.ok) res.errors.push(`line ${i + 1}: stream address rejected: ${c.reason}`);
  }
  if (res.entries === 0 && res.errors.length === 0) res.errors.push("no streams found");
  res.ok = res.errors.length === 0;
  return res;
}
/** Checks an XMLTV guide without a full XML parser: size, no DTD or entities, a <tv> root, bounded element count. */
export function validateXmltv(text, { maxBytes = LIMITS.xmltvBytes } = {}) {
  const res = { ok: false, channels: 0, programmes: 0, errors: [], warnings: [] };
  if (Buffer.byteLength(text, "utf8") > maxBytes) { res.errors.push(`file is larger than ${maxBytes} bytes`); return res; }
  if (text.includes("\u0000")) res.errors.push("file holds NUL bytes");
  if (/<!DOCTYPE/i.test(text)) res.errors.push("a DOCTYPE is not allowed (it can declare entities)");
  if (/<!ENTITY/i.test(text)) res.errors.push("an ENTITY declaration is not allowed");
  if (/<\?xml-stylesheet/i.test(text)) res.errors.push("an XML stylesheet instruction is not allowed");
  if (!/<tv[\s>]/.test(text) || !/<\/tv>\s*$/.test(text.trimEnd())) res.errors.push("not an XMLTV file (no <tv> root)");
  res.channels = (text.match(/<channel[\s>]/g) ?? []).length;
  res.programmes = (text.match(/<programme[\s>]/g) ?? []).length;
  if (res.channels === 0) res.errors.push("no channels");
  for (const m of text.matchAll(/<icon[^>]*\ssrc="([^"]*)"/g)) {
    const c = checkUrl(m[1]);
    if (!c.ok) { res.errors.push(`an icon address was rejected: ${c.reason}`); break; }
  }
  res.ok = res.errors.length === 0;
  return res;
}

function main(argv) {
  const opt = { allow: [], max: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--m3u") opt.m3u = argv[++i];
    else if (a === "--xmltv") opt.xmltv = argv[++i];
    else if (a === "--allow-host") opt.allow.push(argv[++i]);
    else if (a === "--max-bytes") opt.max = Number(argv[++i]);
    else { console.error(`unknown option ${a}`); return 2; }
  }
  if (!opt.m3u && !opt.xmltv) { console.error("usage: iptv-validate.mjs --m3u FILE [--xmltv FILE] [--allow-host HOST]... [--max-bytes N]"); return 2; }
  let bad = false;
  const load = (f, cap) => { if (statSync(f).size > (opt.max ?? cap)) return null; return readFileSync(f, "utf8"); };
  if (opt.m3u) {
    const t = load(opt.m3u, LIMITS.m3uBytes);
    const r = t === null ? { ok: false, errors: ["file is larger than the limit; not read"], warnings: [], entries: 0 } : validateM3u(t, { allowHosts: opt.allow, maxBytes: opt.max ?? LIMITS.m3uBytes });
    console.log(`M3U: ${r.ok ? "OK" : "REJECTED"} (${r.entries} streams)`); [...r.errors, ...r.warnings.map((w) => "warning: " + w)].slice(0, 50).forEach((e) => console.log("  " + e)); bad ||= !r.ok;
  }
  if (opt.xmltv) {
    const t = load(opt.xmltv, LIMITS.xmltvBytes);
    const r = t === null ? { ok: false, errors: ["file is larger than the limit; not read"], channels: 0, programmes: 0 } : validateXmltv(t, { maxBytes: opt.max ?? LIMITS.xmltvBytes });
    console.log(`XMLTV: ${r.ok ? "OK" : "REJECTED"} (${r.channels} channels, ${r.programmes} programmes)`); r.errors.slice(0, 50).forEach((e) => console.log("  " + e)); bad ||= !r.ok;
  }
  return bad ? 1 : 0;
}
import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
