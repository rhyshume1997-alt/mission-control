import test from "node:test";
import assert from "node:assert/strict";
import { fixtureRunning } from "./fixture-process.ts";

const failing = (code: string) => () => { throw Object.assign(new Error(code), { code }); };

test("a procfs read that loses the race to reaping falls back to a fresh signal check", { skip: process.platform !== "linux" }, () => {
  // This test process is alive, so the fallback must report it as running rather than throw.
  assert.equal(fixtureRunning(process.pid, failing("ESRCH")), true);
  assert.equal(fixtureRunning(process.pid, failing("ENOENT")), true);
});

test("other procfs errors are still failures, never a pass", { skip: process.platform !== "linux" }, () => {
  assert.throws(() => fixtureRunning(process.pid, failing("EACCES")), /EACCES/);
});

test("a zombie state means terminated and any other state means running", { skip: process.platform !== "linux" }, () => {
  assert.equal(fixtureRunning(process.pid, () => "123 (node) Z 1 2 3"), false);
  assert.equal(fixtureRunning(process.pid, () => "123 (my (odd) name) S 1 2 3"), true);
});
