import assert from "node:assert/strict";
import { it } from "node:test";
import { hardwareDemo } from "../hardware-demo.ts";
import type { HardwareDevice } from "../hardware.ts";
import { catalogue, matchCatalogue, searchCatalogue } from "./catalogue.ts";
import { RuntimeError, runtimeSnapshot, tokensPerSecond, type ModelInfo } from "./contracts.ts";
import { estimate } from "./estimator.ts";
import { explainLocalAi, memoryEvidence, runtimeFreshMs, type AiContext } from "./explain.ts";
import { aiFixture } from "./fixture.ts";
import { ollamaSnapshot, parsePerf, parsePs, parseShow, parseTags, parseParameterSize, parseVersion, type Transport } from "./ollama.ts";
import { recommend, type RouteContext, type Task } from "./routing.ts";

const NOW = Date.UTC(2026, 5, 1, 12);
const gib = 1024 ** 3;
const desktop = (): HardwareDevice => hardwareDemo(NOW)[0]!; // 16 GiB VRAM, 9 GiB used, 18 GiB RAM available
const memory = () => memoryEvidence(desktop(), NOW)!;

// --- Ollama parsing: documented shapes and hostile input -----------------------------------------
it("parses the documented /api/tags, /api/ps and /api/show shapes", () => {
  const tags = parseTags({ models: [{ name: "llama3.1:8b", model: "llama3.1:8b", modified_at: "2026-01-15T10:00:00Z", size: 4920753328, digest: "sha256:46e0c10c039e019119339687c3c1757cc81b9da49709a3b3924863ba87ca666e", details: { format: "gguf", family: "llama", parameter_size: "8.0B", quantization_level: "Q4_K_M" } }] });
  assert.deepEqual({ ...tags[0] }, { name: "llama3.1:8b", digest: "46e0c10c039e", sizeBytes: 4920753328, family: "llama", paramsB: 8, quantization: "Q4_K_M", format: "gguf", contextLength: null, layers: null, kvHeads: null, headDim: null, modifiedAt: Date.UTC(2026, 0, 15, 10) });
  const ps = parsePs({ models: [{ name: "llama3.1:8b", size: 6100000000, size_vram: 6100000000, expires_at: "2026-06-01T12:05:00Z", context_length: 8192 }] });
  assert.equal(ps[0]!.vramBytes, 6100000000);
  assert.equal(ps[0]!.contextConfigured, 8192);
  const show = parseShow({ model_info: { "general.architecture": "llama", "llama.block_count": 32, "llama.context_length": 131072, "llama.attention.head_count": 32, "llama.attention.head_count_kv": 8, "llama.embedding_length": 4096 } });
  assert.deepEqual(show, { contextLength: 131072, layers: 32, kvHeads: 8, headDim: 128 });
  assert.equal(parseVersion({ version: "0.5.4" }), "0.5.4");
  assert.deepEqual(["8.0B", "70B", "137M", "1.5T", "bad", 8, "8 B x"].map(parseParameterSize), [8, 70, 0.137, 1500, null, null, null]);
});

it("treats runtime output as untrusted: bad names, impossible sizes and malformed bodies are dropped, not trusted", () => {
  const tags = parseTags({ models: [
    { name: "ok:1b", size: 10 },
    { name: "rm -rf /; echo", size: 10 },
    { name: "../../etc/passwd", size: 1 },
    { name: "<script>alert(1)</script>", size: 1 },
    { name: "ok:1b", size: 99 }, // duplicate
    { name: "neg:1b", size: -5, details: { parameter_size: "9999999B", quantization_level: "Q4; DROP TABLE", family: "x".repeat(200) } },
    null, 7, "text",
  ] });
  assert.deepEqual(tags.map((m) => m.name), ["ok:1b", "neg:1b"]);
  assert.equal(tags[1]!.sizeBytes, 0);
  assert.equal(tags[1]!.paramsB, null);
  assert.equal(tags[1]!.quantization, null);
  assert.equal(tags[1]!.family, null);
  // A runtime cannot claim more GPU memory than the model occupies.
  assert.equal(parsePs({ models: [{ name: "m:1", size: 100, size_vram: 5000 }] })[0]!.vramBytes, 100);
  for (const body of [null, 5, "x", [], { models: "no" }, { models: { a: 1 } }]) {
    assert.throws(() => parseTags(body), (e) => e instanceof RuntimeError && e.code === "bad_response");
    assert.throws(() => parsePs(body), (e) => e instanceof RuntimeError);
  }
  assert.equal(parseVersion({ version: "1.0; rm" }), null);
  assert.deepEqual(parseShow({ model_info: { "general.architecture": "../x" } }), { contextLength: null, layers: null, kvHeads: null, headDim: null });
  assert.equal(parseTags({ models: Array.from({ length: 5000 }, (_, i) => ({ name: "m" + i + ":1b" })) }).length, 500);
});

