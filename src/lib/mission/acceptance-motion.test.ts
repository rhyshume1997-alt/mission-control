/**
 * Acceptance items 14 and 15, against the code as it is.
 *
 * 14. The Universe loop and the shared sprite clock pause when the page is hidden (and the Universe also pauses
 *     off-screen). Coming back starts one loop again. The Fullscreen API is not a pause signal on these views:
 *     kiosk and tablet only toggle it. The desktop companion pauses for a full-screen app in front of it; that
 *     decision lives in PauseRules and is covered by the companion's own test program.
 * 15. Reduced motion turns drawing down to stills, and the animation drivers do not fetch or post work.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { characterIds, parseManifest, resolveVisual, stateIds } from "./characters/manifest.ts";
import { nextMotion, standUpHold, type MotionInput } from "./characters/pack-v02.ts";
import { chooseRenderer, type Environment } from "./universe/fallback.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

function walkCss(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walkCss(path));
    else if (name.endsWith(".css")) out.push(path);
  }
  return out;
}

describe("14 fullscreen and pause", () => {
  it("the universe loop pauses off-screen or while hidden, and resume keeps a single frame", () => {
    const src = read("src/components/mission/universe/universe-scene.ts");
    const found = src.match(/private syncLoop\(\) \{([\s\S]*?)\n  \}\n\n  private tick/);
    assert.ok(found, "syncLoop still sits immediately before tick");
    const body = found[1]!;
    assert.match(body, /const want = this\.visible && this\.onScreen/);
    assert.match(body, /if \(want && !this\.running\) \{ this\.running = true; this\.raf = requestAnimationFrame\(this\.tick\); \}/);
    assert.match(body, /if \(!want && this\.running\) \{ this\.running = false; cancelAnimationFrame\(this\.raf\); \}/);
    assert.equal(body.includes("fullscreen"), false, "fullscreen is not part of the loop gate");
    assert.equal(src.split('addEventListener("visibilitychange"').length - 1, 1);
    assert.equal(src.split("removeEventListener(\"visibilitychange\"").length - 1, 1);
    assert.equal(src.includes("fullscreenchange"), false);
    assert.match(src, /dispose\(\) \{\s*if \(this\.disposed\) return;\s*this\.disposed = true;/);
    assert.equal(src.split("this.observers.forEach").length - 1, 1, "dispose runs each listener remover once");

    const queued: number[] = [];
    let seq = 1;
    const state = { disposed: false, visible: true, onScreen: true, running: false, raf: 0, tick() {} };
    const sync = new Function("requestAnimationFrame", "cancelAnimationFrame", `return function syncLoop() {${body}\n};`)(
      (cb: unknown) => { const id = seq++; queued.push(id); void cb; return id; },
      (id: number) => { const i = queued.indexOf(id); if (i >= 0) queued.splice(i, 1); },
    ) as () => void;
    const step = () => sync.call(state);

    step();
    assert.deepEqual(queued.length, 1);
    step();
    assert.equal(queued.length, 1, "a second wake does not stack a frame");
    state.visible = false;
    step();
    assert.equal(queued.length, 0);
    assert.equal(state.running, false);
    step();
    assert.equal(queued.length, 0, "staying hidden does not schedule");
    state.onScreen = false;
    state.visible = true;
    step();
    assert.equal(queued.length, 0, "off-screen stays paused");
    state.onScreen = true;
    step();
    assert.equal(queued.length, 1, "back on screen starts one frame");
    for (let i = 0; i < 30; i++) { state.visible = i % 2 === 0; step(); }
    assert.equal(state.visible, false);
    assert.equal(queued.length, 0);
    state.visible = true;
    step();
    assert.equal(queued.length, 1, "after toggling, still one frame");
    state.disposed = true;
    state.visible = false;
    step();
    state.visible = true;
    step();
    assert.equal(queued.length, 1, "dispose ignores later wake-ups");
  });

  it("the shared sprite clock pauses while hidden and resumes as one loop with one listener", async () => {
    const queued: { id: number; cb: (now: number) => void }[] = [];
    let seq = 1;
    let hidden = false;
    const listeners: (() => void)[] = [];
    Object.assign(globalThis, {
      document: {
        get hidden() { return hidden; },
        addEventListener(_type: string, fn: () => void) { listeners.push(fn); },
        removeEventListener() {},
      },
      requestAnimationFrame(cb: (now: number) => void) { const id = seq++; queued.push({ id, cb }); return id; },
      cancelAnimationFrame(id: number) { const i = queued.findIndex((q) => q.id === id); if (i >= 0) queued.splice(i, 1); },
    });
    const { subscribe } = await import("../../components/mission/characters/clock.ts");
    assert.equal(listeners.length, 1, "one visibility listener for every sprite");
    const ticks: number[] = [];
    const stopA = subscribe((now: number) => ticks.push(now));
    const stopB = subscribe((now: number) => ticks.push(now));
    assert.equal(queued.length, 1, "two subscribers share one frame");
    hidden = true;
    listeners[0]!();
    assert.equal(queued.length, 0, "hiding cancels the frame");
    listeners[0]!();
    assert.equal(queued.length, 0, "hiding again does not schedule");
    hidden = false;
    listeners[0]!();
    assert.equal(queued.length, 1, "showing schedules one frame");
    listeners[0]!();
    assert.equal(queued.length, 1, "showing again does not stack a frame");
    const frame = queued.shift()!;
    frame.cb(10);
    assert.equal(ticks.length, 2, "both subscribers ran once");
    assert.equal(queued.length, 1, "the loop continues as one chain");
    stopA();
    assert.equal(queued.length, 1, "one subscriber still keeps the chain");
    stopB();
    assert.equal(queued.length, 0, "the last subscriber cancels the frame");
    const stopC = subscribe(() => undefined);
    assert.equal(queued.length, 1);
    hidden = true;
    listeners[0]!();
    assert.equal(queued.length, 0);
    stopC();
    hidden = false;
    listeners[0]!();
    assert.equal(queued.length, 0, "a removed subscriber is not resumed");
  });

  it("the universe poll clears its timer before a visible reload, so a show does not stack timers", () => {
    const src = read("src/components/mission/universe/use-universe-data.ts");
    assert.match(src, /if \(document\.hidden\) return schedule\(\)/);
    assert.match(src, /if \(!document\.hidden\) \{ if \(timer\) clearTimeout\(timer\); void load\(\); \}/);
    assert.equal(src.split('addEventListener("visibilitychange"').length - 1, 1);
    assert.equal(src.split("removeEventListener(\"visibilitychange\"").length - 1, 1);
    assert.equal(src.includes("fullscreen"), false);
    assert.equal((src.match(/fetch\(/g) ?? []).length, 1);
    assert.equal(/["'](POST|PUT|PATCH|DELETE)["']/.test(src), false, "the poll only reads");
  });

  it("web universe and companion views do not pause on the Fullscreen API", () => {
    // What the screens actually do. Entering fullscreen in the browser is not wired to these loops.
    const views = [
      "src/components/mission/universe/universe-scene.ts",
      "src/components/mission/universe/universe-page.tsx",
      "src/components/mission/universe/universe-2d.tsx",
      "src/components/mission/universe/use-universe-data.ts",
      "src/components/mission/command/command-page.tsx",
      "src/components/mission/command/command-sprites.tsx",
      "src/components/mission/characters/clock.ts",
      "src/components/mission/characters/use-living-office.ts",
    ];
    for (const file of views) {
      const text = read(file);
      assert.equal(text.includes("fullscreenchange"), false, file);
      assert.equal(text.includes("requestFullscreen"), false, file);
    }
    for (const file of ["src/components/mission/kiosk/kiosk-page.tsx", "src/components/mission/tablet-page.tsx"]) {
      const text = read(file);
      assert.match(text, /requestFullscreen/);
      assert.equal(text.includes("syncLoop"), false, `${file} only toggles fullscreen`);
      assert.equal(text.includes("PauseRules"), false, file);
    }
  });

  it("the desktop companion stops the animation and the feed on pause, and starts each once on resume", () => {
    const program = read("desktop-companion/src/App/Program.cs");
    const evalPause = program.slice(program.indexOf("void EvaluatePause()"), program.indexOf("void SetUserHidden"));
    assert.match(evalPause, /if \(d\.Reason == pause\.Reason && d\.Detail == pause\.Detail\) return;/);
    assert.match(evalPause, /anim\.Stop\(\);\s*ledgeTimer\.Stop\(\);\s*feed\.Suspend\(\);/);
    assert.match(evalPause, /feed\.Resume\(\);\s*StartAnim\(\);/);
    assert.equal(evalPause.split("StartAnim()").length - 1, 1, "resume starts the animation timer once");
    assert.equal(evalPause.split("feed.Resume()").length - 1, 1);
    assert.equal(evalPause.split("feed.Suspend()").length - 1, 1);
    const feed = read("desktop-companion/src/Core/FeedLoop.cs");
    assert.match(feed, /if \(running != null\) \{ pollWanted = true; return; \}/);
    assert.match(feed, /public void Suspend\(\)[\s\S]*?CancelCurrent\(\);\s*schedule\(-1\);\s*pollWanted = false;/);
    const rules = read("desktop-companion/src/Core/PauseRules.cs");
    assert.match(rules, /if \(!pauseOnFullScreen \|\| MatchHeavy\(fg\.ProcessName, neverPauseApps\) != null\) return d;/);
    assert.match(rules, /if \(fg\.NotificationState == QunsD3DFullScreen\) \{ d\.Reason = PauseReason\.FullScreen; return d; \}/);
    assert.match(rules, /if \(IsFullScreenWindow\(fg\)\) d\.Reason = PauseReason\.FullScreen;/);
  });
});

describe("15 reduced motion", () => {
  const env = (patch: Partial<Environment>): Environment => ({
    webgl: true, reducedMotion: false, saveData: false, deviceMemory: 8, cores: 8, smallTouch: false, ...patch,
  });

  it("reduced motion selects the still universe map and still character frames", () => {
    const choice = chooseRenderer(env({ reducedMotion: true }));
    assert.equal(choice.mode, "2d");
    assert.match(choice.reason, /Reduced motion/);
    assert.equal(chooseRenderer(env({ reducedMotion: false })).mode, "3d");
    // A person's own choice of 3D still wins. Reduced motion does not override an explicit choice.
    assert.equal(chooseRenderer(env({ reducedMotion: true }), "3d").mode, "3d");

    const manifest = parseManifest(JSON.parse(read("public/characters/v0.1/manifest.json")));
    for (const id of characterIds) for (const state of stateIds) {
      const visual = resolveVisual(manifest, id, state, { reducedMotion: true });
      assert.equal(visual.kind, "image", `${id} ${state}`);
      assert.equal(visual.motion, null, `${id} ${state} has no procedural motion`);
      assert.ok(visual.quality === "still" || visual.quality === "key-pose");
    }
  });

  it("reduced motion keeps office clips on still frames and skips the stand-up transition", () => {
    const base: MotionInput = { now: 0, moving: false, atDesk: false, working: false, heading: "se", desk: "NE", elsewhere: false, reducedMotion: true };
    const standing = nextMotion(null, { ...base, moving: true, working: true }, {});
    assert.equal(standing?.kind, "stand");
    assert.equal(standing?.clip, "stand_SE");
    const seated = nextMotion(standing, { ...base, now: 100, atDesk: true, working: true }, {});
    assert.equal(seated?.kind, "seated");
    assert.equal(seated?.clip, "seated_NE");
    assert.equal(standUpHold({ standup_NE: { frameIds: ["a/00"], durationMs: [400], loop: false, quality: "ok", mirrored: false, anchor: [0, 0] } }, "NE", 4, true), 0);
    assert.ok(standUpHold({ standup_NE: { frameIds: ["a/00"], durationMs: [400], loop: false, quality: "ok", mirrored: false, anchor: [0, 0] } }, "NE", 1, false) > 0);
  });

  it("stylesheet motion is switched off under prefers-reduced-motion", () => {
    const cssFiles = walkCss(join(root, "src")).filter((path) => {
      const text = readFileSync(path, "utf8");
      return text.includes("@keyframes") || /animation\s*:/.test(text);
    });
    assert.ok(cssFiles.length >= 4, "the screens that animate are part of the scan");
    for (const path of cssFiles) {
      const text = readFileSync(path, "utf8");
      assert.match(text, /prefers-reduced-motion:\s*(reduce|no-preference)/, path);
    }
    const shell = read("src/styles.css");
    assert.match(shell, /@media \(prefers-reduced-motion: reduce\) \{\s*\.mc-bar > span,\s*\.mc-fade \{\s*transition: none;\s*\}/);
    assert.match(read("src/components/mission/characters/office.css"), /\.office-actor \{ transition: none !important; \}/);
    assert.match(read("src/components/mission/characters/characters.css"), /\.mcc-actor, \.mcc-signal \{ animation: none !important; \}/);
    assert.match(read("src/components/mission/command/command.css"), /@media \(prefers-reduced-motion: reduce\) \{ \.cc-bob \{ animation: none; \} \.cc-ambient \{ transition: none; \} \}/);
    assert.match(read("src/components/mission/kiosk/kiosk.css"), /@media \(prefers-reduced-motion: reduce\) \{ \.kiosk-night \{ transition: none; \} \}/);
    const ozo = read("src/components/mission/ozo.css");
    assert.match(ozo, /@media \(prefers-reduced-motion: no-preference\)/);
    assert.equal(ozo.slice(0, ozo.indexOf("@keyframes")).includes("animation:"), true, "Ozo's animations are declared inside the motion query");
    assert.equal(ozo.slice(ozo.lastIndexOf("@media (prefers-reduced-motion: no-preference)")).includes("animation:"), true);
  });

  it("universe, office, command and energy drawing stop or hold still when motion is reduced", () => {
    const scene = read("src/components/mission/universe/universe-scene.ts");
    assert.match(scene, /const ambient = !this\.opts\.reducedMotion/);
    assert.match(scene, /if \(!ambient && !this\.dirty && !this\.tween\) \{ this\.running = false; return; \}/);
    assert.match(scene, /this\.controls\.enableDamping = !opts\.reducedMotion/);
    assert.match(scene, /this\.opts\.reducedMotion \? \{ pos:/);
    const office = read("src/components/mission/characters/use-living-office.ts");
    assert.match(office, /if \(reducedMotion\) return;/);
    assert.match(office, /idleLife: !reducedMotion/);
    const command = read("src/components/mission/command/command-page.tsx");
    assert.match(command, /const animate = visible && !reduced/);
    const sprites = read("src/components/mission/command/command-sprites.tsx");
    assert.match(sprites, /if \(!animate \|\| !choice \|\| !names \|\| names\.length < 2 \|\| !choice\.loop\) return;/);
    const energy = read("src/components/mission/energy-page.tsx");
    assert.match(energy, /animate=\{!reduced && v\.flows\.length > 0\}/);
    const twin = read("src/components/mission/energy/twin-scene.ts");
    assert.match(twin, /if \(l\.animate && !this\.opts\.reducedMotion\)/);
    assert.match(twin, /return this\.beads\.length > 0 && !this\.opts\.reducedMotion/);
  });

  it("animation drivers never post, approve, claim or change a task", () => {
    const drivers = [
      "src/components/mission/universe/universe-scene.ts",
      "src/components/mission/universe/universe-2d.tsx",
      "src/components/mission/universe/use-universe-data.ts",
      "src/components/mission/characters/clock.ts",
      "src/components/mission/characters/use-living-office.ts",
      "src/components/mission/energy/twin-scene.ts",
      "src/components/mission/command/command-sprites.tsx",
      "src/lib/mission/characters/pack-v02.ts",
      "src/lib/mission/universe/fallback.ts",
    ];
    for (const file of drivers) {
      const text = read(file);
      assert.equal(/["'](POST|PUT|PATCH|DELETE)["']/.test(text), false, file);
      assert.equal(text.includes("office-actions"), false, file);
      assert.equal(text.includes("agents/tasks"), false, file);
      assert.equal(text.includes("/decide"), false, file);
    }
    const calls: string[] = [];
    const previous = globalThis.fetch;
    globalThis.fetch = ((url: string) => { calls.push(String(url)); return Promise.reject(new Error("animation fetch")); }) as typeof fetch;
    try {
      const manifest = parseManifest(JSON.parse(read("public/characters/v0.1/manifest.json")));
      chooseRenderer({ webgl: true, reducedMotion: true, saveData: false, deviceMemory: 8, cores: 8, smallTouch: false });
      for (const id of characterIds) resolveVisual(manifest, id, "walk", { reducedMotion: true });
      const input: MotionInput = { now: 0, moving: false, atDesk: true, working: true, heading: "ne", desk: "NE", elsewhere: false, reducedMotion: true, react: { action: "celebrate", key: "run-1" }, action: "inspect" };
      const motion = nextMotion(null, input, {});
      assert.equal(motion?.kind, "seated", "a reaction or a standing action does not start a clip when motion is reduced");
      assert.equal(standUpHold(undefined, "NE", 2, true), 0);
    } finally {
      globalThis.fetch = previous;
    }
    assert.deepEqual(calls, [], "drawing helpers do not call fetch");
  });
});
