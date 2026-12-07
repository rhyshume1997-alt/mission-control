import { test } from "node:test";
import assert from "node:assert/strict";
import { createLease } from "./lease.ts";

test("a visible device picks up a vacant lease, a hidden one does not", () => {
  const l = createLease({ clock: () => 0 });
  assert.equal(l.touch("hiddendev001", false), false);
  assert.equal(l.held(), false);
  assert.equal(l.touch("visibledev01", true), true);
  assert.equal(l.touch("otherdevice1", true), false, "an owner is not taken over by a poll");
});

test("an interaction claims at once; the owner keeps it by polling and loses it after the ttl", () => {
  let t = 0;
  const l = createLease({ clock: () => t, ttlMs: 1000 });
  l.claim("devicealpha1");
  assert.equal(l.claim("devicebeta01"), true);
  assert.equal(l.owns("devicealpha1"), false);
  assert.equal(l.owns("devicebeta01"), true);
  t = 900; assert.equal(l.touch("devicebeta01", true), true); // renewed
  t = 1800; assert.equal(l.owns("devicebeta01"), true);
  t = 3000; assert.equal(l.owns("devicebeta01"), false, "lapsed: the page went away");
  assert.equal(l.touch("devicealpha1", true), true, "so the next visible device picks it up");
});

test("a hidden owner does not renew, malformed ids never own, release frees the lease", () => {
  let t = 0;
  const l = createLease({ clock: () => t, ttlMs: 1000 });
  l.claim("devicealpha1");
  t = 900; l.touch("devicealpha1", false);
  t = 1500; assert.equal(l.owns("devicealpha1"), false);
  assert.equal(l.claim("bad id!"), false);
  assert.equal(l.touch("", true), false);
  l.claim("devicegamma1"); l.release("devicegamma1");
  assert.equal(l.held(), false);
});