function transport(routes: Record<string, unknown | (() => unknown)>): Transport & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async request(method, path, body) {
      calls.push(`${method} ${path}${body ? " " + JSON.stringify(body) : ""}`);
      const key = `${method} ${path}`;
      if (!(key in routes)) throw new RuntimeError("path_not_allowed");
      const value = routes[key];
      const out = typeof value === "function" ? (value as () => unknown)() : value;
      if (out instanceof RuntimeError) throw out;
      return out;
    },
  };
}
const tagsBody = { models: [{ name: "llama3.1:8b", size: 4920753328, digest: "sha256:46e0c10c039e", details: { family: "llama", parameter_size: "8.0B", quantization_level: "Q4_K_M" } }, { name: "mistral:7b", size: 4113301824, details: {} }] };
const showBody = { model_info: { "general.architecture": "llama", "llama.block_count": 32, "llama.context_length": 131072, "llama.attention.head_count": 32, "llama.attention.head_count_kv": 8, "llama.embedding_length": 4096 } };

it("builds a contract-valid snapshot, and degrades honestly on partial failure", async () => {
  const t = transport({ "GET /api/version": { version: "0.5.4" }, "GET /api/tags": tagsBody, "GET /api/ps": { models: [] }, "POST /api/show": showBody });
  const ok = await ollamaSnapshot("workstation", t, NOW);
  assert.equal(ok.status, "reachable");
  assert.equal(ok.models[0]!.layers, 32);
  assert.equal(runtimeSnapshot.safeParse(ok).success, true);
  assert.ok(t.calls.every((c) => /^(GET \/api\/(version|tags|ps)|POST \/api\/show \{"model":"[\w.:-]+"\})$/.test(c)), "only the documented read paths are used");
  // /api/show failing keeps the inventory and says the snapshot is partial.
  const partial = await ollamaSnapshot("workstation", transport({ "GET /api/version": { version: "0.5.4" }, "GET /api/tags": tagsBody, "GET /api/ps": { models: [] }, "POST /api/show": new RuntimeError("timeout") }), NOW);
  assert.equal(partial.status, "reachable");
  assert.deepEqual(partial.errors, ["partial"]);
  assert.equal(partial.models[0]!.layers, null);
  // An unreachable runtime reports no models at all, never stale ones.
  const down = await ollamaSnapshot("workstation", transport({ "GET /api/version": new RuntimeError("unreachable") }), NOW);
  assert.deepEqual({ status: down.status, models: down.models.length, errors: down.errors }, { status: "unreachable", models: 0, errors: ["unreachable"] });
  const redirected = await ollamaSnapshot("workstation", transport({ "GET /api/version": new RuntimeError("refused_redirect") }), NOW);
  assert.equal(redirected.status, "error");
  const broken = await ollamaSnapshot("workstation", transport({ "GET /api/version": { version: "0.5.4" }, "GET /api/tags": { models: 5 }, "GET /api/ps": { models: [] } }), NOW);
  assert.deepEqual(broken.errors.slice(0, 1), ["bad_response"]);
});

it("measured throughput comes only from runtime-reported timings of a real generation", () => {
  const perf = parsePerf("workstation", "llama3.1:8b", NOW, { eval_count: 512, eval_duration: 8e9, prompt_eval_count: 100, prompt_eval_duration: 2e8, load_duration: 1e9 });
  assert.equal(tokensPerSecond(perf!), 64);
  assert.equal(parsePerf("workstation", "m:1", NOW, { eval_count: 10 }), null, "no duration, no measurement");
  assert.equal(parsePerf("workstation", "m:1", NOW, { eval_count: 10, eval_duration: 0 }), null);
  assert.equal(parsePerf("workstation", "m bad", NOW, { eval_count: 10, eval_duration: 5 }), null);
});

