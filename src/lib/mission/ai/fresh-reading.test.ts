import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { RuntimeError, runtimeSnapshot, type RuntimeSnapshot } from "./contracts.ts";
import { ingestFreshReading, ollamaSnapshot, unreachableRuntimeReading, type Transport } from "./ollama.ts";

const NOW = Date.UTC(2026, 5, 1, 12);
const tags = { models: [{ name: "llama3.1:8b", size: 1000, digest: "sha256:46e0c10c039e", details: { family: "llama", parameter_size: "8.0B", quantization_level: "Q4_K_M" } }] };
const show = { model_info: { "general.architecture": "llama", "llama.block_count": 32, "llama.context_length": 8192, "llama.attention.head_count": 32, "llama.attention.head_count_kv": 8, "llama.embedding_length": 4096 } };

function transport(routes: Record<string, unknown | Error>): Transport {
  return { request: async (method, path) => {
    const hit = routes[`${method} ${path}`];
    if (hit instanceof Error) throw hit;
    return hit;
  } };
}

const up = () => transport({ "GET /api/version": { version: "0.5.4" }, "GET /api/tags": tags, "GET /api/ps": { models: [] }, "POST /api/show": show });

it("a reading that saves is kept, including a normal unreachable probe", async () => {
  const good = await ollamaSnapshot("workstation", up(), NOW);
  const saved: RuntimeSnapshot[] = [];
  assert.equal(await ingestFreshReading((s) => saved.push(s), async () => good, "workstation", NOW), "stored");
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.status, "reachable");
  assert.ok(saved[0]!.models.length > 0);

  const down = await ollamaSnapshot("workstation", transport({ "GET /api/version": new RuntimeError("unreachable") }), NOW);
  saved.length = 0;
  assert.equal(await ingestFreshReading((s) => saved.push(s), async () => down, "workstation", NOW), "stored");
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.status, "unreachable");
  assert.deepEqual(saved[0]!.models, []);
});

it("a refused save replaces the previous model list with unreachable and no models", async () => {
  const good = await ollamaSnapshot("workstation", up(), NOW);
  let latest: RuntimeSnapshot = good;
  let calls = 0;
  const result = await ingestFreshReading((snapshot) => {
    calls += 1;
    if (snapshot.status === "reachable") throw new Error("snapshot_too_large");
    latest = snapshot;
  }, async () => good, "workstation", NOW + 1000);
  assert.equal(result, "unreachable");
  assert.equal(calls, 2);
  assert.equal(latest.status, "unreachable");
  assert.deepEqual(latest.models, []);
  assert.deepEqual(latest.loaded, []);
  assert.equal(latest.runtime, "workstation");
  assert.equal(latest.at, NOW + 1000);
  assert.equal(runtimeSnapshot.safeParse(latest).success, true);
  assert.notEqual(latest, good);
});

it("a probe that throws is stored as unreachable, and a store that refuses both leaves the previous reading", async () => {
  const saved: RuntimeSnapshot[] = [];
  const replaced = await ingestFreshReading((s) => saved.push(s), async () => { throw new Error("probe"); }, "workstation", NOW);
  assert.equal(replaced, "unreachable");
  assert.deepEqual(saved.map((s) => s.status), ["unreachable"]);
  assert.equal(await ingestFreshReading(() => { throw new Error("runtime_not_configured"); }, async () => { throw new Error("probe"); }, "not a runtime", NOW), "unchanged");
  assert.throws(() => unreachableRuntimeReading("Not A Runtime", NOW));
});

it("dispatch uses the replacement when a fresh reading cannot be saved", () => {
  const source = readFileSync(new URL("../host/agents-router.ts", import.meta.url), "utf8");
  assert.match(source, /ingestFreshReading\(/);
  assert.doesNotMatch(source, /leaves old evidence/);
});
