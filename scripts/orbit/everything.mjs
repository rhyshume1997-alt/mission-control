// Browser acceptance for "everything at once" in the Universe. Not part of `npm test` (it needs a GPU browser).
// Usage: start the dev server with MC_PREVIEW_SESSION=1, then
//   node scripts/orbit/everything.mjs http://127.0.0.1:5631 <screenshot dir>
// The Ask API is answered here with scripted Ask records, shaped exactly like GET /api/v1/ozo-ask, so no real AI is asked.
// Checks, at 1440x900 and 1280x800 (and checks 1-3 and 6 once more with reduced motion):
//   1. the default shot is the whole universe, every world named with its status word, tone and (for agents) what it is doing,
//   2. the visible names do not cover each other,
//   3. tapping a world (an agent or a system) shows its details without flying,
//   4. "Fly in" flies to the world and "Wide view" comes back out,
//   5. "Show all" lists every world in a scrollable list,
//   6. the Ask box is always there, posts { text } once, and the AIs' cards then say what they are doing for the Ask,
//   7. no page or console errors.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:5631";
const dir = process.argv[3] ?? "universe-everything";
fs.mkdirSync(dir, { recursive: true });
const b = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM_EXE,
  channel: process.env.PW_CHANNEL,
  args: process.platform === "win32" ? ["--enable-gpu", "--use-angle=d3d11"] : ["--enable-gpu"],
});

const QUESTION = "What's the evidence on creatine for women over 40?";
const WORDS = ["Operational", "Connected", "Unverified", "Degraded", "Not connected", "Planned"];
const items = (states) => [
  ["claude_code", "Claude"], ["codex", "Codex"], ["gemini", "Gemini"], ["grok", "Grok"],
].map(([tool, label], i) => {
  const state = states[i];
  return { id: `oi-${i}`, stage: 0, tool, label, role: "answer", state, sent: "THE OWNER'S QUESTION: …",
    answer: state === "done" ? `${label}'s answer: creatine is well studied and helps strength.` : null,
    error: state === "failed" ? "Grok says the account has run out of credits. Add credits on grok.com." : null };
});
// Phase 0: no Asks yet. Phase 1 (after the POST): Claude and Codex claimed, Gemini queued, Grok failed for credits.
const phases = [null, { state: "running", summary: null, items: items(["claimed", "claimed", "queued", "failed"]) }];

// Helpers to measure card-to-card overlap and card-to-action-button overlap.
function overlapArea(a, b) {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ox * oy;
}
function worstCardOverlap(visible) {
  let worst = { ratio: 0, pair: null };
  for (let i = 0; i < visible.length; i++) {
    for (let j = i + 1; j < visible.length; j++) {
      const a = visible[i].rect, c = visible[j].rect;
      const ratio = overlapArea(a, c) / Math.min(a.w * a.h, c.w * c.h);
      if (ratio > worst.ratio) worst = { ratio, pair: [visible[i].world, visible[j].world] };
    }
  }
  return { ratio: Number(worst.ratio.toFixed(3)), pair: worst.pair };
}
async function measureButtons(stage) {
  return stage.locator(".orbit-actions > *").evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect();
    return { text: (e.getAttribute("title") || e.textContent || "").trim(), rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
  }).filter((b) => b.rect.w > 0 && b.rect.h > 0));
}
function buttonHits(visible, buttons) {
  const hits = [];
  for (const c of visible) {
    for (const btn of buttons) {
      const a = overlapArea(c.rect, btn.rect);
      if (a > 0) hits.push({ world: c.world, button: btn.text, area: Math.round(a) });
    }
  }
  return hits;
}