// --- Estimator: hand-calculated anchors -----------------------------------------------------------
const info = (name: string, sizeBytes: number, paramsB: number, q: string, layers: number, kvHeads: number, headDim: number): ModelInfo =>
  ({ name, digest: null, sizeBytes, family: null, paramsB, quantization: q, format: "gguf", contextLength: 131072, layers, kvHeads, headDim, modifiedAt: null });
const free = (totalGiB: number, usedGiB: number, ram: number | null = 18) => ({ vramTotal: totalGiB * gib, vramUsed: usedGiB * gib, ramAvailable: ram === null ? null : ram * gib, at: NOW, source: "gpu-1 · fixture" });

it("KV cache matches hand calculation for three catalogue architectures", () => {
  // 2 x layers x kv heads x head size x context x 2 bytes (f16)
  const kv = (model: ModelInfo, ctx: number) => estimate({ model, contextTokens: ctx, memory: free(16, 0) }).kvCache!;
  const llama = info("llama3.1:8b", 4.9e9, 8, "Q4_K_M", 32, 8, 128);
  assert.equal(kv(llama, 8192).low, 1 * gib); // 2*32*8*128*8192*2 = 1 GiB
  assert.equal(kv(llama, 8192).high, 1.1 * gib);
  assert.equal(kv(info("qwen2.5:14b", 9e9, 14.7, "Q4_K_M", 48, 8, 128), 8192).low, 1.5 * gib);
  assert.equal(kv(info("gemma2:9b", 5.4e9, 9.2, "Q4_K_M", 42, 8, 256), 8192).low, 2.625 * gib);
  // Linear in context.
  assert.equal(kv(llama, 16384).low, 2 * kv(llama, 8192).low);
  // q8_0 cache is smaller than f16.
  assert.ok(estimate({ model: llama, contextTokens: 8192, kvCache: "q8_0", memory: free(16, 0) }).kvCache!.low < 1 * gib);
});

it("weights come from the recorded size, or from parameters and quantisation with a stated range", () => {
  const recorded = estimate({ model: info("a:1", 5e9, 8, "Q4_K_M", 32, 8, 128), contextTokens: 4096, memory: free(16, 0) });
  assert.equal(recorded.weights!.basis, "recorded_size");
  assert.equal(recorded.weights!.low, 5e9 * 0.98);
  const nominal = (8e9 * 4.85) / 8;
  const derived = estimate({ model: info("a:1", 0, 8, "Q4_K_M", 32, 8, 128), contextTokens: 4096, memory: free(16, 0) });
  assert.equal(derived.weights!.basis, "parameters_x_quantisation");
  assert.ok(Math.abs(derived.weights!.low - nominal * 0.95) < 1 && Math.abs(derived.weights!.high - nominal * 1.08) < 1);
  assert.equal(derived.confidence, "low", "derived weights lower confidence");
  const unknown = estimate({ model: info("a:1", 0, 8, "MYSTERY", 32, 8, 128), contextTokens: 4096, memory: free(16, 0) });
  assert.equal(unknown.weights, null);
  assert.equal(unknown.verdict, "unknown");
  assert.match(unknown.missing.join(" "), /Weight size/);
});

