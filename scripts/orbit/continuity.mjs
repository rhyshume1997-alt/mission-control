import assert from "node:assert/strict";
// Isolated page without an app session. Inject only a synthetic trip into the renderer.
export async function continuity(b, base) {
  for (const [width, height, tier] of [
    [1536, 960, "high"],
    [1024, 768, "balanced"],
  ]) {
    const p = await b.newPage({ viewport: { width, height }, hasTouch: tier === "balanced" });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (r.method() !== "GET" && r.url().includes("/api/")) errors.push("Unexpected write");
    });
    await p.route("**/engine-test", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: "<style>body{margin:0;background:#061426;color:white;font:16px system-ui}canvas{width:100%;height:100%;display:block}span{position:absolute;left:22px;bottom:20px;background:#061426e6;padding:9px 14px;border-radius:8px}</style><canvas></canvas><span>Drive rendering test &nbsp; &middot; &nbsp; Synthetic input &nbsp; &middot; &nbsp; No live activity</span>",
      }),
    );
    await p.goto(base + "/engine-test");
    await p.evaluate(async (tier) => {
      const { createOrbit } = await import("/src/components/mission/universe/real/orbital-view.ts");
      const { orbitalSlice } = await import("/src/components/mission/universe/real/real-scene.ts");
      const root = "/src/lib/mission/universe/";
      const { PROFILES } = await import(root + "real/profiles.ts");
      const { sampleFacts } = await import(root + "fixtures.ts");
      const { buildUniverse } = await import(root + "model.ts");
      const { planTravel } = await import(root + "travel.ts");
      const { planShips } = await import(root + "ships.ts");
      const f = sampleFacts(),
        g = buildUniverse(f);
      const d = orbitalSlice(g, planShips(g, f, planTravel(g, f)), f.now);
      if (!d.trip) throw Error("missing test record");
      const app = createOrbit(
        document.querySelector("canvas"),
        PROFILES[tier],
        false,
        () => {},
        (message) => {
          throw new Error(message);
        },
      );
      window.expire = () => app.update({ ...d, expires: Date.now() + 320 }, false);
      window.lose = () => app.update({ ...d, trip: undefined }, false);
      window.run = () => app.update({ ...d, expires: Date.now() + 25000 }, false);
      window.pauseFlight = () => app.update({ ...d, expires: Date.now() + 25000 }, true);
      window.focusCourier = () => app.go(true, true);
      window.pauseFlight();
      const gl = document.querySelector("canvas").getContext("webgl2");
      const original = gl.clear;
      window.times = [];
      gl.clear = function (mask) {
        if (!gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)) window.times.push(performance.now());
        return original.call(this, mask);
      };
    }, tier);
    await p.locator("canvas[data-ready]").waitFor({ timeout: 12000 });
    await p.waitForTimeout(650);
    await p.evaluate(() => window.focusCourier());
    await p.waitForTimeout(1750);

    console.log(
      tier,
      await p.evaluate(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        window.run();
        await wait(600);
        const active = window.times.length;
        if (active < 4) throw Error("Expected rendered frames");
        Object.defineProperty(document, "hidden", { value: true, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        await wait(450);
        if (window.times.length !== active) throw Error("Rendering during hidden state");
        delete document.hidden;
        document.dispatchEvent(new Event("visibilitychange"));
        await wait(600);
        if (window.times.length <= active) throw Error("No resume");
        window.pauseFlight();
        await wait(200);
        const stopped = window.times.length;
        await wait(450);
        if (window.times.length !== stopped) throw Error("Rendering during pause");
        window.expire();
        await wait(600);
        const expired = window.times.length;
        if (expired <= stopped + 2) throw Error("No frames before expiry");
        await wait(350);
        if (window.times.length !== expired) throw Error("Motion after expiry");
        window.run();
        window.focusCourier();
        await wait(350);
        if (window.times.length <= expired) throw Error("Did not resume with fresh evidence");
        window.lose();
        await wait(350);
        const missing = window.times.length;
        await wait(350);
        if (window.times.length !== missing) throw Error("Motion without a record");
        return "Visibility, pause, expiry and missing record stopped rendering";
      }),
    );
    await p.close();
    assert.deepEqual(errors, []);
  }
}
