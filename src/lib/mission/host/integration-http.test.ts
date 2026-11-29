import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { it } from "node:test";
import { addressRefusal, checkUrl, classifyAddress, createFetcher } from "./integration-http.ts";

it("addresses are classified, and link-local, metadata and unspecified are never allowed under any rule", () => {
  const cases: [string, string][] = [["127.0.0.1", "loopback"], ["10.1.2.3", "private"], ["172.16.0.1", "private"], ["172.32.0.1", "public"], ["192.168.1.5", "private"], ["100.64.0.1", "cgnat"], ["100.128.0.1", "public"], ["169.254.169.254", "link_local"], ["0.0.0.0", "unspecified"], ["224.0.0.1", "multicast"], ["8.8.8.8", "public"], ["::1", "loopback"], ["fe80::1", "link_local"], ["fd12::1", "private"], ["::ffff:127.0.0.1", "loopback"], ["::ffff:169.254.169.254", "link_local"], ["2606:4700::1", "public"]];
  for (const [ip, expected] of cases) assert.equal(classifyAddress(ip), expected, ip);
  for (const rule of ["vendor", "public_site", "owner_service"] as const) for (const ip of ["169.254.169.254", "0.0.0.0", "224.0.0.1", "fe80::1"]) assert.ok(addressRefusal(rule, ip), `${rule} ${ip}`);
  assert.equal(addressRefusal("owner_service", "10.0.0.5"), null);
  assert.ok(addressRefusal("vendor", "10.0.0.5"));
  assert.ok(addressRefusal("public_site", "127.0.0.1"));
  assert.equal(addressRefusal("public_site", "8.8.8.8"), null);
});

it("URL rules: vendor hosts are exact and https-only, sites are public https, owner services may be private, and credentials in URLs are refused", () => {
  const vendor = ["api.github.com"];
  const ok = (url: string, rule: "vendor" | "public_site" | "owner_service") => checkUrl({ url, rule }, vendor).ok;
  assert.equal(ok("https://api.github.com/repos/a/b", "vendor"), true);
  for (const bad of ["http://api.github.com/x", "https://api.github.com:8443/x", "https://api.github.com.evil.test/x", "https://evil.test/x", "https://user:pw@api.github.com/x", "https://169.254.169.254/x", "https://10.0.0.1/x", "ftp://api.github.com/x", "not a url", "https://API.GITHUB.COM.evil.test/"]) assert.equal(ok(bad, "vendor"), false, bad);
  assert.equal(ok("https://example.test/health", "public_site"), true);
  for (const bad of ["http://example.test", "https://127.0.0.1/", "https://192.168.1.1/", "https://example.test:444/", "https://a:b@example.test/"]) assert.equal(ok(bad, "public_site"), false, bad);
  for (const good of ["https://n8n.example.test/api/v1/executions", "http://10.0.0.5:5678/api/v1/executions", "http://127.0.0.1:5678/x", "http://100.64.1.2:5678/x", "https://192.168.1.5/x"]) assert.equal(ok(good, "owner_service"), true, good);
  for (const bad of ["http://n8n.example.test/x", "http://8.8.8.8/x", "https://169.254.169.254/latest/meta-data", "http://169.254.169.254/x", "ftp://10.0.0.1/x", "https://0.0.0.0/x"]) assert.equal(ok(bad, "owner_service"), false, bad);
});

type Double = { url: string; seen: { headers: Record<string, string | string[] | undefined>; url: string; method: string }[]; mode: { current: string }; close: () => Promise<void> };
async function double(): Promise<Double> {
  const seen: Double["seen"] = [];
  const mode = { current: "ok" };
  const server: Server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push({ headers: req.headers, url: req.url ?? "", method: req.method ?? "" });
      if (mode.current === "redirect") { res.writeHead(302, { location: "http://169.254.169.254/" }); return res.end(); }
      if (mode.current === "html") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>"); }
      if (mode.current === "huge") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ pad: "x".repeat(2_000_000) })); }
      if (mode.current === "slow") return;
      if (mode.current === "gzip") { res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" }); return res.end("{}"); }
      if (mode.current === "garbage") { res.writeHead(200, { "content-type": "application/json" }); return res.end("{nope"); }
      if (mode.current === "error") { res.writeHead(500, { "content-type": "application/json" }); return res.end('{"error":"SECRET-VENDOR-TEXT"}'); }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, mode, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

it("the real client sends the credential header only to the permitted host, never follows redirects, and fails closed on bad responses", async () => {
  const d = await double();
  try {
    const fetch = createFetcher({ vendorHosts: [], timeoutMs: 600, maxBytes: 100_000 });
    const spec = { id: "x", method: "GET" as const, url: `${d.url}/api/v1/executions?limit=1`, rule: "owner_service" as const };
    const good = await fetch(spec, { "x-n8n-api-key": "SECRET-KEY-VALUE" });
    assert.deepEqual([good.ok, (good as any).json], [true, { ok: true }]);
    assert.equal(d.seen[0]!.headers["x-n8n-api-key"], "SECRET-KEY-VALUE");
    assert.equal(d.seen[0]!.headers.cookie, undefined);
    assert.equal(d.seen[0]!.method, "GET");
    for (const [mode, code] of [["redirect", "refused_redirect"], ["html", "bad_content_type"], ["huge", "too_large"], ["slow", "timeout"], ["gzip", "bad_response"], ["garbage", "bad_response"], ["error", "bad_response"]] as const) {
      d.mode.current = mode;
      const r = await fetch(spec, {});
      assert.equal(r.ok, false, mode);
      assert.equal((r as any).code, code, mode);
      assert.equal(JSON.stringify(r).includes("SECRET-VENDOR-TEXT"), false, "vendor error text is never surfaced");
    }
    d.mode.current = "ok";
    const hits = d.seen.length;
    const refused = await Promise.all([
      fetch({ id: "a", method: "GET", url: "https://127.0.0.1/", rule: "public_site" }, {}),
      fetch({ id: "b", method: "GET", url: "https://169.254.169.254/latest/meta-data", rule: "owner_service" }, {}),
      fetch({ id: "c", method: "GET", url: "https://evil.test/", rule: "vendor" }, {}),
    ]);
    assert.deepEqual(refused.map((r) => (r as any).code), ["target_refused", "target_refused", "target_refused"]);
    assert.equal(d.seen.length, hits, "a refused target is never contacted");
    // A hostname that resolves to a private address is refused for a public-site probe, by the validated lookup.
    const rebinding = createFetcher({ vendorHosts: [], resolver: ((_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: "127.0.0.1", family: 4 }])) as never });
    const r = await rebinding({ id: "d", method: "GET", url: "https://looks-public.example.test/", rule: "public_site", probe: true }, {});
    assert.deepEqual([r.ok, (r as any).code], [false, "target_refused"]);
  } finally { await d.close(); }
});