it("verdicts follow the free dedicated VRAM and never claim certainty", () => {
  const llama = info("llama3.1:8b", 4_920_753_328, 8, "Q4_K_M", 32, 8, 128);
  const at = (used: number, ram: number | null = 18, loaded = 0) => estimate({ model: llama, contextTokens: 8192, memory: free(16, used, ram), loaded: loaded ? [{ name: "x:1", sizeBytes: loaded * gib, vramBytes: loaded * gib, contextConfigured: null, expiresAt: null }] : [] });
  assert.equal(at(0).verdict, "fits_gpu");
  assert.equal(at(9).verdict, "tight"); // 7 GiB free, need about 6.0 to 7.0 GiB
  assert.equal(at(14, 18).verdict, "partial_offload"); // 2 GiB free, spill fits in RAM
  assert.equal(at(14, 2).verdict, "does_not_fit");
  assert.equal(at(14, null).verdict, "does_not_fit");
  assert.match(at(14, null).missing.join(" "), /System RAM/);
  // Unloading the runtime's own 6 GiB model would make room.
  assert.equal(at(12, 18, 6).verdict, "fits_after_unload");
  for (const e of [at(0), at(9), at(14, 18)]) {
    assert.ok(["low", "moderate"].includes(e.confidence));
    assert.equal(e.kind, "estimate");
    assert.ok(e.assumptions.length >= 3);
  }
  // Need never falls as context grows.
  const needs = [2048, 8192, 32768, 131072].map((c) => estimate({ model: llama, contextTokens: c, memory: free(16, 0) }).total!.high);
  assert.deepEqual([...needs].sort((a, b) => a - b), needs);
  // No evidence, no verdict.
  assert.equal(estimate({ model: llama, contextTokens: 8192, memory: null }).verdict, "unknown");
  assert.match(estimate({ model: llama, contextTokens: 8192, memory: null }).missing.join(" "), /hardware observation/);
  // Missing architecture limits the answer.
  const blind = estimate({ model: { ...llama, layers: null }, contextTokens: 8192, memory: free(16, 0) });
  assert.equal(blind.verdict, "unknown");
  assert.equal(blind.confidence, "low");
  assert.match(blind.warnings.concat(estimate({ model: { ...llama, contextLength: 4096 }, contextTokens: 8192, memory: free(16, 0) }).warnings).join(" "), /exceeds/);
});

// --- Catalogue and routing -----------------------------------------------------------------------
it("the catalogue matches runtime names, searches by capability and documents limitations", () => {
  assert.equal(matchCatalogue("llama3.1:8b")!.id, "llama3.1-8b");
  assert.equal(matchCatalogue("nomic-embed-text:latest")!.kind, "embedding");
  assert.equal(matchCatalogue("totally-unknown:7b"), null);
  assert.equal(matchCatalogue("QWEN2.5-CODER:7B")!.id, "qwen2.5-coder-7b");
  assert.equal(searchCatalogue({ capability: "coding", minLevel: 3 })[0]!.id, "qwen2.5-coder-7b");
  assert.ok(searchCatalogue({ text: "embedding" }).every((e) => e.kind === "embedding"));
  assert.ok(searchCatalogue({ maxParamsB: 4 }).every((e) => e.paramsB <= 4));
  assert.equal(searchCatalogue({ text: "x".repeat(500) }).length, 0);
  for (const e of catalogue) {
    assert.ok(e.limitations.length > 0, e.id + " documents limitations");
    assert.ok(e.layers > 0 && e.kvHeads > 0 && e.headDim > 0 && e.contextMax >= 2048);
  }
  assert.equal(new Set(catalogue.map((e) => e.id)).size, catalogue.length);
});

const task = (over: Partial<Task> = {}): Task => ({ kind: "coding", contextTokens: 8192, latency: "interactive", needsTools: false, localOnly: true, maxCostUsd: null, ...over });
const fixtureModels = () => aiFixture(NOW).snapshot.models;
const route = (t: Task, over: Partial<RouteContext> = {}) =>
  recommend(t, { installed: fixtureModels(), loaded: aiFixture(NOW).snapshot.loaded, memory: memory(), measured: [], includeCatalogue: false, ...over });

it("routing is deterministic, explains itself, and prefers the right installed model for the task", () => {
  const a = route(task());
  assert.deepEqual(a, route(task()));
  assert.equal(a.ranked[0]!.name, "qwen2.5-coder:7b");
  assert.ok(a.ranked[0]!.reasons.some((r) => /Catalogue capability for coding: level 3/.test(r)));
  assert.ok(a.rejected.some((r) => r.name === "nomic-embed-text:latest" && /Embedding/.test(r.reason)));
  assert.equal(route(task({ kind: "reasoning" })).ranked[0]!.name, "qwen2.5:14b");
  assert.ok(a.ranked.every((r) => r.cost.moneyUsd === 0 && r.requiresDownload === false));
  // Interactive work values the model that is already loaded and measured speed.
  const loadedFirst = route(task({ kind: "summarisation" }), { measured: [{ model: "llama3.1:8b", tokensPerSecond: 64, at: NOW - 1000 }] });
  assert.equal(loadedFirst.ranked.find((r) => r.name === "llama3.1:8b")!.measuredTokensPerSecond, 64);
});

