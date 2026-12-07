import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { loadCredential, saveCredential } from "../lib/credential.mjs";

const dir = mkdtempSync(join(tmpdir(), "qwen-ops-cred-"));
after(() => rmSync(dir, { recursive: true, force: true }));

it("stores the Mission Control credential encrypted with DPAPI and reads it back", { skip: process.platform !== "win32" && "DPAPI is Windows only" }, () => {
  // Assembled at run time: a random value, never a literal secret in the repository.
  const secret = randomBytes(32).toString("base64url");
  const file = join(dir, "mission-control.credential");
  saveCredential({ url: "http://127.0.0.1:3000", workerId: "ow-0123456789abcdef", secret }, file);
  const stored = readFileSync(file, "utf8");
  assert.ok(!stored.includes(secret), "the secret is not stored in the clear");
  assert.ok(!stored.includes("ow-0123456789abcdef"), "nothing is stored in the clear");
  assert.deepEqual(loadCredential(file), { url: "http://127.0.0.1:3000", workerId: "ow-0123456789abcdef", secret });
  assert.equal(loadCredential(join(dir, "missing")), null);
});

it("refuses to store a credential of the wrong shape (for example a desktop worker's)", () => {
  const secret = randomBytes(32).toString("base64url");
  assert.throws(() => saveCredential({ url: "http://127.0.0.1:3000", workerId: "wk-0123456789abcdef", secret }, join(dir, "x")), /expected shape|needs Windows/);
});
