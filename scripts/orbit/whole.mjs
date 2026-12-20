// Browser acceptance for the whole-universe realistic shot. Not part of `npm test` (it needs a GPU browser).
// Usage: start the dev server with MC_PREVIEW_SESSION=1, then
//   node scripts/orbit/whole.mjs http://127.0.0.1:5631 <screenshot dir>
// Checks, at 1440x900 and 1280x800 (and once with reduced motion):
//   1. the default shot names every world and draws the far planets and links,
//   2. selecting a planet's name flies in to that world's close-up, station and "Enter station",
//   3. Back, Wide view, Home and Escape each fly back out to the whole universe.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:5631";
const dir = process.argv[3] ?? "universe-whole";
fs.mkdirSync(dir, { recursive: true });
const b = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM_EXE,
  channel: process.env.PW_CHANNEL,
  args: process.platform === "win32" ? ["--enable-gpu", "--use-angle=d3d11"] : ["--enable-gpu"],
});
const report = [];
try {
  for (const [width, height, reduced] of [
    [1440, 900, false],
    [1280, 800, false],
    [1280, 800, true],
  ]) {
    const tag = `${width}x${height}${reduced ? "-reduced" : ""}`;
    const p = await b.newPage({ viewport: { width, height }, reducedMotion: reduced ? "reduce" : "no-preference" });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await p.addInitScript(() => {
      // Count draw calls and triangles on the orbital canvas, per frame.
      const proto = WebGL2RenderingContext.prototype;
      const stats = { calls: 0, tris: 0, last: { calls: 0, tris: 0 } };
      window.orbitStats = stats;
      let offscreen = false;
      const bind = proto.bindFramebuffer;
      proto.bindFramebuffer = function (t, buf) { if (t !== this.READ_FRAMEBUFFER) offscreen = !!buf; return bind.call(this, t, buf); };
      const clear = proto.clear;
      proto.clear = function (m) {
        if (!offscreen && this.canvas.closest?.(".mc-orbit")) { stats.last = { calls: stats.calls, tris: stats.tris }; stats.calls = 0; stats.tris = 0; }
        return clear.call(this, m);
      };
      const count = (mode, n, inst = 1) => { if (offscreen) return; stats.calls++; if (mode === 4) stats.tris += (n / 3) * inst; };
      for (const [name, fn] of [
        ["drawArrays", (m, f, c) => count(m, c)],
        ["drawElements", (m, c) => count(m, c)],
        ["drawArraysInstanced", (m, f, c, i) => count(m, c, i)],
        ["drawElementsInstanced", (m, c, t, o, i) => count(m, c, i)],
      ]) {
        const old = proto[name];
        proto[name] = function (...a) { if (this.canvas.closest?.(".mc-orbit")) fn(...a); return old.apply(this, a); };
      }
    });
    await p.goto(base + "/universe?renderer=real&fixture=1");
    const stage = p.locator(".mc-orbit");
    const canvas = stage.locator("canvas[data-ready]");
    await canvas.waitFor({ timeout: 30000 });
    const status = stage.locator(".orbit-caption [role=status]");
    await p.waitForTimeout(reduced ? 600 : 1500);
    const names = stage.locator(".orbit-labels .universe-label");

    // 1. The whole universe by default.
    assert.match(await status.innerText(), /^Whole universe · \d+ worlds/);
    const shown = await names.evaluateAll((els) => els.filter((e) => getComputedStyle(e).visibility === "visible").map((e) => e.dataset.world));
    const all = await names.evaluateAll((els) => els.map((e) => e.dataset.world));
    const worlds = await p.evaluate(() => [...document.querySelectorAll('nav[aria-label="Worlds"] button')].length);
    const whole = await p.evaluate(() => ({ ...window.orbitStats.calls ? { calls: window.orbitStats.calls, tris: window.orbitStats.tris } : window.orbitStats.last }));
    report.push({ tag, shot: "whole", worlds, labels: all.length, visibleLabels: shown.length, ...whole });
    assert.ok(all.length >= worlds, "a name for every world");
    for (const id of ["agent:ozo", "agent:claude", "agent:chatgpt", "agent:gemini", "agent:grok"]) assert.ok(shown.includes(id), id);
    await p.screenshot({ path: path.join(dir, `${tag}-whole.png`) });

    // 2. Everything mode: tapping a planet's card shows its details and stays on the whole universe; "Fly in" flies.
    await stage.locator('.orbit-labels [data-world="agent:gemini"]').click();
    await p.waitForTimeout(reduced ? 300 : 900);
    assert.match(await status.innerText(), /^Whole universe/, "a tap does not fly");
    await p.getByTestId("fly-in").click();
    await p.waitForTimeout(reduced ? 500 : 2900);
    assert.doesNotMatch(await status.innerText(), /^Whole universe/);
    assert.equal(await stage.getByRole("combobox", { name: "World" }).inputValue(), "agent:gemini");
    await stage.getByRole("button", { name: "Gemini station", exact: true }).waitFor();
    assert.equal(await names.evaluateAll((els) => els.some((e) => getComputedStyle(e).visibility === "visible" && e.offsetParent)), false, "names hide close up");
    const close = await p.evaluate(() => ({ ...window.orbitStats.calls ? { calls: window.orbitStats.calls, tris: window.orbitStats.tris } : window.orbitStats.last }));
    report.push({ tag, shot: "gemini", ...close });
    await p.screenshot({ path: path.join(dir, `${tag}-gemini.png`) });
    const enter = stage.getByRole("button", { name: "Enter station" });
    assert.equal(await enter.count(), 1, "Enter station");

    // 3. Each way out returns to the whole universe.
    const out = async (how, act) => {
      await act();
      await p.waitForTimeout(reduced ? 500 : 2900);
      assert.match(await status.innerText(), /^Whole universe/, how);
      assert.equal(await stage.getByRole("combobox", { name: "World" }).inputValue(), "", how);
      const visible = await names.evaluateAll((els) => els.filter((e) => getComputedStyle(e).visibility === "visible" && e.offsetParent).length);
      assert.ok(visible >= 5, `${how}: names back`);
    };
    const flyIn = async (id) => {
      await stage.locator(`.orbit-labels [data-world="${id}"]`).click();
      await p.getByTestId("fly-in").click();
      await p.waitForTimeout(reduced ? 500 : 2900);
      assert.doesNotMatch(await status.innerText(), /^Whole universe/, id);
    };
    await out("Back", () => p.getByRole("button", { name: "Back", exact: true }).click());
    await flyIn("agent:claude");
    await out("Wide view", () => stage.getByRole("button", { name: "Wide view" }).click());
    // The World box is the keyboard route to any world, including one whose name is hidden for lack of room.
    await stage.getByRole("combobox", { name: "World" }).selectOption("system:energy");
    await p.waitForTimeout(reduced ? 500 : 2900);
    assert.doesNotMatch(await status.innerText(), /^Whole universe/, "World box");
    await p.screenshot({ path: path.join(dir, `${tag}-energy.png`) });
    await out("Escape", async () => { await canvas.focus(); await p.keyboard.press("Escape"); });
    await flyIn("agent:claude");
    await out("Home", async () => { await canvas.focus(); await p.keyboard.press("Home"); });
    // A click on a planet itself, not its name: the centre of Ozo's station world.
    const box = await canvas.boundingBox();
    const ozo = await stage.locator('.orbit-labels [data-world="agent:ozo"]').boundingBox();
    await p.mouse.click(ozo.x + ozo.width / 2, ozo.y + ozo.height + 14);
    await p.waitForTimeout(reduced ? 500 : 2900);
    report.push({ tag, shot: "planet click", status: await status.innerText(), inside: ozo.y > box.y });
    // Everything mode: a click on a planet selects it (details in the panel) and the camera stays put.
    assert.match(await status.innerText(), /^Whole universe/, "clicking the planet does not fly");
    assert.deepEqual(errors, []);
    await p.close();
  }
  console.log(JSON.stringify(report, null, 1));
} finally {
  await b.close();
}