it("routing excludes by hard requirements and never recommends what the evidence cannot support", () => {
  const catalogueAll = route(task({ needsTools: true, contextTokens: 8192 }), { includeCatalogue: true });
  for (const name of ["gemma2:9b", "phi3:mini", "deepseek-r1:14b"]) assert.ok(catalogueAll.rejected.some((r) => r.name === name && /tool/i.test(r.reason)), name);
  const longContext = route(task({ contextTokens: 16000 }), { includeCatalogue: true });
  assert.ok(longContext.rejected.some((r) => r.name === "phi3:mini" && /context/i.test(r.reason)));
  const withCatalogue = route(task(), { includeCatalogue: true });
  const notInstalled = withCatalogue.ranked.filter((r) => r.source === "catalogue");
  assert.ok(notInstalled.length > 0 && notInstalled.every((r) => r.requiresDownload && r.reasons.some((x) => /download, which Mission Control does not authorise/.test(x))));
  assert.ok(withCatalogue.ranked.findIndex((r) => r.source === "installed") < withCatalogue.ranked.findIndex((r) => r.source === "catalogue"), "installed ranks above equal catalogue entries");
  // Without hardware evidence fit is unknown and the answer says what is missing.
  const blind = route(task(), { memory: null });
  assert.ok(blind.missing.some((m) => /VRAM/.test(m)));
  assert.ok(blind.ranked.every((r) => r.estimate.verdict === "unknown"));
  // Not enough memory: excluded, with the reason.
  const tiny = route(task({ kind: "reasoning" }), { memory: { vramTotal: 4 * gib, vramUsed: 3.5 * gib, ramAvailable: 1 * gib, at: NOW, source: "x" }, loaded: [] });
  assert.ok(tiny.rejected.some((r) => r.name === "qwen2.5:14b" && /not to fit/.test(r.reason)));
  // External providers are never an option.
  assert.ok(route(task({ localOnly: false })).rejected.some((r) => r.name === "External providers" && /Disabled/.test(r.reason)));
  // A model absent from the catalogue is flagged as unverified.
  const odd = route(task(), { installed: [info("mystery:7b", 4e9, 7, "Q4_K_M", 28, 4, 128)], loaded: [] });
  assert.ok(odd.missing.some((m) => /mystery:7b.*not in the catalogue/.test(m)));
  assert.equal(odd.ranked[0]!.level, null);
});

// --- Ozo answers -----------------------------------------------------------------------------------
const context = (over: Partial<AiContext> = {}): AiContext => {
  const f = aiFixture(NOW);
  return { runtimes: [{ snapshot: f.snapshot, enabled: true }], hardware: desktop(), perf: f.perf, now: NOW, ...over };
};
const all = (a: ReturnType<typeof explainLocalAi>) => [...a.facts, ...a.derived, ...a.estimates, ...a.hypotheses, ...a.recommendations].map((l) => l.text).join("\n");

it("Ozo separates facts, derived values, estimates and missing evidence, with timestamps", () => {
  const a = explainLocalAi({ kind: "status" }, context());
  assert.match(a.facts.map((f) => f.text).join(" "), /Loaded: llama3\.1:8b/);
  assert.match(a.derived.map((f) => f.text).join(" "), /100% on the GPU and 0% on the CPU/);
  assert.ok(a.facts.every((f) => f.at === undefined || f.at <= NOW));
  assert.ok(a.citations.length && a.citations.every((c) => c.at > 0 && c.label));
  const fit = explainLocalAi({ kind: "fit", model: "qwen2.5:14b", contextTokens: 8192 }, context());
  assert.match(fit.estimates[0]!.text, /estimate with stated assumptions, not a guarantee/);
  assert.ok(fit.estimates.some((e) => /^Assumption:/.test(e.text)));
  assert.match(fit.missing.join(" "), /no measured throughput/);
  assert.ok(fit.confidence === "low" || fit.confidence === "moderate");
  assert.doesNotMatch(all(fit), /\bguarantee(s|d)?\b(?! *\.| *\n)(?!.*not a guarantee)/i);
  // Measured and estimated are different statements.
  const measured = explainLocalAi({ kind: "fit", model: "llama3.1:8b", contextTokens: 8192 }, context());
  assert.match(measured.facts.map((f) => f.text).join(" "), /Measured 64\.0 tokens per second.*runtime-reported/);
  assert.ok(!measured.estimates.some((e) => /tokens per second/.test(e.text)));
});

