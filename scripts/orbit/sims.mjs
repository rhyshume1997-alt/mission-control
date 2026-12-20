// Sims-style idle life in the Realistic view: every AI roams between nearby worlds and its card says what it is up to.
//   node scripts/orbit/sims.mjs http://127.0.0.1:5631 <screenshot dir>
// Checks, at 1440x900 and 1280x800:
//   1. within seconds the AIs' cards show "Idle · …" activity lines (visiting, on the way to, resting, …),
//   2. the lines change as they roam (within 40 s), and the picture visibly changes between the two shots,
//   3. nothing idle ever says it is working (no gold "working" card from roaming),
//   4. reduced motion: no roaming lines, and the view does not change.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const base = process.argv[2] ?? "http://127.0.0.1:5631";
const dir = process.argv[3] ?? "universe-sims";
fs.mkdirSync(dir, { recursive: true });
const b = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM_EXE,
  channel: process.env.PW_CHANNEL,
  args: process.platform === "win32" ? ["--enable-gpu", "--use-angle=d3d11"] : ["--enable-gpu"],
});

const report = [];
try {
  for (const [width, height, reduced] of [[1440, 900, false], [1280, 800, false], [1280, 800, true]]) {
    const tag = `${width}x${height}${reduced ? "-reduced" : ""}`;
    const p = await b.newPage({ viewport: { width, height }, reducedMotion: reduced ? "reduce" : "no-preference" });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await p.route(/\/api\/v1\/ozo-ask/, (route) => route.fulfill({ json: { asks: [] } }));
    await p.goto(base + "/universe?renderer=real&fixture=1");
    const canvas = p.locator(".mc-orbit canvas[data-ready]");
    await canvas.waitFor({ timeout: 30000 });
    const read = () => p.locator(".mc-orbit .orbit-labels .universe-label[data-world^='agent:']").evaluateAll((els) =>
      els.map((e) => ({ world: e.dataset.world, working: e.dataset.working, doing: e.querySelector(".card-doing")?.textContent?.trim() ?? "" })));

    await p.waitForTimeout(reduced ? 3000 : 6000);
    const first = await read();
    const shotA = await canvas.screenshot({ animations: "disabled" });
    await p.screenshot({ path: path.join(dir, `${tag}-a.png`) });
    // Errands are 30 s of animation time; the animation clock runs a little slower than the wall clock when frames are slow
    // (each step is capped), so wait for a change rather than a fixed time: up to 40 s, checking every 2 s.
    let second = first;
    for (let waited = 0; waited < (reduced ? 12000 : 40000); waited += 2000) {
      await p.waitForTimeout(2000);
      second = await read();
      if (!reduced && waited >= 10000 && second.some((c) => first.find((d) => d.world === c.world)?.doing !== c.doing)) break;
    }
    const shotB = await canvas.screenshot({ animations: "disabled" });
    await p.screenshot({ path: path.join(dir, `${tag}-b.png`) });

    // Decoded pixels, not PNG bytes (the compositor can re-encode identical frames differently): a pixel counts as changed
    // when any channel moves by more than 8, and the picture changes when more than 0.05% of pixels do.
    const share = await p.evaluate(async ([x, y]) => {
      const load = (b64) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = "data:image/png;base64," + b64; });
      const [ia, ib] = await Promise.all([load(x), load(y)]);
      const px = (img) => { const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height).data; };
      const da = px(ia), db = px(ib);
      let n = 0;
      for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i] - db[i]) > 8 || Math.abs(da[i + 1] - db[i + 1]) > 8 || Math.abs(da[i + 2] - db[i + 2]) > 8) n++;
      return n / (da.length / 4);
    }, [shotA.toString("base64"), shotB.toString("base64")]);
    const roaming = (list) => list.filter((c) => /Idle · /.test(c.doing));
    const changed = first.filter((c) => second.find((d) => d.world === c.world)?.doing !== c.doing).map((c) => c.world);
    const entry = { tag, first: Object.fromEntries(first.map((c) => [c.world, c.doing])), second: Object.fromEntries(second.map((c) => [c.world, c.doing])), changed, pictureChanged: share > 0.0005, changedShare: Number(share.toFixed(4)) };
    for (const c of [...first, ...second]) {
      if (/Idle · /.test(c.doing)) assert.equal(c.working, "0", `${c.world} roaming but marked working`);
    }
    if (reduced) {
      assert.equal(roaming(first).length + roaming(second).length, 0, "reduced motion: no roaming lines");
      assert.equal(entry.pictureChanged, false, "reduced motion: the view does not change");
    } else {
      assert.ok(roaming(first).length >= 3, `at least three AIs roaming: ${JSON.stringify(entry.first)}`);
      assert.ok(roaming(second).length >= 3, `still roaming: ${JSON.stringify(entry.second)}`);
      assert.ok(changed.length >= 1, `activity changes as they roam: ${JSON.stringify(entry)}`);
      assert.ok(entry.pictureChanged, "the picture changes");
    }
    assert.deepEqual(errors, []);
    report.push(entry);
    await p.close();
  }
  console.log(JSON.stringify(report, null, 1));
  console.log("SIMS-OK");
} finally {
  await b.close();
}
