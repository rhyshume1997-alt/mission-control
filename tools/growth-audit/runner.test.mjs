// Tests the runner's own safeguards with STAND-IN child scripts (labelled): no browser, no Lighthouse, no network.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { chromeNetworkFlags, checkTarget, finalAddressOk, hostResolverRules, runChild } from "./runner-lib.mjs";

const dir = mkdtempSync(join(tmpdir(), "growth-runner-"));
const script = (name, body) => { const p = join(dir, name); writeFileSync(p, body); return p; };

it("a stand-in child that reports a summary is accepted", async () => {
  const p = script("ok.mjs", `console.log("noise"); console.log(JSON.stringify({ok:true,summary:{tool:"lighthouse"}}));`);
  assert.deepEqual(await runChild(p, [], { timeoutMs: 10_000 }), { ok: true, summary: { tool: "lighthouse" } });
});
it("a stand-in child that hangs is stopped at the timeout", async () => {
  const p = script("hang.mjs", `setInterval(() => {}, 1000);`);
  const started = Date.now();
  const r = await runChild(p, [], { timeoutMs: 1500 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /ran out of time/);
  assert.ok(Date.now() - started < 8000);
});
it("a stand-in child that prints too much is stopped", async () => {
  const p = script("flood.mjs", `setInterval(() => process.stdout.write("x".repeat(100000)), 5);`);
  const r = await runChild(p, [], { timeoutMs: 10_000, maxOutputBytes: 200_000 });
  assert.match(r.reason, /too much output/);
});
it("a stand-in child that exceeds its heap limit fails instead of taking the machine's memory", async () => {
  const p = script("hog.mjs", `const a = []; for (;;) a.push(new Array(1e6).fill("y".repeat(10)));`);
  const r = await runChild(p, [], { timeoutMs: 30_000, heapMb: 64 });
  assert.equal(r.ok, false);
});
it("the child's environment holds no credential", async () => {
  process.env.MC_GROWTH_RUNNER_TOKEN = "should-not-pass";
  const p = script("env.mjs", `console.log(JSON.stringify({ok:true,summary:{leak:Object.keys(process.env).filter(k=>k.startsWith("MC_GROWTH_RUNNER"))}}));`);
  assert.deepEqual((await runChild(p, [], { timeoutMs: 10_000 })).summary, { leak: [] });
});
it("a name that resolves to a private address is refused after lookup", async () => {
  assert.equal((await checkTarget("https://looks-public.example.com", async () => [{ address: "10.0.0.5" }])).ok, false);
  assert.equal((await checkTarget("https://looks-public.example.com", async () => [{ address: "93.184.216.34" }, { address: "100.78.237.15" }])).ok, false, "any private answer refuses");
  assert.equal((await checkTarget("https://looks-public.example.com", async () => { throw new Error("nxdomain"); })).ok, false);
  assert.deepEqual(await checkTarget("https://site.example.com/a?x=1", async () => [{ address: "93.184.216.34" }]), { ok: true, url: "https://site.example.com/a", host: "site.example.com", ip: "93.184.216.34" });
});
const pub = async () => [{ address: "93.184.216.34" }];
it("the checked address is pinned, and a name with any private answer is never pinned", async () => {
  assert.deepEqual(await checkTarget("https://site.example.com", async () => [{ address: "2606:2800:220:1::1" }, { address: "93.184.216.34" }]), { ok: true, url: "https://site.example.com", host: "site.example.com", ip: "93.184.216.34" });
  assert.equal(hostResolverRules("site.example.com", "93.184.216.34"), "--host-resolver-rules=MAP site.example.com 93.184.216.34, MAP * ~NOTFOUND");
  assert.ok(hostResolverRules("site.example.com", "2606:2800:220:1::1").includes("MAP site.example.com [2606:2800:220:1::1]"));
  for (const bad of ["127.0.0.1", "100.78.237.15", "fd00::1", "10.0.0.1"]) assert.throws(() => hostResolverRules("site.example.com", bad), /refused/);
  assert.throws(() => hostResolverRules("a b, MAP * 127.0.0.1", "93.184.216.34"), /refused/, "no rule injection through the host");
});
it("after a run: a redirect to loopback, to the tailnet, to an IP literal or to another name is discarded", async () => {
  assert.equal((await finalAddressOk("https://site.example.com/", "site.example.com", pub)).ok, true);
  assert.equal((await finalAddressOk("https://site.example.com/a/b", "site.example.com", pub)).ok, true);
  for (const final of ["http://127.0.0.1/admin", "http://100.78.237.15:3443/", "http://[::1]/", "http://192.168.1.1/", "https://other.example.org/", "https://www.site.example.com/", "file:///etc/passwd", "chrome-error://chromewebdata/", "", "not a url"]) {
    assert.equal((await finalAddressOk(final, "site.example.com", pub)).ok, false, final);
  }
});
it("DNS rebinding: a name that answers publicly for the check and privately afterwards is discarded", async () => {
  let calls = 0;
  const rebinding = async () => (++calls === 1 ? [{ address: "93.184.216.34" }] : [{ address: "127.0.0.1" }]);
  const target = await checkTarget("https://site.example.com", rebinding);
  assert.equal(target.ok, true);
  const after = await finalAddressOk("https://site.example.com/", target.host, rebinding);
  assert.equal(after.ok, false);
  assert.match(after.reason, /private address/);
  assert.equal((await finalAddressOk("https://site.example.com/", "site.example.com", async () => { throw new Error("gone"); })).ok, false);
});

// A real browser, with a local server standing in for a hostile site. Skipped where no Chrome or Edge is installed.
const chrome = process.env.MC_GROWTH_CHROME || ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => existsSync(p));
function listen(handler) { return new Promise((resolve) => { const srv = createServer(handler); srv.listen(0, "127.0.0.1", () => resolve(srv)); }); }
function dom(url, rules) {
  return new Promise((resolve) => {
    execFile(chrome, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", "--user-data-dir=" + join(dir, "profile-" + Math.random().toString(16).slice(2)), ...[].concat(rules), "--virtual-time-budget=4000", "--dump-dom", url], { encoding: "utf8", timeout: 60000 }, (_e, stdout) => resolve(stdout ?? ""));
  });
}
it("a real browser given the pinned rule cannot follow a redirect to loopback or the tailnet, and cannot reach another name", { skip: !chrome }, async () => {
  const secret = await listen((req, res) => { res.end("<html><body>SECRET-REACHED</body></html>"); });
  const secretPort = secret.address().port;
  const site = await listen((req, res) => {
    if (req.url === "/plain") return res.end("<html><body>PLAIN-OK</body></html>");
    if (req.url === "/to-loopback") { res.writeHead(302, { location: `http://127.0.0.1:${secretPort}/` }); return res.end(); }
    if (req.url === "/to-tailnet") { res.writeHead(302, { location: "http://100.78.237.15:" + secretPort + "/" }); return res.end(); }
    if (req.url === "/to-name") { res.writeHead(302, { location: `http://other.test:${secretPort}/` }); return res.end(); }
    res.writeHead(404); res.end();
  });
  const port = site.address().port;
  // The rule is built by the same function the runner uses; here the "public" address is the loopback stand-in, so the guard is bypassed on purpose for this probe only.
  const rules = `--host-resolver-rules=MAP allowed.test 127.0.0.1, MAP * ~NOTFOUND`;
  try {
    assert.match(await dom(`http://allowed.test:${port}/plain`, rules), /PLAIN-OK/, "the pinned name works");
    assert.doesNotMatch(await dom(`http://allowed.test:${port}/to-loopback`, rules), /SECRET-REACHED/, "redirect to 127.0.0.1 blocked");
    assert.doesNotMatch(await dom(`http://allowed.test:${port}/to-tailnet`, rules), /SECRET-REACHED/, "redirect to 100.x blocked");
    assert.doesNotMatch(await dom(`http://allowed.test:${port}/to-name`, rules), /SECRET-REACHED/, "redirect to another name blocked");
    assert.match(await dom(`http://127.0.0.1:${secretPort}/`, "--no-sandbox"), /SECRET-REACHED/, "control: the secret is reachable without the rule");
  } finally { site.close(); secret.close(); }
});

it("a hostile page cannot make Chrome request a local or metadata address as a subresource, a script fetch or a form", { skip: !chrome }, async () => {
  let hits = 0;
  const secret = await listen((req, res) => { hits++; res.end("x"); });
  const secretPort = secret.address().port;
  const page = (target) => `<html><body>HOSTILE-LOADED<img src="http://127.0.0.1:${secretPort}/img"><script src="http://127.0.0.1:${secretPort}/s.js"></script><iframe src="http://127.0.0.1:${secretPort}/f"></iframe><link rel="stylesheet" href="http://127.0.0.1:${secretPort}/c.css"><script>fetch("http://127.0.0.1:${secretPort}/fetch",{mode:"no-cors"});fetch("http://169.254.169.254/latest/meta-data/",{mode:"no-cors"});fetch("http://100.78.237.15:${secretPort}/",{mode:"no-cors"});navigator.sendBeacon("http://127.0.0.1:${secretPort}/beacon","x");</script><form id="f" action="http://127.0.0.1:${secretPort}/form" method="post"></form><script>document.getElementById("f").submit()</script></body></html>`;
  const site = await listen((req, res) => { res.setHeader("content-type", "text/html"); res.end(page()); });
  const port = site.address().port;
  const rules = ["--host-resolver-rules=MAP allowed.test 127.0.0.1, MAP * ~NOTFOUND", ...chromeNetworkFlags];
  try {
    await dom(`http://allowed.test:${port}/`, rules);
    assert.equal(hits, 0, "the local server saw no request from the hostile page");
    await dom(`http://127.0.0.1:${port}/`, "--no-sandbox");
    assert.ok(hits > 0, "control: without the rule the same page does reach the local server");
  } finally { site.close(); secret.close(); }
});

it("cleanup", () => rmSync(dir, { recursive: true, force: true }));