it("Ozo never treats stale, disabled, unreachable or unauthorised evidence as current", () => {
  const stale = explainLocalAi({ kind: "status" }, context({ now: NOW + runtimeFreshMs + 60_000 }));
  assert.match(stale.facts[0]!.text, /is stale/);
  assert.ok(!stale.facts.some((f) => /^Loaded:/.test(f.text)));
  assert.match(stale.missing.join(" "), /no current read/);
  const f = aiFixture(NOW);
  const off = explainLocalAi({ kind: "status" }, context({ runtimes: [{ snapshot: f.snapshot, enabled: false }] }));
  assert.match(off.facts[0]!.text, /is disabled/);
  assert.ok(!off.facts.some((x) => /^Loaded:/.test(x.text)));
  const down = explainLocalAi({ kind: "status" }, context({ runtimes: [{ snapshot: { ...f.snapshot, status: "unreachable", models: [], loaded: [], errors: ["unreachable"] }, enabled: true }] }));
  assert.match(down.facts[0]!.text, /is unreachable/);
  // Hardware that is revoked or stale gives no memory evidence, so fit stays unknown and says why.
  for (const hardware of [{ ...desktop(), state: "disabled" as const }, { ...desktop(), state: "stale" as const }, null]) {
    const a = explainLocalAi({ kind: "fit", model: "llama3.1:8b", contextTokens: 8192 }, context({ hardware }));
    assert.match(a.estimates[0]!.text, /cannot be assessed/);
    assert.match(a.missing.join(" "), /hardware observation/);
  }
  const old = explainLocalAi({ kind: "fit", model: "llama3.1:8b", contextTokens: 8192 }, context({ now: NOW + 15 * 60_000 }));
  assert.match(old.estimates[0]!.text, /cannot be assessed/, "an aged hardware sample is not current");
  const none = explainLocalAi({ kind: "status" }, context({ runtimes: [] }));
  assert.match(none.headline, /No runtime is configured/);
  const unknownModel = explainLocalAi({ kind: "fit", model: "ghost:1b", contextTokens: 8192 }, context());
  assert.match(unknownModel.missing.join(" "), /nothing is known/);
});

it("Ozo routes, compares and explains contention without executing anything", () => {
  const routed = explainLocalAi({ kind: "route", task: task({ kind: "coding" }) }, context());
  assert.match(routed.headline, /qwen2\.5-coder:7b ranks first/);
  assert.match(routed.recommendations.at(-1)!.text, /recommendation only.*not loaded, downloaded or run/);
  const uninstalled = explainLocalAi({ kind: "route", task: task({ kind: "coding" }) }, context({ runtimes: [] }));
  assert.match(uninstalled.missing.join(" "), /installed-model inventory/);
  assert.match(uninstalled.headline, /not installed/);
  const compare = explainLocalAi({ kind: "compare", a: "qwen2.5-coder:7b", b: "qwen2.5:14b", contextTokens: 8192 }, context());
  assert.match(compare.derived.map((d) => d.text).join(" "), /catalogue guidance.*qualitative, not a benchmark/);
  assert.ok(compare.hypotheses.some((h) => /limitation/.test(h.text)));
  const contention = explainLocalAi({ kind: "contention" }, context());
  assert.match(contention.derived.map((d) => d.text).join(" "), /runtimes account for 5\.68 GiB, leaving 3\.32 GiB unattributed/);
  assert.ok(contention.hypotheses.some((h) => /Another GPU workload may be competing/.test(h.text)));
  // Samples too far apart are not compared.
  const apart = explainLocalAi({ kind: "contention" }, context({ now: NOW, runtimes: [{ snapshot: { ...aiFixture(NOW).snapshot, at: NOW - 250_000 }, enabled: true }] }));
  assert.match(apart.missing.join(" "), /too far to compare/);
});

it("fixtures satisfy the contract and the on-disk sizes are consistent with the catalogue", () => {
  assert.equal(runtimeSnapshot.safeParse(aiFixture(NOW).snapshot).success, true);
  for (const m of aiFixture(NOW).snapshot.models) assert.ok(matchCatalogue(m.name), m.name);
  assert.equal(memory().vramTotal, 16 * gib);
});