const report = [];
try {
  for (const [width, height, reduced] of [
    [1440, 900, false],
    [1280, 800, false],
    [1280, 800, true],
  ]) {
    const tag = `${width}x${height}${reduced ? "-reduced" : ""}`;
    const wait = (full, short) => (reduced ? short : full);
    const p = await b.newPage({ viewport: { width, height }, reducedMotion: reduced ? "reduce" : "no-preference" });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    let phase = 0;
    const calls = [];
    await p.route(/\/api\/v1\/ozo-ask/, async (route) => {
      const r = route.request();
      calls.push({ method: r.method(), path: new URL(r.url()).pathname, body: r.postData(), csrf: r.headers()["x-mc-request"] ?? null });
      const ph = phases[phase];
      const ask = ph && { id: "oa-0123456789abcdef0123", question: QUESTION, kind: "research", url: null, pageNote: null, note: null, createdAt: Date.now() - 5000, finishedAt: null, ...ph };
      if (r.method() === "POST") { phase = 1; return route.fulfill({ status: 201, json: { ask: { id: "oa-0123456789abcdef0123", question: QUESTION, kind: "research", url: null, pageNote: null, note: null, createdAt: Date.now(), finishedAt: null, ...phases[1] } } }); }
      return route.fulfill({ json: { asks: ask ? [ask] : [] } });
    });

    const load = async () => {
      await p.goto(base + "/universe?renderer=real&fixture=1");
      await p.locator(".mc-orbit canvas[data-ready]").waitFor({ timeout: 30000 });
      await p.waitForTimeout(wait(1500, 600));
    };
    await load();
    const stage = p.locator(".mc-orbit");
    const real = p.getByTestId("universe-3d-real");
    const status = stage.locator(".orbit-caption [role=status]");
    const names = stage.locator(".orbit-labels .universe-label[data-world]");
    const label = (id) => stage.locator(`.orbit-labels [data-world="${id}"]`);
    const isWhole = async (how) => {
      assert.equal(await real.getAttribute("data-shot"), "whole", `${how}: data-shot`);
      assert.match(await status.innerText(), /^Whole universe/, `${how}: status`);
    };
    const entry = { tag };

    // 1. The whole universe, all at once, every world named.
    await isWhole("default");
    const worlds = await p.evaluate(() => document.querySelectorAll('nav[aria-label="Worlds"] button').length);
    const cards = await names.evaluateAll((els) => els.map((e) => {
      const cs = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return {
        world: e.dataset.world,
        tone: e.dataset.tone ?? null,
        name: e.querySelector(".card-name")?.textContent?.trim() ?? null,
        word: e.querySelector(".card-word")?.textContent?.trim() ?? null,
        doing: e.querySelector(".card-doing")?.textContent?.trim() ?? null,
        visible: cs.visibility === "visible" && cs.display !== "none" && r.width > 0 && r.height > 0,
        rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      };
    }));
    const ids = new Set(cards.map((c) => c.world));
    assert.ok(worlds > 0, "Worlds nav has buttons");
    assert.ok(ids.size >= worlds, `a label for every world (${ids.size} labels, ${worlds} worlds)`);
    for (const c of cards) {
      assert.ok(c.name, `${c.world}: .card-name`);
      assert.ok(WORDS.includes(c.word), `${c.world}: .card-word is "${c.word}"`);
      assert.ok(c.tone, `${c.world}: data-tone`);
      if (c.world.startsWith("agent:")) assert.ok(c.doing, `${c.world}: .card-doing`);
    }
    const visible = cards.filter((c) => c.visible);
    for (const id of ["agent:ozo", "agent:claude", "agent:gemini", "agent:grok"]) {
      assert.ok(visible.some((c) => c.world === id), `${id} label visible`);
    }
    Object.assign(entry, { worlds, labels: cards.length, visibleLabels: visible.length,
      doing: Object.fromEntries(cards.filter((c) => c.doing).map((c) => [c.world, c.doing])) });

    // 2. Readable: no two visible names cover a quarter or more of the smaller one, and no card covers an action button.
    entry.worstOverlap = worstCardOverlap(visible);
    assert.ok(entry.worstOverlap.ratio < 0.25, `labels overlap: ${JSON.stringify(entry.worstOverlap)}`);
    const actionButtons = await measureButtons(stage);
    entry.buttonHits = buttonHits(visible, actionButtons);
    assert.deepEqual(entry.buttonHits, [], `cards cover action buttons: ${JSON.stringify(entry.buttonHits)}`);
    await p.screenshot({ path: path.join(dir, `${tag}-everything.png`) });

    // 3. Tapping a world shows its details and does not fly.
    await label("agent:gemini").click();
    await p.waitForTimeout(wait(1500, 500));
    await isWhole("tap Gemini");
    const detail = p.getByTestId("universe-detail");
    await detail.waitFor({ timeout: 5000 });
    assert.ok(await detail.locator("h1, h2, h3, [role=heading]").filter({ hasText: "Gemini" }).count() >= 1, "Gemini details heading");
    await p.screenshot({ path: path.join(dir, `${tag}-selected.png`) });
    const sys = visible.find((c) => c.world === "system:energy") ?? visible.find((c) => !c.world.startsWith("agent:"));
    assert.ok(sys, "a visible non-agent label");
    await label(sys.world).click();
    await p.waitForTimeout(wait(1500, 500));
    await isWhole(`tap ${sys.world}`);
    entry.tappedSystem = sys.world;

    if (!reduced) {
      // 4. Fly in on purpose, then Wide view back out.
      await p.getByTestId("fly-in").click();
      await p.waitForTimeout(3000);
      assert.equal(await real.getAttribute("data-shot"), "world", "Fly in: data-shot");
      assert.doesNotMatch(await status.innerText(), /^Whole universe/, "Fly in: status");
      entry.flownStatus = await status.innerText();
      await stage.getByRole("button", { name: "Wide view" }).click();
      await p.waitForTimeout(3000);
      await isWhole("Wide view");

      // 5. Show all: every world in one scrollable list.
      await p.getByTestId("show-all").click();
      const list = p.getByTestId("all-worlds");
      await list.waitFor({ timeout: 5000 });
      await p.waitForTimeout(500);
      const listed = await list.locator("[data-world]").count();
      // Every world, moons included: the same set as the cards on the map.
      assert.equal(listed, entry.labels, `Show all lists every world (${listed} of ${entry.labels})`);
      assert.ok(listed >= worlds);
      const scroll = await list.evaluate((el) => {
        let n = el;
        let inner = false;
        while (n && n !== document.body) { if (n.scrollHeight > n.clientHeight + 1 && getComputedStyle(n).overflowY !== "visible") { inner = true; break; } n = n.parentElement; }
        return { inner, page: document.documentElement.scrollHeight > window.innerHeight + 1, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
      });
      assert.ok(scroll.inner || scroll.page, `Show all scrolls: ${JSON.stringify(scroll)}`);
      const first = await list.locator("[data-world]").first().boundingBox();
      assert.ok(first && first.y >= 0 && first.y + first.height <= height, `Show all opens on screen: ${JSON.stringify(first)}`);
      Object.assign(entry, { showAll: listed, showAllScroll: scroll });
      await p.screenshot({ path: path.join(dir, `${tag}-show-all.png`) });
    }

    // 6. The Ask box is always there: fresh load, nothing selected.
    phase = 0;
    calls.length = 0;
    await load();
    await isWhole("fresh load");
    const panel = p.getByTestId("universe-ask");
    await panel.waitFor({ state: "visible", timeout: 5000 });
    const box = panel.getByRole("textbox");
    assert.equal(await box.count(), 1, "Ask textbox");
    const askButton = panel.getByRole("button", { name: "Ask", exact: true });
    assert.equal(await askButton.count(), 1, "Ask button");
    entry.askPicks = await p.getByTestId("ask-pick").count();
    await box.fill(QUESTION);
    await askButton.click();
    await p.waitForTimeout(500);
    const posts = calls.filter((c) => c.method === "POST");
    assert.equal(posts.length, 1, "exactly one POST");
    assert.deepEqual({ path: posts[0].path, body: JSON.parse(posts[0].body), csrf: posts[0].csrf }, { path: "/api/v1/ozo-ask", body: { text: QUESTION }, csrf: "1" });
    assert.ok(calls.every((c) => c.path === "/api/v1/ozo-ask"), JSON.stringify(calls));
    await p.waitForTimeout(wait(3500, 3000));
    const doing = async (id) => (await label(id).locator(".card-doing").innerText()).trim();
    const asking = { claude: await doing("agent:claude"), gemini: await doing("agent:gemini"), grok: await doing("agent:grok") };
    entry.asking = asking;
    assert.match(asking.claude, /Answering an Ask/, "Claude answering");
    assert.match(asking.grok, /Unavailable for Ask/, "Grok unavailable");
    assert.doesNotMatch(asking.gemini, /Answering/, "Gemini only waiting");
    await p.screenshot({ path: path.join(dir, `${tag}-asking.png`) });

    assert.deepEqual(errors, []);
    report.push(entry);
    await p.close();
  }
  // Smaller screens (1024x768 and tablet 768x1024): cards stay readable (under 25% overlap, never covering action buttons),
  // and at 1024x768 Show all still opens in view, not past the bottom edge.
  for (const [width, height, checkShowAll] of [
    [1024, 768, true],
    [768, 1024, false],
  ]) {
    const tag = `${width}x${height}`;
    const p = await b.newPage({ viewport: { width, height } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await p.route(/\/api\/v1\/ozo-ask/, (route) => route.fulfill({ json: { asks: [] } }));
    await p.goto(base + "/universe?renderer=real&fixture=1");
    await p.locator(".mc-orbit canvas[data-ready]").waitFor({ timeout: 30000 });
    await p.waitForTimeout(1500);
    const stage = p.locator(".mc-orbit");
    const visible = await stage.locator(".orbit-labels .universe-label[data-world]").evaluateAll((els) => els.map((e) => {
      const cs = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return {
        world: e.dataset.world,
        visible: cs.visibility === "visible" && cs.display !== "none" && r.width > 0 && r.height > 0,
        rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      };
    }).filter((c) => c.visible));
    for (const id of ["agent:ozo", "agent:claude", "agent:gemini", "agent:grok"]) {
      assert.ok(visible.some((c) => c.world === id), `${tag}: ${id} label visible`);
    }
    const worstOverlap = worstCardOverlap(visible);
    assert.ok(worstOverlap.ratio < 0.25, `${tag} labels overlap: ${JSON.stringify(worstOverlap)}`);
    const hits = buttonHits(visible, await measureButtons(stage));
    assert.deepEqual(hits, [], `${tag} cards cover action buttons: ${JSON.stringify(hits)}`);
    await p.screenshot({ path: path.join(dir, `${tag}-everything.png`) });
    const entry = { tag, visibleLabels: visible.length, worstOverlap, buttonHits: hits };
    if (checkShowAll) {
      await p.getByTestId("show-all").click();
      const first = p.getByTestId("all-worlds").locator("[data-world]").first();
      await first.waitFor({ timeout: 5000 });
      await p.waitForTimeout(500);
      const box = await first.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= height, `${tag} Show all opens on screen: ${JSON.stringify(box)}`);
      await p.screenshot({ path: path.join(dir, `${tag}-show-all.png`) });
      entry.showAllFirst = box;
    }
    assert.deepEqual(errors, []);
    report.push(entry);
    await p.close();
  }
  console.log(JSON.stringify(report, null, 1));
  console.log("EVERYTHING-OK");
} finally {
  await b.close();
}
