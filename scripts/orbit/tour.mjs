import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
export default async function tour(page, name, canvas, dir) {
  const output = (file) => path.join(dir, file);
  fs.mkdirSync(dir, { recursive: true });
  const world = page.getByRole("combobox", { name: "World", exact: true });
  const stage = page.locator(".mc-orbit");
  const button = (text) => stage.getByRole("button", { name: text, exact: true });
  const wait = () => page.waitForTimeout(160);
  const memory = () =>
    page.evaluate(() => {
      const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0);
      const assets = performance
        .getEntriesByType("resource")
        .filter((r) => r.name.includes("/universe/orbit/"));
      return {
        gpu: sum(window.gpu.bytes) + sum(window.gpu.textures),
        buffers: window.gpu.bytes.size,
        textures: window.gpu.textures.size,
        download: assets.reduce((v, r) => v + r.encodedBodySize, 0),
      };
    });
  const ids = await world.locator("option").evaluateAll((opts) => opts.map((o) => o.value));
  await button("Fullscreen").click();
  await page.waitForFunction(() => !!document.fullscreenElement);
  const select = async (id) => {
    await world.selectOption(id);
    await wait();
    assert.equal(await world.inputValue(), id);
    assert.match(await stage.innerText(), /demonstration/i);
  };
  const shot = async (id, distance) => {
    if (name === "desktop")
      await page.screenshot({ path: output(id.replaceAll(":", "-") + "-" + distance + ".png") });
  };
  const fps = () =>
    canvas.evaluate(async (c) => {
      const start = performance.now();
      await new Promise((done) => {
        function tick() {
          const t = performance.now() - start;
          if (t > 1500) return done();
          c.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: Math.floor(t / 200) % 2 ? "ArrowLeft" : "ArrowRight",
            }),
          );
          requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      });
      return window.gpu.frames.filter((t) => t > start + 300 && t < start + 1300).length;
    });
  const settle = async () => {
    // Wait for camera frames to cease, with a hard deadline for accidental animation.
    for (let i = 0; i < 32; i++) {
      const frames = await page.evaluate(() => window.gpu.frames.length);
      await page.waitForTimeout(140);
      if ((await page.evaluate(() => window.gpu.frames.length)) === frames) return;
    }
    throw Error("Camera or idle fixture kept moving");
  };
  const initial = await memory();
  console.log("baseline", initial, ids.length);
  const results = [];
  for (const id of ids) {
    if (process.env.ORBIT_SAMPLE && !process.env.ORBIT_SAMPLE.split(",").includes(id)) continue;
    await select(id);
    await shot(id, "wide");
    await canvas.press("Enter");
    await wait();
    await settle();
    await shot(id, "close");
    const result = { id, ...(await memory()), fps: await fps() };
    console.log(name, JSON.stringify(result));
    results.push(result);
    fs.writeFileSync(output(name + ".json"), JSON.stringify(results, null, 2));
    await canvas.press("Home");
    await wait();
    await settle();
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const id of ids) await select(id);
    await select("agent:claude");
    const end = await memory();
    console.log("return", pass + 1, end);
    assert.deepEqual(end, initial);
  }
  await button("Exit fullscreen").click();
  await page.waitForFunction(() => !document.fullscreenElement);
  if (name === "desktop") {
    // Inject a sustained slow presentation cadence, then check the real drawing buffer.
    const sizes = await canvas.evaluate(async (c) => {
      const old = window.requestAnimationFrame;
      const width = c.width;
      try {
        window.requestAnimationFrame = (cb) =>
          old((t) => {
            const end = performance.now() + 42;
            while (performance.now() < end) {
              /* emulate a busy frame */
            }
            cb(t);
          });
        for (let i = 0; i < 18; i++) {
          c.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
          await new Promise((done) => requestAnimationFrame(done));
        }
        return [width, c.width];
      } finally {
        window.requestAnimationFrame = old;
      }
    });
    console.log("adaptive width", sizes);
    assert.ok(sizes[1] < sizes[0]);
    // Change only the synthetic preview session. Exercise the normal session hook.
    await select("project:p1");
    await canvas.press("Enter");
    await wait();
    for (const role of ["viewer", "operator"]) {
      await page.route("**/api/v1/auth/session", (route) =>
        route.fulfill({
          json: { authenticated: true, role, preview: true, email: role + "@example.invalid" },
        }),
      );
      await page.evaluate(async () => {
        const sync = await import("/src/lib/mission/sync-client.ts");
        await sync.refreshSession();
      });
      await wait();
      await canvas.waitFor({ timeout: 10000 });
      if (role === "viewer") {
        assert.equal(await world.count(), 0);
        assert.doesNotMatch(await stage.innerText(), /Claude|Tolra|project|courier/i);
        assert.ok(await button("Ozo station").isVisible());
        await canvas.press("Enter");
        await wait();
        assert.doesNotMatch(await stage.innerText(), /Claude|Tolra|project|courier/i);
      } else assert.equal(await world.inputValue(), "agent:claude");
      console.log("isolated switch", role);
      await page.unroute("**/api/v1/auth/session");
    }
  }
  await page.locator("#universe-renderer").selectOption("2d");
  await page.getByTestId("universe-2d").waitFor();
  await wait();
  assert.equal((await memory()).gpu, 0);
}
