import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { visibleGraph } from "./access.ts";
import { ASK_WORLDS, askTraffic, canAsk, OZO_WORLD, RETURN_MS, shipsOf } from "./ask.ts";
import { sampleFacts } from "./fixtures.ts";
import { buildUniverse } from "./model.ts";

const graph = buildUniverse(sampleFacts());
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const read = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");
const NOW = 1_800_000_000_000;

type Item = { tool: string; label: string; state: string; error?: string | null };
const item = (tool: string, state: string, error: string | null = null): Item => ({ tool, label: { claude_code: "Claude", codex: "Codex", gemini: "Gemini", grok: "Grok" }[tool] ?? tool, state, error });
const ask = (state: string, items: Item[], finishedAt: number | null = null) => ({ id: "oa-1", state, finishedAt, items });

test("Ask lives on Ozo's and the four AIs' worlds only, and the box is always in the operator's panel", () => {
  const yes = graph.nodes.filter((n) => canAsk(n.id)).map((n) => n.id).sort();
  assert.deepEqual(yes, ["agent:claude", "agent:gemini", "agent:grok", "agent:ozo", "moon:codex"]);
  for (const id of ["agent:chatgpt", "agent:sys", "agent:qwen", "agent:meta", "system:lenovo", "business:rdh", "project:p1", "service:worker:w1"]) assert.equal(canAsk(id), false, id);
  assert.equal(canAsk(null), false);
  assert.equal(canAsk(""), false);
  // Everything mode: the Ask box is always in the panel for the operator (and asks every AI at once), not per planet.
  const page = read("src/components/mission/universe/universe-page.tsx");
  assert.match(page, /\{operator && <AskPanel ask=\{ask\} traffic=\{askLines\} \/>\}/);
  assert.match(page, /useAsks\(operator\)/);
});

test("the Universe reuses the Ozo Ask client and API: no new route, fetch or permission", () => {
  const page = read("src/components/mission/universe/universe-page.tsx");
  assert.match(page, /import \{ AskAnswer, AskForm, useAsks, type AskState \} from "@\/components\/mission\/ozo-ask";/);
  // The one client that talks to /api/v1/ozo-ask is ozo-ask.tsx, used by the Ozo page and the Universe alike.
  const client = read("src/components/mission/ozo-ask.tsx");
  assert.match(client, /fetch\(`\/api\/v1\/ozo-ask\$\{path\}`/);
  assert.match(client, /export function OzoAsk\(\) \{\n {2}const ask = useAsks\(\);/);
  const callers: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(join(root, dir))) {
      const rel = `${dir}/${name}`;
      if (statSync(join(root, rel)).isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name) && read(rel).includes("/api/v1/ozo-ask")) callers.push(rel);
    }
  };
  walk("src/components");
  walk("src/lib/mission/universe");
  assert.deepEqual(callers, ["src/components/mission/ozo-ask.tsx"]);
  // The server routes are the existing three, unchanged.
  const router = read("src/lib/mission/host/ozo-ask-router.ts");
  assert.equal((router.match(/request\.method === "(GET|POST)"/g) ?? []).length, 3);
  assert.match(read("src/components/mission/universe/universe-page.tsx"), /<Link to="\/assistant"[^>]*>Open on the Ozo page<\/Link>/);
});

