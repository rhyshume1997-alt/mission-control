import assert from "node:assert/strict";
import { it } from "node:test";
import { pressureReason } from "./pressure.ts";

const GiB = 1024 ** 3;
const at = 1_000_000;
const sample = (ram: number | null, used: number | null, total: number | null = 16 * GiB) => ({ vramTotal: total, vramUsed: used, ramAvailable: ram, at, source: "fixture" });

it("reports low RAM or graphics memory from a current sample and ignores stale or missing evidence", () => {
  assert.equal(pressureReason(null, at), null);
  assert.equal(pressureReason(sample(16 * GiB, 11 * GiB), at), null);
  assert.match(pressureReason(sample(3 * GiB, 11 * GiB), at)!, /3\.0 GB of RAM/);
  assert.match(pressureReason(sample(16 * GiB, 15 * GiB), at)!, /1\.0 GB of graphics memory/);
  assert.equal(pressureReason(sample(1 * GiB, 15.9 * GiB), at + 6 * 60_000), null, "stale evidence is not pressure");
  assert.equal(pressureReason(sample(null, null, null), at), null);
});
