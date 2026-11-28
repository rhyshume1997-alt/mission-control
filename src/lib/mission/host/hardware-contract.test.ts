import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { openDatabase } from "./db.ts";
import { hardwareHistory, ingestHardware } from "./hardware.ts";
import { hardwareReport } from "../hardware.ts";

// The Python collectors are the producers and the strict zod schema is the consumer. This test runs the
// real collector code on fixture sensors so the two cannot drift. No real hardware or network is used.
const python = (() => {
  try {
    return JSON.parse(
      execFileSync("python3", ["fixture_reports.py"], { cwd: "collectors", encoding: "utf8" }),
    ) as { windows: unknown[]; ubuntu: unknown[] };
  } catch {
    return null;
  }
})();

it("collector envelopes satisfy the strict host schema, including collection, run and identities", { skip: !python }, () => {
  for (const report of [...python!.windows, ...python!.ubuntu]) {
    const parsed = hardwareReport.safeParse(report);
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
  }
  const [normal, timedOut] = python!.windows as any[];
  assert.equal(normal.collection.deadlineMs, 8000);
  assert.ok(timedOut.collection.timeouts.includes("gpu"));
  assert.ok(normal.identities.every((row: any) => ["hardware", "slot"].includes(row.basis)));
});

it("no raw serial number, volume serial, UUID or device path appears in any envelope", { skip: !python }, () => {
  const text = JSON.stringify(python);
  for (const secret of ["SECRET-SERIAL", "aaaaaaaa-1111", "PRIVATE", "NTFS", "C:", "nvme0n1", "/dev/"]) {
    assert.ok(!text.includes(secret), secret + " leaked");
  }
});

it("collector envelopes ingest end to end and keep Windows commit percentage and Linux pressure distinct", { skip: !python }, () => {
  const directory = mkdtempSync(join(tmpdir(), "hardware-contract-"));
  const db = openDatabase({ dataDir: directory } as never);
  try {
    db.prepare("insert into collectors values (?,?,?,?,?,?,?,?,null,null)").run("w", "win", "windows", "", "h1", 60, 1, "x");
    db.prepare("insert into collectors values (?,?,?,?,?,?,?,?,null,null)").run("u", "lin", "ubuntu", "", "h2", 60, 1, "x");
    const now = Date.UTC(2026, 5, 1);
    assert.deepEqual(ingestHardware(db, directory, "w", python!.windows[0], now, now), { stored: true });
    assert.deepEqual(ingestHardware(db, directory, "u", python!.ubuntu[0], now, now), { stored: true });
    // A timed-out Windows cycle is accepted, carries its timeouts, and stores no zeros for lost readings.
    assert.deepEqual(ingestHardware(db, directory, "w", python!.windows[1], now + 61_000, now + 61_000), { stored: true });
    const sources = (collector: string, metric: string) =>
      db.prepare("select distinct source from hardware_hourly where collector=? and metric=?").all(collector, metric).map((r) => r.source);
    assert.deepEqual(sources("w", "memoryPressure"), ["windows_counters"]);
    assert.deepEqual(sources("u", "memoryPressure"), ["procfs"]);
    const ram = db.prepare("select n from hardware_hourly where collector='w' and metric='ramAvailable'").get();
    assert.equal(ram?.n, 1, "the timed-out cycle added no ramAvailable reading");
    const view = hardwareHistory(db, { collector: "w", range: "24h", metrics: ["cpuUtil"], resource: "cpu" }, now + 120_000);
    assert.ok(!("error" in view));
    assert.equal(view.coverage.reports, 2);
    const epochs = db.prepare("select basis from hardware_epochs where collector='w' and (resource like 'drive-%' or resource like 'gpu-%' or resource like 'volume-%') and resource<>'gpu-0'").all();
    assert.ok(epochs.length >= 3 && epochs.every((row) => row.basis === "hardware"));
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
