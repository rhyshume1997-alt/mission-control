import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PortraitCache } from "./portrait-cache.ts";

type Tex = { id: number; disposed: boolean; dispose(): void };
const tex = (id: number): Tex => ({ id, disposed: false, dispose() { this.disposed = true; } });
/** A loader that finishes only when the test says so. */
function mockLoader() {
  const calls: { url: string; ok: (t: Tex) => void; fail: () => void }[] = [];
  return { calls, load: (url: string, ok: (t: Tex) => void, fail: () => void) => { calls.push({ url, ok, fail }); } };
}

describe("portrait cache with a delayed loader", () => {
  it("shares one load between concurrent requests", () => {
    const m = mockLoader();
    const cache = new PortraitCache<Tex>(m.load);
    const got: number[] = [];
    cache.request("a.png", () => true, (t) => got.push(t.id));
    cache.request("a.png", () => true, (t) => got.push(t.id + 100));
    assert.equal(m.calls.length, 1);
    assert.equal(cache.inFlight, 1);
    m.calls[0]!.ok(tex(1));
    assert.deepEqual(got, [1, 101]);
    cache.request("a.png", () => true, (t) => got.push(t.id + 200));
    assert.equal(m.calls.length, 1, "a finished texture is cached");
    assert.deepEqual(got, [1, 101, 201]);
  });
  it("disposes a texture that finishes after dispose() and gives it to nobody", () => {
    const m = mockLoader();
    const cache = new PortraitCache<Tex>(m.load);
    let applied = 0;
    cache.request("a.png", () => true, () => applied++);
    cache.dispose();
    const late = tex(2);
    m.calls[0]!.ok(late);
    assert.equal(late.disposed, true);
    assert.equal(applied, 0);
    assert.equal(cache.loaded, 0);
    cache.request("b.png", () => true, () => applied++);
    assert.equal(m.calls.length, 1, "a disposed cache starts no new loads");
  });
  it("applies only to an asker that is still the registered instance", () => {
    const m = mockLoader();
    const cache = new PortraitCache<Tex>(m.load);
    const registry = new Map<string, object>();
    const first = {}, second = {};
    registry.set("claude", first);
    const applied: object[] = [];
    cache.request("a.png", () => registry.get("claude") === first, () => applied.push(first));
    registry.set("claude", second);   // the character was replaced while the load was in flight
    cache.request("a.png", () => registry.get("claude") === second, () => applied.push(second));
    m.calls[0]!.ok(tex(3));
    assert.deepEqual(applied, [second]);
  });
  it("forgets a failed load so it can be tried again, and frees cached textures on dispose", () => {
    const m = mockLoader();
    const cache = new PortraitCache<Tex>(m.load);
    cache.request("a.png", () => true, () => {});
    m.calls[0]!.fail();
    assert.equal(cache.inFlight, 0);
    cache.request("a.png", () => true, () => {});
    assert.equal(m.calls.length, 2);
    const t = tex(4);
    m.calls[1]!.ok(t);
    cache.dispose();
    assert.equal(t.disposed, true);
  });
});
