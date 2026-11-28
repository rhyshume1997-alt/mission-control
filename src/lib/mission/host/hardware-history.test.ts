import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { MIGRATIONS, applyMigrations, openDatabase } from "./db.ts";
import { hardwareDevices, hardwareHistory, ingestHardware, type HardwareLimits } from "./hardware.ts";
import type { Hardware, Reading } from "../hardware.ts";

// DEF 003 (identity continuity) and DEF 004 (bounded historical queries) at the storage layer.

const minute = 60_000;
const hour = 3_600_000;
const gib = 1024 ** 3;
const T0 = Date.UTC(2026, 0, 1);

function store(limits: Partial<HardwareLimits> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "hardware-history-"));
  const db = openDatabase({ dataDir: directory } as never);
  const ids = ["c1", "c2"].map((_, i) => `00000000-0000-4000-8000-00000000000${i + 1}`);
  ids.forEach((id, i) =>
    db
      .prepare("insert into collectors values (?,?,?,?,?,?,?,?,null,null)")
      .run(id, "device " + i, "windows", "", "hash" + i, 60, T0, "fixture"),
  );
  let clock = T0;
  const put = (
    collector: string,
    spec: {
      at?: number;
      boot?: string | null;
      run?: string;
      readings: Reading[];
      identities?: Hardware["identities"];
      cadenceSec?: number;
    },
  ) => {
    clock = spec.at ?? clock + minute;
    const report = {
      version: 1 as const,
      id: randomUUID(),
      boot: spec.boot === undefined ? "aaaaaaaaaaaaaaaa" : spec.boot,
      ...(spec.run ? { run: spec.run } : {}),
      windowMs: 300,
      cadenceSec: spec.cadenceSec ?? 60,
      ...(spec.identities ? { identities: spec.identities } : {}),
      readings: spec.readings,
    };
    return ingestHardware(db, directory, collector, report, clock, clock, limits);
  };
  return {
    db,
    ids,
    put,
    now: () => clock,
    set: (at: number) => (clock = at),
    close: () => {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
const reading = (
  metric: Reading["metric"],
  resource: string,
  value: number | null,
  source: Reading["source"] = "windows_counters",
  state: Reading["state"] = value === null ? "unavailable" : "measured",
): Reading => ({ metric, resource, source, state, value });
const drive = (id: string, size: number, read: number | null) => [
  reading("diskTotal", id, size, "windows_cim"),
  reading("diskRead", id, read),
];
const view = (s: ReturnType<typeof store>, metric: Reading["metric"], extra = {}) => {
  const result = hardwareHistory(
    s.db,
    { collector: s.ids[0]!, range: "7d", metrics: [metric], ...extra },
    s.now() + minute,
  );
  assert.ok(!("error" in result));
  return result;
};

it("replacement hardware that reuses a resource id starts a new identity epoch and is never combined", () => {
  const s = store();
  try {
    for (let i = 0; i < 3; i++) s.put(s.ids[0]!, { readings: drive("drive-aaaa", 1000 * gib, 100) });
    // The disk is swapped. Same slot, same resource id, different capacity.
    for (let i = 0; i < 2; i++) s.put(s.ids[0]!, { readings: drive("drive-aaaa", 2000 * gib, 5000) });
    const result = view(s, "diskRead");
    assert.deepEqual(
      result.series.map((row) => [row.epoch, row.points.reduce((n, p) => n + p.n, 0)]).sort(),
      [[1, 3], [2, 2]],
    );
    const first = result.series.find((row) => row.epoch === 1)!;
    const second = result.series.find((row) => row.epoch === 2)!;
    assert.equal(first.points[0]!.max, 100);
    assert.equal(second.points[0]!.min, 5000);
    assert.ok(result.events.some((e) => e.kind === "capacity" && e.resource === "drive-aaaa" && e.epoch === 2));
    // Filtering by epoch returns only that hardware.
    const only = view(s, "diskRead", { epoch: 1 });
    assert.equal(only.series.length, 1);
    assert.equal(only.series[0]!.points[0]!.max, 100);
  } finally {
    s.close();
  }
});

it("a change from slot-based to hardware-based identity, and remapped ids, never merge series", () => {
  const s = store();
  try {
    s.put(s.ids[0]!, { readings: drive("drive-0001", 500 * gib, 10), identities: [{ resource: "drive-0001", basis: "slot" }] });
    s.put(s.ids[0]!, { readings: drive("drive-0001", 500 * gib, 12), identities: [{ resource: "drive-0001", basis: "slot" }] });
    s.put(s.ids[0]!, { readings: drive("drive-0001", 500 * gib, 14), identities: [{ resource: "drive-0001", basis: "hardware" }] });
    // Disk indices were remapped: the same physical disk now appears under a different private id.
    s.put(s.ids[0]!, { readings: drive("drive-0002", 500 * gib, 99), identities: [{ resource: "drive-0002", basis: "hardware" }] });
    const result = view(s, "diskRead");
    const key = (row: { resource: string; epoch: number }) => `${row.resource}#${row.epoch}`;
    assert.deepEqual(result.series.map(key).sort(), ["drive-0001#1", "drive-0001#2", "drive-0002#1"]);
    assert.ok(result.events.some((e) => e.kind === "identity" && e.epoch === 2));
    const epochs = s.db.prepare("select resource,epoch,basis from hardware_epochs order by resource,epoch").all();
    assert.deepEqual(
      epochs.map((row) => `${row.resource}#${row.epoch}:${row.basis}`),
      ["drive-0001#1:slot", "drive-0001#2:hardware", "drive-0002#1:hardware"],
    );
  } finally {
    s.close();
  }
});

it("an unavailable capacity neither creates an epoch nor is invented, and a later measurement is adopted", () => {
  const s = store();
  try {
    s.put(s.ids[0]!, { readings: [reading("diskTotal", "volume-a", null, "windows_cim"), reading("diskFree", "volume-a", 50)] });
    s.put(s.ids[0]!, { readings: [reading("diskTotal", "volume-a", 100, "windows_cim"), reading("diskFree", "volume-a", 49)] });
    s.put(s.ids[0]!, { readings: [reading("diskTotal", "volume-a", null, "windows_cim"), reading("diskFree", "volume-a", 48)] });
    const rows = s.db.prepare("select epoch,capacity from hardware_epochs where resource='volume-a'").all();
    assert.deepEqual(rows.map((row) => ({ ...row })), [{ epoch: 1, capacity: 100 }]);
    assert.equal(view(s, "diskFree").series.length, 1);
  } finally {
    s.close();
  }
});

it("counter resets are recorded as missing readings, not zeros, and boot or collector restarts are separate", () => {
  const s = store();
  try {
    s.put(s.ids[0]!, { run: "1111111111111111", readings: drive("drive-aaaa", 100, 400) });
    s.put(s.ids[0]!, { run: "1111111111111111", readings: drive("drive-aaaa", 100, null) });
    s.put(s.ids[0]!, { run: "2222222222222222", readings: drive("drive-aaaa", 100, 300) });
    s.put(s.ids[0]!, { run: "2222222222222222", boot: "bbbbbbbbbbbbbbbb", readings: drive("drive-aaaa", 100, 200) });
    const result = view(s, "diskRead");
    assert.equal(result.series.length, 2, "boots must not combine");
    const before = result.series.find((row) => row.boot === "aaaaaaaaaaaaaaaa")!;
    assert.equal(before.missing, 1);
    assert.equal(before.points.reduce((n, p) => n + p.n, 0), 2);
    assert.equal(Math.min(...before.points.map((p) => p.min ?? Infinity)), 300);
    assert.equal(result.coverage.restarts, 1, "one collector restart; the boot change is counted separately");
    assert.equal(result.coverage.bootChanges, 1);
    assert.ok(result.events.some((e) => e.kind === "boot"));
    assert.ok(result.events.some((e) => e.kind === "run"));
  } finally {
    s.close();
  }
});

it("rows written by the draft schema survive the 0006 upgrade as unverified epoch 0 and are not mixed with new data", () => {
  const directory = mkdtempSync(join(tmpdir(), "hardware-upgrade-"));
  const db = new DatabaseSync(join(directory, "mission.sqlite"));
  try {
    db.exec("create table schema_migrations (name text primary key, applied_at integer not null)");
    for (const migration of MIGRATIONS.slice(0, 5)) {
      db.exec(migration.sql);
      db.prepare("insert into schema_migrations values (?,?)").run(migration.name, 1);
    }
    db.prepare("insert into collectors values (?,?,?,?,?,?,?,?,null,null)").run("c1", "d", "windows", "", "h", 60, 1, "x");
    db.prepare("insert into hardware_samples values (?,?,?,?,?)").run("c1", "s1", T0, T0, JSON.stringify({ a: 1 }));
    db.prepare("insert into hardware_hourly values (?,?,?,?,?,?,?,?,?)").run("c1", "cpu", "cpuUtil", "windows_counters", "bootx", T0, 4, 200, 90);
    assert.deepEqual(applyMigrations(db), ["0006_hardware_epochs.sql"]);
    const row = db.prepare("select epoch,n,missing,total,minimum,maximum from hardware_hourly").get()!;
    assert.deepEqual({ ...row }, { epoch: 0, n: 4, missing: 0, total: 200, minimum: null, maximum: 90 });
    const meta = db.prepare("select raw_count,raw_bytes,hourly_rows from hardware_meta").get()!;
    assert.equal(meta.raw_count, 1);
    assert.equal(meta.hourly_rows, 1);
    const old = hardwareHistory(db, { collector: "c1", range: "custom", from: T0, to: T0 + hour, metrics: ["cpuUtil"] }, T0 + hour);
    assert.ok(!("error" in old));
    assert.equal(old.series[0]!.epoch, 0);
    assert.equal(old.series[0]!.points[0]!.min, null, "an unrecorded minimum is not invented");
    assert.equal(old.series[0]!.points[0]!.mean, 50);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("history returns the requested range per metric rather than sharing one row limit", () => {
  const s = store();
  try {
    // Ninety days of hourly data across 40 series: far more than the old shared 1,000-row limit.
    const level = (at: number) => 10 + ((at / hour) % 50);
    const resources = Array.from({ length: 40 }, (_, i) => "volume-" + (i + 1).toString(16));
    const start = T0;
    const end = start + 90 * 24 * hour;
    for (let at = start; at < end; at += hour) {
      s.put(s.ids[0]!, {
        at,
        cadenceSec: 300,
        readings: [
          reading("cpuUtil", "cpu", level(at)),
          ...resources.slice(0, 20).map((id, i) => reading("diskFree", id, 1000 - i)),
        ],
      });
    }
    s.set(end);
    const now = end;
    const day = hardwareHistory(s.db, { collector: s.ids[0]!, range: "24h", metrics: ["cpuUtil"] }, now) as any;
    const week = hardwareHistory(s.db, { collector: s.ids[0]!, range: "7d", metrics: ["cpuUtil"] }, now) as any;
    const long = hardwareHistory(s.db, { collector: s.ids[0]!, range: "90d", metrics: ["cpuUtil"] }, now) as any;
    assert.equal(day.bucketMs, hour);
    assert.equal(week.bucketMs, hour);
    assert.equal(long.bucketMs, 24 * hour);
    assert.equal(day.series[0].points.length, 24);
    assert.equal(week.series[0].points.length, 168);
    assert.equal(long.series[0].points.length, 90);
    assert.equal(long.series[0].points.reduce((n: number, p: any) => n + p.n, 0), 90 * 24, "no sample lost to a shared limit");
    // The first and last retained days are both present in the 90 day view.
    assert.equal(long.series[0].points[0].t, start);
    assert.ok(long.series[0].points.at(-1).t >= end - 24 * hour);
    // Per-metric: twenty simultaneous volumes are capped at sixteen series and the cap is declared.
    const volumes = hardwareHistory(s.db, { collector: s.ids[0]!, range: "7d", metrics: ["diskFree"] }, now) as any;
    assert.equal(volumes.series.length, 16);
    assert.equal(volumes.seriesTruncated, true);
    assert.ok(Buffer.byteLength(JSON.stringify(volumes)) < 256 * 1024);
    const one = hardwareHistory(s.db, { collector: s.ids[0]!, range: "90d", metrics: ["diskFree"], resource: "volume-3" }, now) as any;
    assert.equal(one.series.length, 1);
    assert.equal(one.seriesTruncated, false);
    assert.equal(one.series[0].points.length, 90);
    // Daily aggregation is a true weighted combination of hourly rows.
    const dayOne = long.series[0].points[0];
    assert.equal(dayOne.n, 24);
    const first = Array.from({ length: 24 }, (_, i) => level(start + i * hour));
    assert.equal(dayOne.min, Math.min(...first));
    assert.equal(dayOne.max, Math.max(...first));
    assert.ok(Math.abs(dayOne.mean - first.reduce((a, b) => a + b, 0) / 24) < 1e-9);
  } finally {
    s.close();
  }
});

it("coverage and gaps are measured from actual report intervals and never interpolated", () => {
  const s = store();
  try {
    const cpu = (value: number) => [reading("cpuUtil", "cpu", value)];
    for (let i = 0; i < 60; i++) s.put(s.ids[0]!, { at: T0 + i * minute, readings: cpu(10) });
    // The machine sleeps for ninety minutes, then reports again with a new boot.
    for (let i = 0; i < 30; i++)
      s.put(s.ids[0]!, { at: T0 + 150 * minute + i * minute, boot: "cccccccccccccccc", readings: cpu(20) });
    const now = T0 + 180 * minute;
    const result = hardwareHistory(s.db, { collector: s.ids[0]!, range: "24h", metrics: ["cpuUtil"] }, now) as any;
    assert.equal(result.retainedFrom, T0);
    assert.equal(result.coverage.reports, 90);
    assert.equal(result.coverage.bootChanges, 1);
    assert.deepEqual(result.coverage.gaps, [{ from: T0 + 59 * minute, to: T0 + 150 * minute, kind: "gap" }]);
    // 60 + 30 one-minute reports. The interval after the gap is capped at one cadence, not interpolated.
    assert.equal(result.coverage.coveredMs, 90 * minute);
    assert.equal(result.coverage.expectedMs, 180 * minute);
    assert.ok(Math.abs(result.coverage.ratio - 90 / 180) < 1e-9);
    // Silence after the last report is a separate trailing gap, not a healthy reading.
    const later = hardwareHistory(s.db, { collector: s.ids[0]!, range: "24h", metrics: ["cpuUtil"] }, now + 3 * hour) as any;
    assert.equal(later.coverage.gaps[0].kind, "silent");
    assert.equal(later.coverage.gaps[0].from, T0 + 179 * minute);
  } finally {
    s.close();
  }
});

it("retention removes whole hours, preserves enforcement bounds and declares row-cap truncation", () => {
  const s = store({ hourlyRows: 120, rawReports: 50 });
  try {
    for (let i = 0; i < 100; i++)
      s.put(s.ids[0]!, {
        at: T0 + i * hour,
        cadenceSec: 300,
        readings: [reading("cpuUtil", "cpu", 40), reading("ramUsed", "system", 5 * gib), reading("diskFree", "volume-a", 7)],
      });
    const rows = Number(s.db.prepare("select count(*) as n from hardware_hourly").get()?.n);
    assert.ok(rows <= 120, `rows ${rows}`);
    // Samples an hour apart: the 48 hour detail window, not the report cap, bounds raw history.
    const meta = s.db.prepare("select raw_count,hourly_rows,cap_cut from hardware_meta").get()!;
    assert.equal(Number(s.db.prepare("select count(*) as n from hardware_samples").get()?.n), 49);
    assert.equal(meta.raw_count, 49);
    assert.ok(Number(meta.cap_cut) > T0);
    const kept = s.db.prepare("select min(hour) as a,max(hour) as b,count(distinct hour) as h from hardware_hourly").get()!;
    assert.equal(Number(kept.h), (Number(kept.b) - Number(kept.a)) / hour + 1, "hours are removed whole and contiguously");
    const result = hardwareHistory(s.db, { collector: s.ids[0]!, range: "90d", metrics: ["cpuUtil"] }, T0 + 100 * hour) as any;
    assert.equal(result.retention.rowCap, true);
    assert.equal(result.retainedFrom, Number(kept.a));
    const raw = s.db.prepare("select raw_bytes from hardware_meta").get()!;
    const truth = s.db.prepare("select coalesce(sum(size),0) as n from hardware_samples").get()!;
    assert.equal(raw.raw_bytes, truth.n, "incremental byte accounting matches the table");
  } finally {
    s.close();
  }
});

it("the raw report cap evicts the oldest detail first and keeps incremental accounting exact", () => {
  const s = store({ rawReports: 20 });
  try {
    for (let i = 0; i < 100; i++) s.put(s.ids[(i % 2) as 0 | 1]!, { readings: [reading("cpuUtil", "cpu", i % 100)] });
    const rows = s.db.prepare("select count(*) as n,coalesce(sum(size),0) as b,min(at) as first from hardware_samples").get()!;
    assert.equal(rows.n, 20);
    assert.equal(s.db.prepare("select raw_count,raw_bytes from hardware_meta").get()!.raw_count, 20);
    assert.equal(s.db.prepare("select raw_bytes as b from hardware_meta").get()!.b, rows.b);
    assert.equal(rows.first, T0 + 81 * minute, "the twenty newest reports remain");
  } finally {
    s.close();
  }
});

it("device snapshots carry bounded headline history and the selected device only", () => {
  const s = store();
  try {
    for (let i = 0; i < 90; i++)
      s.put(s.ids[0]!, {
        readings: [
          reading("cpuUtil", "cpu", 30),
          reading("ramUsed", "system", 4 * gib),
          reading("ramTotal", "system", 8 * gib, "procfs"),
        ],
      });
    const devices = hardwareDevices(s.db, () => true, s.now() + 1000, s.ids[0]);
    assert.equal(devices.length, 2);
    const detail = devices[0]!;
    assert.ok(detail.history && detail.history.series.length >= 2);
    assert.equal(devices[1]!.history, null);
    assert.equal(detail.recent.length, 32);
    assert.ok(Buffer.byteLength(JSON.stringify(devices)) < 256 * 1024);
  } finally {
    s.close();
  }
});

it("invalid ranges are rejected rather than clamped", () => {
  const s = store();
  try {
    for (const range of [
      { from: T0, to: T0 },
      { from: T0 + hour, to: T0 },
      { from: T0, to: T0 + 100 * 24 * hour },
      { from: T0, to: T0 + 10 * 365 * 24 * hour },
      { from: 1.5, to: 3 },
    ])
      assert.deepEqual(
        hardwareHistory(s.db, { collector: s.ids[0]!, range: "custom", metrics: ["cpuUtil"], ...range }, T0 + 200 * 24 * hour),
        { error: "invalid_range" },
      );
  } finally {
    s.close();
  }
});
