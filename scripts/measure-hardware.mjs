import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { openDatabase } from "../src/lib/mission/host/db.ts";
import { acceptHardware, hardwareDevices } from "../src/lib/mission/host/hardware.ts";
import { hardwareDemo } from "../src/lib/mission/hardware-demo.ts";

const directory = mkdtempSync(join(tmpdir(), "mc-hardware-replay-"));
const db = openDatabase({ dataDir: directory });
const interval = 60_000;
const end = 1_800_000_000_000;
const rows = hardwareDemo(end);
const ids = rows.map(() => randomUUID());
try {
  ids.forEach((id, i) =>
    db
      .prepare("insert into collectors values (?,?,?,?,?,?,?,?,null,null)")
      .run(id, rows[i].label, i ? "ubuntu" : "windows", "", "fake-" + i, 60, end, "fixture"),
  );
  const before = process.memoryUsage().rss;
  const cpu = process.cpuUsage();
  const start = performance.now();
  const latencies = [];
  let payloadMax = 0;
  for (let i = 0; i < 2880; i++) {
    const at = end - (2880 - i) * interval;
    for (let j = 0; j < ids.length; j++) {
      const sample = { ...rows[j].latest.sample, id: randomUUID() };
      payloadMax = Math.max(payloadMax, Buffer.byteLength(JSON.stringify(sample)));
      const tick = performance.now();
      db.exec("begin immediate");
      assert.equal(acceptHardware(db, directory, ids[j], sample, at, at), null);
      db.exec("commit");
      latencies.push(performance.now() - tick);
    }
  }
  const ingestElapsed = performance.now() - start;
  const readAt = performance.now();
  const result = hardwareDevices(db, () => true, end, ids[0]);
  const readMs = performance.now() - readAt;
  assert.equal(db.prepare("pragma quick_check").get().quick_check, "ok");
  db.exec("pragma wal_checkpoint(truncate)");
  const after = process.memoryUsage().rss;
  latencies.sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        reports: latencies.length,
        elapsedMs: Math.round(ingestElapsed),
        cpu: process.cpuUsage(cpu),
        rssStartBytes: before,
        rssEndBytes: after,
        dbBytes: statSync(join(directory, "mission.sqlite")).size,
        payloadMax,
        readBytes: Buffer.byteLength(JSON.stringify(result)),
        readMs: Math.round(readMs),
        p95Ms: Number(latencies[Math.floor(latencies.length * 0.95)].toFixed(3)),
        raw: db.prepare("select count(*) as n from hardware_samples").get().n,
        hourly: db.prepare("select count(*) as n from hardware_hourly").get().n,
      },
      null,
      2,
    ),
  );
} finally {
  db.close();
  rmSync(directory, { recursive: true, force: true });
}
