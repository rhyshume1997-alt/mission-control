import { test } from "node:test";
import assert from "node:assert/strict";
import { officeWalking } from "./walking.ts";

test("office walking defaults off and requires explicit opt-in without reduced motion", () => {
  assert.equal(officeWalking(false), false);
  assert.equal(officeWalking(false, false), false);
  assert.equal(officeWalking(false, true), true);
  assert.equal(officeWalking(true, true), false);
});
