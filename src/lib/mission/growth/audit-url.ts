/**
 * Which addresses a site audit may visit. The owner types the address; the audit runner opens it in a real browser, so an
 * address that points inside the owner's own network must be refused. The host checks the text here; the runner checks again
 * after it has looked the name up (isPrivateAddress), because a public-looking name can resolve to a private address.
 * A redirect the browser follows afterwards is not controlled by either check: the runner reports the final address it
 * reached, and the summary records it so a surprise is visible.
 */
export type AuditUrlResult = { ok: true; url: string; host: string } | { ok: false; reason: string };

const blockedSuffixes = [".local", ".localhost", ".internal", ".lan", ".home", ".home.arpa", ".corp", ".ts.net", ".onion", ".test", ".invalid", ".example"];

/** True for loopback, private, link-local, shared (CGNAT, which includes Tailscale), documentation and multicast addresses. */
export function isPrivateAddress(address: string): boolean {
  const a = address.trim().toLowerCase();
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (v4) {
    const [p, q] = [Number(v4[1]), Number(v4[2])];
    if ([p, q, Number(v4[3]), Number(v4[4])].some((n) => n > 255)) return true;
    return p === 0 || p === 10 || p === 127 || p >= 224 ||
      (p === 100 && q >= 64 && q <= 127) || (p === 169 && q === 254) || (p === 172 && q >= 16 && q <= 31) ||
      (p === 192 && q === 168) || (p === 192 && q === 0) || (p === 198 && (q === 18 || q === 19 || q === 51)) || (p === 203 && q === 0);
  }
  if (a.includes(":")) {
    const bytes = parseIpv6(a);
    if (!bytes) return true; // anything that is not a well-formed address is refused
    const v4 = (x: number, y: number, z: number, w: number) => isPrivateAddress(`${bytes[x]}.${bytes[y]}.${bytes[z]}.${bytes[w]}`);
    const zero = (from: number, to: number) => bytes.slice(from, to).every((n) => n === 0);
    if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) return v4(12, 13, 14, 15); // IPv4-mapped, including ::ffff:7f00:1
    if (zero(0, 12)) return v4(12, 13, 14, 15); // IPv4-compatible ::a.b.c.d (also ::, ::1)
    if (bytes[0] === 0 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
      if (zero(4, 12)) return v4(12, 13, 14, 15); // NAT64 64:ff9b::/96
      if (bytes[4] === 0 && bytes[5] === 1) return v4(6, 7, 9, 10); // 64:ff9b:1::/48 (RFC 6052: the byte after the /48 prefix is skipped)
    }
    if (bytes[0] === 0x20 && bytes[1] === 0x02) return v4(2, 3, 4, 5); // 6to4 2002::/16
    if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0xc0) return true; // fec0::/10, deprecated site-local
    if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2]! < 2) return true; // 2001::/23, IETF protocol assignments (Teredo and others)
    return (bytes[0]! & 0xfe) === 0xfc || (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) || bytes[0] === 0xff || (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8);
  }
  return true;
}

/** Parse an IPv6 address (with optional zone and dotted IPv4 tail) to 16 bytes, or null if it is not well formed. */
function parseIpv6(text: string): number[] | null {
  let a = text.split("%")[0]!;
  const tail = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  let extra: number[] = [];
  if (tail) {
    extra = tail.slice(1, 5).map(Number);
    if (extra.some((n) => n > 255)) return null;
    a = a.slice(0, a.length - tail[0].length) + "0:0";
  }
  const halves = a.split("::");
  if (halves.length > 2) return null;
  const group = (part: string) => (part === "" ? [] : part.split(":"));
  const head = group(halves[0]!); const rest = halves.length === 2 ? group(halves[1]!) : [];
  const all = [...head, ...rest];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const missing = 8 - all.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const words = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest].map((g) => parseInt(g, 16));
  const bytes = words.flatMap((w) => [w >> 8, w & 255]);
  if (tail) bytes.splice(12, 4, ...extra);
  return bytes.length === 16 ? bytes : null;
}

export function checkAuditUrl(raw: string): AuditUrlResult {
  const text = raw.trim();
  if (text.length < 4 || text.length > 200) return { ok: false, reason: "The address must be between 4 and 200 characters." };
  let parsed: URL;
  try { parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`); } catch { return { ok: false, reason: "That is not a web address." }; }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { ok: false, reason: "Only http and https addresses can be audited." };
  if (parsed.username || parsed.password) return { ok: false, reason: "Remove the user name and password from the address." };
  if (parsed.port && parsed.port !== "80" && parsed.port !== "443") return { ok: false, reason: "Only the standard web ports can be audited." };
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || host.includes(":")) return { ok: false, reason: "Use the site's name, not an IP address." };
  if (/^[\d.]+$/.test(host)) return { ok: false, reason: "Use the site's name, not an IP address." };
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host) && !/^xn--/.test(host)) return { ok: false, reason: "That is not a public site name." };
  if (host === "localhost" || blockedSuffixes.some((s) => host.endsWith(s))) return { ok: false, reason: "Addresses inside your own network cannot be audited." };
  // Query strings and fragments can carry tokens, so they are dropped.
  const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
  return { ok: true, url: `${parsed.protocol}//${host}${path}`, host };
}
