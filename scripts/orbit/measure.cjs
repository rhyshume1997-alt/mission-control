(async () => {
  const { chromium } = await import("playwright");
  const { spawn } = await import("node:child_process");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const os = await import("node:os");
  const assert = (await import("node:assert/strict")).default;
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mc-orbit-")), "capture");
  const base = "http://127.0.0.1:5628";
  const server = spawn(
    process.execPath,
    [
      "node_modules/vite/bin/vite.js",
      "dev",
      "--host",
      "127.0.0.1",
      "--port",
      "5628",
      "--strictPort",
    ],
    {
      stdio: "ignore",
      env: {
        ...process.env,
        MC_DATA_DIR: fs.mkdtempSync(dir + "-tmp"),
        MC_PREVIEW_SESSION: "1",
        VITE_GROK_EXTENSIONS: "0",
      },
    },
  );
  let b;
  try {
    for (let i = 0; i < 80; i++) {
      if (server.exitCode !== null) throw Error("Preview server did not start");
      try {
        if ((await fetch(base)).ok) break;
      } catch {
        /* The preview server is still starting. */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    b = await chromium.launch({
      executablePath: process.env.PW_CHROMIUM_EXE,
      args: process.platform === "win32" ? ["--enable-gpu", "--use-angle=d3d11"] : ["--enable-gpu"],
    });

    for (const [name, width, height] of [
      ["desktop", 1536, 960],
      ["tablet", 1024, 768],
      ["reduced", 1024, 768],
    ]) {
      const p = await b.newPage({
        viewport: { width, height },
        hasTouch: name === "tablet",
        reducedMotion: name === "reduced" ? "reduce" : "no-preference",
      });
      const errors = [],
        writes = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        if (r.method() !== "GET" && r.url().includes("/api/v1/"))
          writes.push(new URL(r.url()).pathname);
      });
      p.on("response", (r) => {
        if (r.status() >= 400 && r.url().includes("/universe/orbit/"))
          errors.push("asset load failed");
      });
      await p.addInitScript(() => {
        performance.setResourceTimingBufferSize(3000);
        const proto = WebGL2RenderingContext.prototype;
        const bytes = new Map(),
          bound = new Map(),
          textures = new Map();
        let frames = [];
        window.gpu = { bytes, textures, frames };
        const watch = (name, fn) => {
          const old = proto[name];
          proto[name] = function (...args) {
            if (this.canvas.closest?.(".mc-orbit") || name.startsWith("delete")) fn(...args);
            return old.apply(this, args);
          };
        };
        // Shadow maps use an extra off-screen clear. Count the canvas pass only.
        let offscreen = false;
        watch("bindFramebuffer", (target, buffer) => {
          if (target !== proto.READ_FRAMEBUFFER) offscreen = !!buffer;
        });
        watch("clear", () => {
          if (!offscreen) frames.push(performance.now());
        });
        watch("bindBuffer", (target, buf) => bound.set(target, buf));
        watch("bufferData", (target, arr) => bytes.set(bound.get(target), arr.byteLength ?? arr));
        watch("deleteBuffer", (buf) => bytes.delete(buf));
        watch("bindTexture", (target, buf) => bound.set(target, buf));
        watch("texStorage2D", (target, levels, format, w, h) => {
          let size = 0;
          if (w < 8) return;
          for (let i = 0; i < levels; i++) {
            size += 4 * w * h;
            w = Math.max(1, w >> 1);
            h = Math.max(1, h >> 1);
          }
          textures.set(bound.get(target), size);
        });
        watch("deleteTexture", (buf) => textures.delete(buf));
      });
      await p.goto(
        base + "/universe?renderer=real&fixture=1" + (name === "desktop" ? "" : "&mode=tablet"),
      );
      const canvas = p.locator(".mc-orbit canvas[data-ready]");
      await canvas.waitFor({ timeout: 18000 });
      await p
        .getByRole("button", { name: "Claude station", exact: true })
        .waitFor({ timeout: 30000 });
      await canvas.waitFor();
      await p.waitForTimeout(2400);
      // Start the interaction audit after the isolated preview host has completed sign-in.
      console.log("Host setup before interaction", writes.splice(0));
      const station = p.locator(".orbit-actions button").nth(1);
      console.log(name, await station.innerText(), await p.locator(".orbit-caption").innerText());
      assert.match(await station.innerText(), /Claude/);
      await p.screenshot({ path: dir + "-" + name + ".png" });
      const read = () => p.evaluate(() => window.gpu.frames.length);
      const before = await read();
      await p.waitForTimeout(350);
      assert.equal(await read(), before);
      if (process.env.ORBIT_ATLAS && name !== "reduced") {
        await (await import("./tour.mjs")).default(p, name, canvas, process.env.ORBIT_ATLAS);
        assert.deepEqual(writes, []);
        assert.deepEqual(errors, []);
        await p.close();
        continue;
      }
      const rect = await canvas.boundingBox();
      if (name !== "reduced") {
        await p.mouse.move(rect.x + rect.width * 0.5, rect.y + rect.height * 0.5);
        await p.mouse.down();
        const metrics = await canvas.evaluate(async (c) => {
          const data = window.gpu,
            box = c.getBoundingClientRect();
          const mouse = (type, x, y) =>
            c.dispatchEvent(
              new PointerEvent(type, {
                pointerId: 1,
                pointerType: "mouse",
                button: 0,
                buttons: 1,
                isPrimary: true,
                clientX: x,
                clientY: y,
                bubbles: true,
              }),
            );
          const x = box.left + box.width * 0.5,
            y = box.top + box.height * 0.5;
          // OrbitControls uses pointer capture. A real mouse drag is supplied by the driver.
          const start = performance.now();
          await new Promise((done) => {
            function tick(t) {
              if (t - start > 6100) return done();
              mouse(
                "pointermove",
                x + 125 * Math.sin((t - start) * 0.002),
                y + 55 * Math.sin((t - start) * 0.003),
              );
              requestAnimationFrame(tick);
            }
            requestAnimationFrame(tick);
          });
          const times = data.frames.filter((t) => t > start + 1000 && t < start + 6000);
          const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0);
          return {
            count: times.length,
            fps: times.length / 5,
            buffer: sum(data.bytes),
            texture: sum(data.textures),
            draw: [c.width, c.height],
            assets: performance
              .getEntriesByType("resource")
              .filter((r) => r.name.includes("/universe/orbit/"))
              .map((r) => [r.name.split("/").pop(), r.encodedBodySize, r.transferSize]),
          };
        });
        await p.mouse.up();
        console.log(JSON.stringify(metrics));
      }
      const model = p.getByRole("button", { name: "Courier model" });
      await model.click();
      await p.waitForTimeout(1700);
      await p.screenshot({ path: dir + "-" + name + "-ship.png" });
      if (name === "reduced") assert.ok((await read()) - before <= 3);
      const stationStart = await read();
      await station.click();
      await p.waitForTimeout(1800);
      await p.screenshot({ path: dir + "-" + name + "-near.png" });
      if (name === "reduced") assert.ok((await read()) - stationStart <= 3);
      await p.getByRole("button", { name: "Wide view" }).click();
      await p.waitForTimeout(1500);
      if (name === "reduced") {
        const prev = await read();
        await station.click();
        await p.waitForTimeout(350);
        assert.ok((await read()) - prev <= 3);
      }
      const walking = p.getByRole("button", { name: "Allow walking" });
      if (name === "reduced") assert.equal(await walking.count(), 0);
      else {
        assert.equal(await walking.getAttribute("aria-pressed"), "false");
        await walking.click();
      }
      const entersAt = await read();
      await p.getByRole("button", { name: "Enter station" }).click();
      const room = p.getByTestId("habitat");
      await room.waitFor({ timeout: 5000 });
      for (const name of ["Control room", "Workshop", "Review desk"]) {
        await room.getByRole("button", { name }).click();
        assert.equal(await room.locator("[data-flying]").getAttribute("data-flying"), "false");
        assert.equal(await room.getByRole("link").count(), 0);
        assert.match(await room.innerText(), /Read-only preview/);
      }
      if (name === "reduced") assert.ok((await read()) - entersAt <= 3);
      await p.keyboard.press("Escape");
      await room.waitFor({ state: "detached", timeout: 5000 });
      if (name !== "reduced") await p.getByRole("button", { name: "Stop walking" }).click();
      await p.getByRole("button", { name: "Wide view" }).click();
      await p.waitForTimeout(1800);
      assert.deepEqual(writes, []);
      if (name === "desktop") {
        await station.click();
        await p.waitForTimeout(320);
        await p.mouse.move(rect.x + rect.width * 0.5, rect.y + rect.height * 0.5);
        await p.mouse.wheel(0, 80);
        await p.waitForTimeout(230);
        const stop = await read();
        await p.waitForTimeout(300);
        assert.equal(await read(), stop);
        await canvas.evaluate((c) =>
          c.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext(),
        );
        await p.waitForTimeout(650);
        assert.equal(await p.locator(".mc-orbit").count(), 0);
        assert.equal(await p.locator('[data-testid="universe-2d"]').count(), 1);
      } else {
        await p.locator("#universe-renderer").selectOption("2d");
        await p.waitForTimeout(300);
        const remaining = await p.evaluate(() => [window.gpu.bytes.size, window.gpu.textures.size]);
        console.log("buffers and textures remaining", remaining);
        assert.deepEqual(remaining, [0, 0]);
      }
      console.log("writes", writes, "errors", errors);
      assert.deepEqual(writes, []);
      assert.deepEqual(errors, []);
      await p.close();
    }
    await (await import("./continuity.mjs")).continuity(b, base);
    console.log("Screenshots in", dir);
  } finally {
    await b?.close();
    server.kill();
  }
})();
