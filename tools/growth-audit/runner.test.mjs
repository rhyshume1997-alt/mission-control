// Tests the runner's own safeguards with STAND-IN child scripts (labelled): no browser, no Lighthouse, no network.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { checkTarget, runChild } from "./runner-lib.mjs";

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
  assert.deepEqual(await checkTarget("https://site.example.com/a?x=1", async () => [{ address: "93.184.216.34" }]), { ok: true, url: "https://site.example.com/a" });
});
it("cleanup", () => rmSync(dir, { recursive: true, force: true }));
