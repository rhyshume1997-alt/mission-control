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
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
    if (mapped) return isPrivateAddress(mapped[1]!);
    return a === "::" || a === "::1" || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || a.startsWith("ff") || a.startsWith("2001:db8");
  }
  return true;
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
