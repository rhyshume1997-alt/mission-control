// Browser acceptance for Ozo Ask in the Universe. Not part of `npm test` (it needs a GPU browser).
// Usage: start the dev server with MC_PREVIEW_SESSION=1, then
//   node scripts/orbit/ask.mjs http://127.0.0.1:5631 <screenshot dir>
// The Ask API is answered here with scripted Ask records, shaped exactly like GET /api/v1/ozo-ask, so the run is the same
// every time and no real AI is asked. Checks, at 1440x900 and 1280x800, in the Realistic view and the 2D map:
//   1. the Ask button shows on Ozo's and the AIs' worlds only,
//   2. it opens the same Ask box, which posts { text } to /api/v1/ozo-ask and nothing else,
//   3. ships go out only to AIs whose item is claimed, come home when it is done, and an unavailable AI gets none,
//   4. the combined answer, each AI's reply and the link to the Ozo page appear in the panel.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:5631";
const dir = process.argv[3] ?? "universe-ask";
fs.mkdirSync(dir, { recursive: true });
const b = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM_EXE,
  channel: process.env.PW_CHANNEL,
  args: process.platform === "win32" ? ["--enable-gpu", "--use-angle=d3d11"] : ["--enable-gpu"],
});

const QUESTION = "What's the evidence on creatine for women over 40?";
const items = (states) => [
  ["claude_code", "Claude"], ["codex", "Codex"], ["gemini", "Gemini"], ["grok", "Grok"],
].map(([tool, label], i) => {
  const state = states[i];
  return { id: `oi-${i}`, stage: 0, tool, label, role: "answer", state, sent: "THE OWNER'S QUESTION: …",
    answer: state === "done" ? `${label}'s answer: creatine is well studied and helps strength.` : null,
    error: state === "failed" ? "Grok says the account has run out of credits. Add credits on grok.com." : null };
});
const phases = [
  null,
  { state: "running", summary: null, items: items(["claimed", "claimed", "queued", "failed"]) },
  { state: "running", summary: null, items: items(["done", "claimed", "claimed", "failed"]) },
  { state: "done", summary: "Combined: creatine is safe and useful for women over 40, 3–5 g a day.", items: [...items(["done", "done", "done", "failed"]), { id: "oi-s", stage: 1, tool: "claude_code", label: "Claude", role: "summary", state: "done", answer: "Combined…", error: null, sent: null }] },
];