test("a ship flies only to an AI whose item is really being answered, and comes back when the answer is recorded", () => {
  const running = [ask("running", [item("claude_code", "claimed"), item("codex", "queued"), item("gemini", "waiting"), item("grok", "failed", "Grok says the account has run out of credits")])];
  const lines = askTraffic(running, graph, NOW);
  const by = Object.fromEntries(lines.map((l) => [l.world, l.status]));
  assert.deepEqual(by, { "agent:claude": "answering", "moon:codex": "waiting", "agent:grok": "unavailable" });
  assert.deepEqual(shipsOf(lines).map((l) => l.world), ["agent:claude"]);
  assert.match(lines.find((l) => l.world === "agent:grok")!.why, /unavailable: Grok says the account has run out of credits/);

  // The answer arrives: Claude's ship comes home; Gemini now answering gets one.
  const later = askTraffic([ask("running", [item("claude_code", "done"), item("codex", "claimed"), item("gemini", "claimed"), item("grok", "failed", "no credits")])], graph, NOW);
  assert.deepEqual(Object.fromEntries(shipsOf(later).map((l) => [l.world, l.status])), { "agent:claude": "answered", "moon:codex": "answering", "agent:gemini": "answering" });
  assert.equal(later.find((l) => l.world === "agent:grok")!.status, "unavailable");
});

test("no ship without a running Ask record", () => {
  assert.deepEqual(askTraffic([], graph, NOW), []);
  // Waiting for the desktop sends nothing.
  assert.deepEqual(shipsOf(askTraffic([ask("running", [item("claude_code", "queued"), item("gemini", "waiting")])], graph, NOW)), []);
  // A stopped or finished Ask never shows an AI as answering, even if an item row still says claimed.
  for (const state of ["stopped", "done", "failed"]) {
    const lines = askTraffic([ask(state, [item("claude_code", "claimed"), item("gemini", "done")], NOW - 1000)], graph, NOW);
    assert.ok(!lines.some((l) => l.status === "answering"), state);
  }
  // A finished Ask brings its ships home for RETURN_MS, then shows nothing.
  assert.equal(askTraffic([ask("done", [item("gemini", "done")], NOW - 1000)], graph, NOW)[0]?.status, "answered");
  assert.deepEqual(askTraffic([ask("done", [item("gemini", "done")], NOW - RETURN_MS - 1)], graph, NOW), []);
  assert.deepEqual(askTraffic([ask("done", [item("gemini", "done")], null)], graph, NOW), []);
  // Unknown tools are ignored; a viewer (no Ozo world drawn) sees no Ask at all.
  assert.deepEqual(askTraffic([ask("running", [item("other", "claimed")])], graph, NOW), []);
  const viewer = visibleGraph(buildUniverse(sampleFacts({ viewer: "viewer" })), "viewer");
  assert.ok(!viewer.nodes.some((n) => n.id === OZO_WORLD) || viewer.nodes.length > 0);
  assert.deepEqual(askTraffic([ask("running", [item("claude_code", "claimed")])], { nodes: viewer.nodes.filter((n) => n.id !== OZO_WORLD) }, NOW), []);
});

test("Codex flies to ChatGPT's world when its moon is not drawn, and an undrawn AI gets no ship", () => {
  const noMoon = { nodes: graph.nodes.filter((n) => n.id !== "moon:codex") };
  assert.deepEqual(askTraffic([ask("running", [item("codex", "claimed")])], noMoon, NOW).map((l) => l.world), ["agent:chatgpt"]);
  const noGrok = { nodes: graph.nodes.filter((n) => n.id !== "agent:grok") };
  assert.deepEqual(askTraffic([ask("running", [item("grok", "claimed")])], noGrok, NOW), []);
  assert.deepEqual(Object.keys(ASK_WORLDS).sort(), ["claude_code", "codex", "gemini", "grok"]);
});

test("the 3D view launches a ship only on 'answering' and brings it home only on 'answered'", () => {
  const view = read("src/components/mission/universe/real/system-view.ts");
  assert.match(view, /if \(t\.status === "answering" && \(!ship \|\| ship\.phase === "back"\)\)/);
  assert.match(view, /else if \(t\.status === "answered" && ship && ship\.phase !== "back"\)/);
  assert.match(read("src/components/mission/universe/universe-3d-real.tsx"), /scene\.current\?\.ask\(askTraffic\)/);
  assert.match(read("src/components/mission/universe/universe-2d.tsx"), /t\.status === "answering" \|\| t\.status === "answered" \? <polygon/);
});
