import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { behindMode, homeAllowed, homeRequested, isDock, pageForNode, TABLET_TABS } from "./home.ts";
import type { Environment } from "./fallback.ts";
import { navEntries } from "../../../components/mission/nav.ts";

const good: Environment = { webgl: true, reducedMotion: false, saveData: false, deviceMemory: 8, cores: 8, smallTouch: false };

describe("universe home", () => {
  it("is off by default and only on by setting or ?home=universe", () => {
    assert.equal(homeRequested(undefined, null), false);
    assert.equal(homeRequested(undefined, "0"), false);
    assert.equal(homeRequested(undefined, "1"), true);
    assert.equal(homeRequested("universe", null), true);
    assert.equal(homeRequested("classic", "1"), false, "classic is always one link away");
    assert.equal(homeRequested("junk", null), false);
  });
  it("falls back to the classic layout without WebGL or on weak devices", () => {
    assert.equal(homeAllowed(good).ok, true);
    assert.equal(homeAllowed({ ...good, webgl: false }).ok, false);
    assert.equal(homeAllowed({ ...good, deviceMemory: 2 }).ok, false);
    assert.equal(homeAllowed({ ...good, saveData: true }).ok, false);
    assert.equal(homeAllowed({ ...good, reducedMotion: true }).ok, true, "reduced motion holds still, it does not leave the scene");
  });
  it("a click on the scene only ever picks a page to read; it maps to existing pages", () => {
    const known = new Set(navEntries.map((e) => e.to));
    for (const id of ["agent:claude", "agent:ozo", "project:p1", "business:b1", "system:lenovo", "service:x", "other", null]) assert.ok(known.has(pageForNode(id)), id ?? "null");
    assert.equal(pageForNode("agent:claude"), "/agents");
    assert.equal(pageForNode("project:p1"), "/projects");
  });
  it("tablet tabs are existing pages, and docks and behind-modes are bounded", () => {
    const known = new Set(navEntries.map((e) => e.to));
    for (const t of TABLET_TABS) assert.ok(known.has(t), t);
    assert.equal(isDock("left") && isDock("right") && isDock("full"), true);
    assert.equal(isDock("top"), false);
    assert.equal(behindMode(false, "full"), null);
    assert.equal(behindMode(true, "left"), "side");
    assert.equal(behindMode(true, "full"), "full");
  });
});