const report = [];
try {
  for (const [width, height] of [[1440, 900], [1280, 800]]) {
    const tag = `${width}x${height}`;
    const p = await b.newPage({ viewport: { width, height } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    let phase = 0;
    const calls = [];
    await p.route(/\/api\/v1\/ozo-ask/, async (route) => {
      const r = route.request();
      calls.push({ method: r.method(), path: new URL(r.url()).pathname, body: r.postData(), csrf: r.headers()["x-mc-request"] ?? null });
      const ph = phases[phase];
      const ask = ph && { id: "oa-0123456789abcdef0123", question: QUESTION, kind: "research", url: null, pageNote: null, note: ph.state === "done" ? "Grok didn't answer (Grok says the account has run out of credits)." : null, createdAt: Date.now() - 5000, finishedAt: ph.state === "done" ? Date.now() : null, ...ph };
      if (r.method() === "POST") { phase = 1; return route.fulfill({ status: 201, json: { ask: { ...ask, ...phases[1] } } }); }
      return route.fulfill({ json: { asks: ask ? [ask] : [] } });
    });
    await p.goto(base + "/universe?renderer=real&fixture=1");
    const stage = p.locator(".mc-orbit");
    await stage.locator("canvas[data-ready]").waitFor({ timeout: 30000 });
    await p.waitForTimeout(1500);
    const world = stage.getByRole("combobox", { name: "World" });
    const button = p.getByTestId("universe-ask-button");

    // 1. The button: on Ozo and the AIs, not on ChatGPT, Sys or a system.
    for (const [id, want] of [["agent:chatgpt", false], ["system:energy", false], ["agent:sys", false], ["agent:grok", true], ["agent:claude", true], ["agent:gemini", true], ["moon:codex", true], ["agent:ozo", true]]) {
      await world.selectOption(id);
      await p.waitForTimeout(400);
      assert.equal(await button.count(), want ? 1 : 0, `Ask button on ${id}`);
    }
    // Ozo is selected now; wait for the fly-in to settle.
    await p.waitForTimeout(2600);

    // 2. The same Ask box, posting to the existing API.
    await button.click();
    const panel = p.getByTestId("universe-ask");
    await panel.waitFor();
    await panel.getByRole("textbox").fill(QUESTION);
    await panel.getByRole("button", { name: "Ask", exact: true }).click();
    await p.waitForTimeout(500);
    const posts = calls.filter((c) => c.method === "POST");
    assert.equal(posts.length, 1);
    assert.deepEqual({ path: posts[0].path, body: JSON.parse(posts[0].body), csrf: posts[0].csrf }, { path: "/api/v1/ozo-ask", body: { text: QUESTION }, csrf: "1" });
    assert.ok(calls.every((c) => c.path === "/api/v1/ozo-ask"), JSON.stringify(calls));

    // 3a. Claude and Codex answering: two ships out; Gemini waiting gets none; Grok unavailable, never working.
    await world.selectOption("");
    await p.waitForTimeout(3200);
    const real = p.getByTestId("universe-3d-real");
    const labels = stage.locator(".orbit-labels");
    const shipsNow = async () => Object.fromEntries(((await labels.getAttribute("data-ships")) ?? "").split(" ").filter(Boolean).map((x) => x.split("=")));
    assert.equal(await real.getAttribute("data-ask"), "agent:claude=answering moon:codex=answering agent:gemini=waiting agent:grok=unavailable");
    assert.deepEqual(Object.keys(await shipsNow()).sort(), ["agent:claude", "moon:codex"]);
    assert.match(await labels.locator('[data-world="agent:grok"]').innerText(), /Grok · unavailable/);
    assert.match(await labels.locator('[data-world="agent:claude"]').innerText(), /Claude · answering/);
    await p.screenshot({ path: path.join(dir, `${tag}-ships-out.png`) });
    report.push({ tag, step: "out", ships: await shipsNow() });

    // 3b. Claude's answer is recorded: its ship turns home; Gemini now answering gets one.
    phase = 2;
    await p.waitForTimeout(3600);
    assert.equal(await real.getAttribute("data-ask"), "agent:claude=answered moon:codex=answering agent:gemini=answering agent:grok=unavailable");
    const mid = await shipsNow();
    assert.ok(!mid["agent:grok"], "no ship to an unavailable AI");
    assert.ok(mid["agent:gemini"] && mid["moon:codex"]);
    assert.ok(!mid["agent:claude"] || mid["agent:claude"] === "back", JSON.stringify(mid));
    await p.screenshot({ path: path.join(dir, `${tag}-ships-return.png`) });
    report.push({ tag, step: "return", ships: mid });

    // 4. Finished: the combined answer, each reply underneath, and the link to the Ozo page.
    phase = 3;
    await p.waitForTimeout(3600);
    await world.selectOption("agent:ozo");
    await p.waitForTimeout(2800);
    if (!(await panel.count())) await button.click();
    await panel.getByText("Ozo's result").waitFor();
    assert.match(await panel.innerText(), /Combined: creatine is safe/);
    await panel.getByText("Each AI's reply").click();
    for (const name of ["Claude", "Codex", "Gemini"]) assert.match(await panel.innerText(), new RegExp(`${name}'s answer`));
    assert.match(await panel.innerText(), /Grok, answer didn't answer: Grok says the account has run out of credits/);
    assert.equal(await panel.getByRole("link", { name: "Open on the Ozo page" }).getAttribute("href"), "/assistant");
    await p.screenshot({ path: path.join(dir, `${tag}-answer.png`) });

    // The 2D map shows the same honest picture.
    phase = 1;
    await p.goto(base + "/universe?renderer=2d&fixture=1");
    const map = p.getByTestId("universe-2d");
    await map.waitFor();
    await p.waitForTimeout(1200);
    const marks = await map.locator("[data-ask-world]").evaluateAll((els) => Object.fromEntries(els.map((e) => [e.dataset.askWorld, e.dataset.askStatus])));
    assert.deepEqual(marks, { "agent:claude": "answering", "moon:codex": "answering", "agent:gemini": "waiting", "agent:grok": "unavailable" });
    assert.equal(await map.locator("[data-ask-world] polygon").count(), 2);
    await p.getByRole("button", { name: /^Ozo/ }).first().click().catch(() => undefined);
    await p.screenshot({ path: path.join(dir, `${tag}-2d.png`) });

    assert.deepEqual(errors, []);
    await p.close();
  }
  console.log(JSON.stringify(report, null, 1));
  console.log("ASK-UNIVERSE-OK");
} finally {
  await b.close();
}
