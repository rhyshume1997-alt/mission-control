import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchPublicPage, pageText, PageError, privateAddress, publicOnlyLookup, urlProblem } from "./ozo-ask-page.ts";

describe("Ozo Ask page fetch: public web only", () => {
  it("refuses anything on the home network, the tailnet or a reserved range", () => {
    for (const a of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.20.0.1", "100.100.1.1", "169.254.169.254", "0.0.0.0", "::1", "fd7a:115c:a1e0::1", "fe80::1", "::ffff:192.168.1.1", "::ffff:8.8.8.8", "not-an-ip"]) assert.equal(privateAddress(a), true, a);
    for (const a of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) assert.equal(privateAddress(a), false, a);
  });

  it("refuses odd addresses before any network use", () => {
    assert.match(urlProblem("file:///C:/Users/secret.txt")!, /ordinary web pages/);
    assert.match(urlProblem("https://user:pw@example.com")!, /login/);
    assert.match(urlProblem("https://example.com:8080/")!, /usual ports/);
    assert.match(urlProblem("https://homelab.tail2152e0.ts.net")!, /own network/);
    assert.match(urlProblem("http://localhost/")!, /own network/);
    assert.match(urlProblem("http://192.168.1.10/")!, /own network/);
    assert.match(urlProblem("http://[::1]/")!, /own network/);
    assert.equal(urlProblem("https://example.com/pricing"), null);
  });

  it("checks the address actually connected to: a name that resolves privately is refused", async () => {
    const r = await new Promise<{ error: NodeJS.ErrnoException | null }>((resolve) => publicOnlyLookup("localhost", {}, (error) => resolve({ error })));
    assert.equal(r.error?.code, "EPRIVATE");
  });

  it("re-checks every redirect, so a public page cannot bounce the fetch inside", async () => {
    const seen: string[] = [];
    await assert.rejects(fetchPublicPage("https://example.com/", { get: async (url) => { seen.push(url.toString()); return { status: 302, location: "http://192.168.1.1/admin", type: "", body: "" }; } }), (e: unknown) => e instanceof PageError && /own network/.test(e.message));
    assert.deepEqual(seen, ["https://example.com/"]);
  });

  it("only reads web pages", async () => {
    await assert.rejects(fetchPublicPage("https://example.com/f.zip", { get: async () => ({ status: 200, location: null, type: "application/zip", body: "PK" }) }), /isn't a web page/);
    await assert.rejects(fetchPublicPage("https://example.com/", { get: async () => ({ status: 404, location: null, type: "text/html", body: "" }) }), /error \(404\)/);
  });

  it("keeps what a reviewer needs and drops scripts and styles unrun", () => {
    const t = pageText(`<html><head><title>RDH &amp; Co</title><meta name="description" content="Coaching"><style>.x{}</style><script>alert("hi")</script></head>
      <body><h1>Get fit</h1><img src="a.png"><img src="b.png" alt="Rhys"><a href="/book">Book</a><p>Join&nbsp;now</p></body></html>`);
    assert.match(t, /Title: RDH & Co/);
    assert.match(t, /Meta description: Coaching/);
    assert.match(t, /H1: Get fit/);
    assert.match(t, /Images: 2, of which 1 have no alt text/);
    assert.match(t, /Join now/);
    assert.doesNotMatch(t, /alert|\.x\{\}/);
  });
});
