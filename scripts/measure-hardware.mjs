// Accelerated, isolated Hardware replay. No real hardware, network, model or external service.
//
//   node scripts/measure-hardware.mjs [--days 90] [--sleep] [--impl <worktree>] [--profile <dir>]
//
// The harness forks a "host" process that owns the database and the ingestion code, and feeds it
// serialised report bodies the way the router would receive them. Report generation, which is not part
// of the host, therefore cannot inflate the host's memory. Reports come from the real Python collectors
// running on fixture sensors (collectors/fixture_reports.py), so payload size and cardinality are
// representative: a 32 logical processor Windows desktop with three volumes, two drives and an RTX 5080,
// and a 12 logical processor Ubuntu laptop with three volumes and one drive. Time is simulated through
// the `now` parameter.
import { execFileSync, fork } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

const mib = 1024 * 1024;
const hour = 3_600_000;
const day = 24 * hour;
const minute = 60_000;
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf("--" + name);
  if (at < 0) return fallback;
  return args[at + 1] === undefined || args[at + 1].startsWith("--") ? true : args[at + 1];
};
const root = resolve(option("impl", ".") === true ? "." : option("impl", "."));
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
const summary = (values) => {
  const sorted = Float64Array.from(values).sort();
  return {
    n: sorted.length,
    p50: Number(quantile(sorted, 0.5).toFixed(3)),
    p95: Number(quantile(sorted, 0.95).toFixed(3)),
    p99: Number(quantile(sorted, 0.99).toFixed(3)),
    max: Number(sorted[sorted.length - 1].toFixed(3)),
  };
};
const fileSizes = (dir) => {
  const size = (name) => statSync(join(dir, name), { throwIfNoEntry: false })?.size ?? 0;
  return { db: size("mission.sqlite"), wal: size("mission.sqlite-wal") };
};

// =================================================================================================
// Host process
// =================================================================================================
if (args.includes("--child")) {
  const load = (path) => import(pathToFileURL(join(root, path)).href);
  const { openDatabase } = await load("src/lib/mission/host/db.ts");
  const store = await load("src/lib/mission/host/hardware.ts");
  const legacy = typeof store.ingestHardware !== "function";
  let db;
  let directory;
  let ids;
  let peakRss = 0;
  // Linux splits resident memory into anonymous (heap, allocator) and file-backed (mapped files, which the
  // kernel can reclaim). Reported separately because only the first is a true cost of the feature.
  const split = () => {
    try {
      const text = readFileSync("/proc/self/status", "utf8");
      const kb = (name) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text)?.[1] ?? 0) * 1024;
      return { rssAnon: kb("RssAnon"), rssFile: kb("RssFile"), rssShmem: kb("RssShmem") };
    } catch {
      return { rssAnon: 0, rssFile: 0, rssShmem: 0 };
    }
  };
  const memory = () => {
    const m = process.memoryUsage();
    return { rss: m.rss, heapTotal: m.heapTotal, heapUsed: m.heapUsed, external: m.external, arrayBuffers: m.arrayBuffers, ...split() };
  };
  const ingest = (index, report, at) => {
    if (legacy) {
      db.exec("begin immediate");
      const result = store.acceptHardware(db, directory, ids[index], report, at, at);
      db.exec(result ? "rollback" : "commit");
      return result;
    }
    return store.ingestHardware(db, directory, ids[index], report, at, at).error ?? null;
  };
  const fresh = (text) => ({ ...JSON.parse(text), id: randomUUID() });
  const count = (table, target = db) => Number(target.prepare(`select count(*) as n from ${table}`).get().n);
  const handlers = {
    open({ dir, collectorIds, names, platforms, start }) {
      directory = dir;
      ids = collectorIds;
      db = openDatabase({ dataDir: dir });
      collectorIds.forEach((id, i) =>
        db.prepare("insert into collectors values (?,?,?,?,?,?,?,?,null,null)").run(id, names[i], platforms[i], "", "fixture-" + i, 60, start, "fixture"),
      );
      return true;
    },
    ingest({ items }) {
      const latencies = new Float64Array(items.length);
      const parse = new Float64Array(items.length);
      let rejected = 0;
      let rssTicks = 0;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const t0 = performance.now();
        const report = JSON.parse(item.text); // The host parses the request body it receives.
        const t1 = performance.now();
        const error = ingest(item.c, report, item.at);
        latencies[i] = performance.now() - t1;
        parse[i] = t1 - t0;
        if (error) rejected++;
        if (++rssTicks % 25 === 0) peakRss = Math.max(peakRss, process.memoryUsage.rss());
      }
      return { latencies: Array.from(latencies), parse: Array.from(parse), rejected, cpu: process.cpuUsage() };
    },
    resetBaseline() {
      db.exec("delete from hardware_samples; delete from hardware_hourly;");
      if (!legacy) {
        for (const table of ["hardware_state", "hardware_buckets", "hardware_epochs", "hardware_events"]) db.exec(`delete from ${table}`);
        db.exec("update hardware_meta set raw_count=0,raw_bytes=0,hourly_rows=0");
      }
      peakRss = 0;
      return true;
    },
    gc() {
      for (let i = 0; i < 3; i++) globalThis.gc?.();
      return true;
    },
    mem: () => ({ ...memory(), peakRss: Math.max(peakRss, process.memoryUsage.rss()), cpu: process.cpuUsage() }),
    checkpoint() {
      db.exec("pragma wal_checkpoint(truncate)");
      return fileSizes(directory);
    },
    sizes: () => fileSizes(directory),
    retention({ end }) {
      const out = {
        rawReports: count("hardware_samples"),
        hourlyRows: count("hardware_hourly"),
        oldestHourly: db.prepare("select min(hour) as h from hardware_hourly").get().h,
        newestHourly: db.prepare("select max(hour) as h from hardware_hourly").get().h,
        expectedOldest90d: Math.floor((end - 90 * day) / hour) * hour,
        seriesInNewestHour: Number(db.prepare("select count(*) as n from hardware_hourly where hour=(select max(hour) from hardware_hourly)").get().n),
      };
      if (!legacy) {
        Object.assign(out, {
          buckets: count("hardware_buckets"),
          events: count("hardware_events"),
          epochs: count("hardware_epochs"),
          capCut: Number(db.prepare("select coalesce(max(cap_cut),0) as c from hardware_state").get().c),
          metaMatchesTables:
            JSON.stringify({ ...db.prepare("select raw_count,raw_bytes,hourly_rows from hardware_meta").get() }) ===
            JSON.stringify({
              raw_count: count("hardware_samples"),
              raw_bytes: Number(db.prepare("select coalesce(sum(size),0) as n from hardware_samples").get().n),
              hourly_rows: count("hardware_hourly"),
            }),
        });
      }
      out.retainedDays = out.oldestHourly === null ? 0 : Number(((out.newestHourly - out.oldestHourly) / day).toFixed(2));
      try {
        out.tableBytes = Object.fromEntries(
          db.prepare("select name, sum(pgsize) as bytes from dbstat where name like 'hardware%' group by name").all().map((row) => [row.name, Number(row.bytes)]),
        );
      } catch {
        out.tableBytes = null;
      }
      return out;
    },
    queries({ end }) {
      const queries = {};
      const time = (label, run) => {
        const samples = [];
        let bytes = 0;
        for (let i = 0; i < 25; i++) {
          const tick = performance.now();
          const result = run();
          samples.push(performance.now() - tick);
          bytes = Buffer.byteLength(JSON.stringify(result));
        }
        queries[label] = { ...summary(samples), responseBytes: bytes };
      };
      if (!legacy) {
        for (const range of ["24h", "7d", "90d"]) {
          time(`desktop ${range} cpuUtil@cpu`, () => store.hardwareHistory(db, { collector: ids[0], range, metrics: ["cpuUtil"], resource: "cpu" }, end));
          time(`desktop ${range} all volumes diskFree`, () => store.hardwareHistory(db, { collector: ids[0], range, metrics: ["diskFree"] }, end));
          time(`desktop ${range} gpu (4 metrics)`, () => store.hardwareHistory(db, { collector: ids[0], range, metrics: ["gpuUtil", "gpuTemp", "gpuPower", "vramUsed"] }, end));
          time(`lenovo ${range} ramUsed`, () => store.hardwareHistory(db, { collector: ids[1], range, metrics: ["ramUsed"] }, end));
        }
        time("snapshot overview", () => store.hardwareDevices(db, () => true, end));
      }
      time("snapshot selected desktop", () => store.hardwareDevices(db, () => true, end, ids[0]));
      time("snapshot selected lenovo", () => store.hardwareDevices(db, () => true, end, ids[1]));
      return queries;
    },
    // Copy the database and its uncheckpointed WAL while open, then open the copy as a restarted host.
    recovery({ end, texts }) {
      let at = end;
      for (let i = 0; i < texts.length; i++) {
        if (i % 2 === 0) at += minute;
        ingest(i % 2, fresh(texts[i]), at);
      }
      const crash = mkdtempSync(join(tmpdir(), "mc-hardware-crash-"));
      const walBytes = fileSizes(directory).wal;
      for (const name of ["mission.sqlite", "mission.sqlite-wal"]) if (existsSync(join(directory, name))) copyFileSync(join(directory, name), join(crash, name));
      const tick = performance.now();
      const reopened = openDatabase({ dataDir: crash });
      const out = { openMs: Number((performance.now() - tick).toFixed(1)), walBytesAtCrash: walBytes };
      out.integrity = reopened.prepare("pragma integrity_check").get().integrity_check;
      out.rawAfterRestart = count("hardware_samples", reopened);
      out.metaMatches =
        Number(reopened.prepare("select raw_count from hardware_meta").get().raw_count) === out.rawAfterRestart &&
        Number(reopened.prepare("select raw_bytes from hardware_meta").get().raw_bytes) ===
          Number(reopened.prepare("select coalesce(sum(size),0) as n from hardware_samples").get().n);
      const next = at + minute;
      const first = performance.now();
      out.firstIngest = store.ingestHardware(reopened, crash, ids[0], fresh(texts[0]), next, next);
      out.firstIngestMs = Number((performance.now() - first).toFixed(2));
      const view = store.hardwareHistory(reopened, { collector: ids[0], range: "24h", metrics: ["cpuUtil"], resource: "cpu" }, next + minute);
      out.historyAfterRestart = { series: view.series.length, gaps: view.coverage.gaps.length, restarts: view.coverage.restarts };
      reopened.close();
      rmSync(crash, { recursive: true, force: true });
      return out;
    },
    exhaustion({ end, texts: all }) {
      // One machine only: mixing two machines under one collector id is an identity change, not a full disk.
      const texts = all.filter((_, i) => i % 2 === 0);
      const small = mkdtempSync(join(tmpdir(), "mc-hardware-full-"));
      const other = openDatabase({ dataDir: small });
      other.prepare("insert into collectors values (?,?,?,?,?,?,?,?,null,null)").run(ids[0], "d", "windows", "", "x", 60, 1, "x");
      const limit = 2 * mib;
      let at = end;
      let stored = 0;
      let firstReject = null;
      const lat = [];
      let atRejection = null;
      for (let i = 0; i < 3000; i++) {
        at += minute;
        const tick = performance.now();
        const result = store.ingestHardware(other, small, ids[0], fresh(texts[i % texts.length]), at, at, { logicalBytes: limit });
        lat.push(performance.now() - tick);
        if (result.stored) stored++;
        else if (firstReject === null) {
          firstReject = { attempt: i, error: result.error };
          other.exec("pragma wal_checkpoint(truncate)");
          atRejection = fileSizes(small).db;
        }
      }
      other.exec("pragma wal_checkpoint(truncate)");
      const out = {
        limitBytes: limit,
        storedBeforeRejection: stored,
        firstRejection: firstReject,
        dbBytesAtFirstRejection: atRejection,
        dbBytesAfter3000Attempts: fileSizes(small).db,
        rejectedLatencyMs: summary(lat.slice(-500)),
      };
      // Detail older than 48 hours expires, so the same store accepts again without operator action.
      at += 49 * hour;
      out.recoveryAfter49Hours = store.ingestHardware(other, small, ids[0], fresh(texts[0]), at, at, { logicalBytes: limit });
      out.hostFileGuard = store.ingestHardware(other, small, ids[0], fresh(texts[0]), at + 2 * minute, at + 2 * minute, { hostBytes: 1 });
      other.close();
      rmSync(small, { recursive: true, force: true });
      return out;
    },
    integrity: () => db.prepare("pragma integrity_check").get().integrity_check,
    close() {
      db.close();
      return true;
    },
  };
  process.on("message", (message) => {
    let result;
    try {
      result = handlers[message.cmd](message);
    } catch (error) {
      process.send({ id: message.id, error: String(error?.stack ?? error) });
      return;
    }
    process.send({ id: message.id, result });
  });
  process.send({ ready: true });
} else {
  // ===============================================================================================
  // Orchestrator
  // ===============================================================================================
  const days = Number(option("days", 90));
  const sleepModel = Boolean(option("sleep", false));
  const profile = option("profile", false);
  const legacy = !existsSync(join(root, "src/lib/mission/host/hardware-isolation.test.ts"));
  const directory = mkdtempSync(join(tmpdir(), "mc-hardware-replay-"));
  const templates = JSON.parse(
    execFileSync("python3", ["-c", "import fixture_reports as f, json; print(json.dumps(f.representative()))"], { cwd: resolve("collectors"), encoding: "utf8" }),
  );
  let seed = 20260601;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const statics = new Set(["ramTotal", "diskTotal", "vramTotal", "uptime"]);
  const flags = new Set(["gpuThermalLimit", "gpuPowerLimit"]);
  function makeText(template, boot, run) {
    const readings = template.readings.map((row) => {
      if (row.state !== "measured" || typeof row.value !== "number" || statics.has(row.metric)) return row;
      let value = flags.has(row.metric) ? (random() < 0.02 ? 1 : 0) : row.value * (0.7 + 0.6 * random());
      if (/Util|memoryPressure/.test(row.metric)) value = Math.min(100, value);
      return { ...row, value: Number(value.toFixed(2)) };
    });
    const report = { ...template, id: randomUUID(), boot, run, readings };
    // The draft schema is strict and predates these fields. Strip them so both versions replay one stream.
    if (legacy) for (const key of ["run", "collection", "identities"]) delete report[key];
    return JSON.stringify(report);
  }
  const devices = [
    { name: "desktop", template: templates.desktop, platform: "windows", boot: "a0".repeat(8) },
    { name: "lenovo", template: templates.lenovo, platform: "ubuntu", boot: "c0".repeat(8) },
  ];
  const ids = devices.map((_, i) => `00000000-0000-4000-8000-00000000000${i + 1}`);
  const child = fork(fileURLToPath(import.meta.url), ["--child", ...(option("impl", false) ? ["--impl", root] : [])], {
    execArgv: [
      "--expose-gc",
      ...(option("semi-space", false) ? [`--max-semi-space-size=${option("semi-space", false)}`] : []),
      ...(profile ? ["--cpu-prof", "--cpu-prof-dir", String(profile)] : []),
    ],
    stdio: ["inherit", "inherit", "ignore", "ipc"],
  });
  const pending = new Map();
  let nextId = 1;
  child.on("message", (message) => {
    if (message.ready) return;
    const waiter = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error));
    else waiter.resolve(message.result);
  });
  await new Promise((done) => child.once("message", done));
  const call = (cmd, payload = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      child.send({ id, cmd, ...payload });
    });

  const end = Date.UTC(2026, 5, 1);
  const start = end - days * day;
  await call("open", { dir: directory, collectorIds: ids, names: devices.map((d) => d.name), platforms: devices.map((d) => d.platform), start });
  // Warm-up so the baseline includes JIT, prepared statements and the SQLite page cache.
  let warm = start - 200 * minute;
  const warmItems = [];
  for (let i = 0; i < 100; i++) {
    warm += minute;
    devices.forEach((device, c) => warmItems.push({ c, at: warm, text: makeText(device.template, device.boot, "d0".repeat(8)) }));
  }
  await call("ingest", { items: warmItems });
  await call("resetBaseline");
  await call("gc");
  await new Promise((done) => setTimeout(done, 300));
  const baseline = await call("mem");
  const baselineFiles = await call("sizes");

  const latencies = [];
  const parseTimes = [];
  const first = [];
  const last = [];
  const growth = [];
  const stride = Math.max(1, Math.floor(days / 3));
  let payloadMax = 0;
  let payloadTotal = 0;
  let reports = 0;
  let rejected = 0;
  let walPeak = 0;
  let peakSampled = baseline.rss;
  let items = [];
  const reboot = Math.floor(days / 2);
  // --paced <ms>: wait this long after every batch, which lowers allocation pressure toward production.
  const pace = Number(option("paced", 0)) || 0;
  const batchSize = Number(option("batch", pace ? 20 : 600));
  const wall = performance.now();
  const flush = async (at) => {
    if (!items.length) return;
    const dayIndex = Math.floor((at - start) / day);
    const result = await call("ingest", { items });
    items = [];
    for (let i = 0; i < result.latencies.length; i++) {
      latencies.push(result.latencies[i]);
      parseTimes.push(result.parse[i]);
      if (dayIndex < stride) first.push(result.latencies[i]);
      else if (dayIndex >= days - stride) last.push(result.latencies[i]);
    }
    rejected += result.rejected;
    const sizes = await call("sizes");
    walPeak = Math.max(walPeak, sizes.wal);
    const m = await call("mem");
    peakSampled = Math.max(peakSampled, m.peakRss);
    if ((at - start) % day < 6 * hour) growth.push({ day: dayIndex, dbMiB: Number((sizes.db / mib).toFixed(2)), walMiB: Number((sizes.wal / mib).toFixed(2)), rssMiB: Number((m.rss / mib).toFixed(1)), heapTotalMiB: Number((m.heapTotal / mib).toFixed(1)), heapUsedMiB: Number((m.heapUsed / mib).toFixed(1)) });
  };
  for (let at = start; at < end; at += minute) {
    const dayIndex = Math.floor((at - start) / day);
    const minuteOfDay = Math.floor((at % day) / minute);
    devices.forEach((device, c) => {
      // The laptop is always on. With --sleep the desktop is off from 23:00 to 07:00 and boots each morning.
      if (sleepModel && c === 0 && (minuteOfDay >= 23 * 60 || minuteOfDay < 7 * 60)) return;
      const boot = sleepModel && c === 0 ? (160 + dayIndex).toString(16).padStart(16, "0") : dayIndex >= reboot ? "e1".repeat(8) : device.boot;
      const run = (Math.floor(dayIndex / 7) + 1).toString(16).padStart(16, "d");
      const text = makeText(device.template, boot, run);
      payloadMax = Math.max(payloadMax, text.length);
      payloadTotal += text.length;
      reports++;
      items.push({ c, at, text });
    });
    if (items.length >= batchSize) {
      await flush(at);
      if (pace) await new Promise((done) => setTimeout(done, pace));
    }
  }
  await flush(end - minute);
  const wallSeconds = (performance.now() - wall) / 1000;
  const afterReplay = await call("mem");
  await call("gc");
  await new Promise((done) => setTimeout(done, 500));
  const stabilised = await call("mem");
  const afterCheckpoint = await call("checkpoint");
  const retention = await call("retention", { end });
  const queries = await call("queries", { end });
  const crashTexts = Array.from({ length: 30 }, (_, i) => makeText(devices[i % 2].template, "e1".repeat(8), "f1".repeat(8)));
  const recovery = legacy ? {} : await call("recovery", { end, texts: crashTexts });
  const exhaustion = legacy ? {} : await call("exhaustion", { end, texts: crashTexts });
  const integrity = await call("integrity");
  await call("close");
  child.disconnect();
  await new Promise((done) => child.once("exit", done));
  const cpuSeconds = (stabilised.cpu.user + stabilised.cpu.system) / 1e6 - (baseline.cpu.user + baseline.cpu.system) / 1e6;
  const rowCost = retention.tableBytes?.hardware_hourly && retention.hourlyRows ? Number((retention.tableBytes.hardware_hourly / retention.hourlyRows).toFixed(1)) : null;
  console.log(
    JSON.stringify(
      {
        scenario: { days, sleepModel, implementation: legacy ? "draft (1a6a36b)" : "revised", devices: devices.map((d) => d.name), hostProcess: "isolated child, request bodies parsed in the host" },
        reports: { total: reports, rejected, payloadMaxBytes: payloadMax, payloadMeanBytes: Math.round(payloadTotal / reports), desktopTemplateReadings: templates.desktop.readings.length, lenovoTemplateReadings: templates.lenovo.readings.length },
        ingestMs: summary(latencies),
        parseMs: summary(parseTimes),
        ingestFirstThirdMs: summary(first),
        ingestLastThirdMs: summary(last),
        replayWallSeconds: Number(wallSeconds.toFixed(1)),
        hostCpuSeconds: Number(cpuSeconds.toFixed(2)),
        hostCpuMicrosPerReport: Math.round((cpuSeconds * 1e6) / reports),
        rssMiB: {
          baseline: Number((baseline.rss / mib).toFixed(1)),
          peak: Number((Math.max(peakSampled, afterReplay.peakRss) / mib).toFixed(1)),
          afterReplay: Number((afterReplay.rss / mib).toFixed(1)),
          stabilisedAfterGc: Number((stabilised.rss / mib).toFixed(1)),
          peakIncrease: Number(((Math.max(peakSampled, afterReplay.peakRss) - baseline.rss) / mib).toFixed(1)),
          stabilisedIncrease: Number(((stabilised.rss - baseline.rss) / mib).toFixed(1)),
          heapTotalBaseline: Number((baseline.heapTotal / mib).toFixed(1)),
          heapTotalStabilised: Number((stabilised.heapTotal / mib).toFixed(1)),
          heapUsedBaseline: Number((baseline.heapUsed / mib).toFixed(1)),
          heapUsedStabilised: Number((stabilised.heapUsed / mib).toFixed(1)),
          externalStabilised: Number((stabilised.external / mib).toFixed(1)),
          anonymousBaseline: Number((baseline.rssAnon / mib).toFixed(1)),
          anonymousStabilised: Number((stabilised.rssAnon / mib).toFixed(1)),
          fileBackedBaseline: Number((baseline.rssFile / mib).toFixed(1)),
          fileBackedStabilised: Number((stabilised.rssFile / mib).toFixed(1)),
          anonymousIncrease: Number(((stabilised.rssAnon - baseline.rssAnon) / mib).toFixed(1)),
          fileBackedIncrease: Number(((stabilised.rssFile - baseline.rssFile) / mib).toFixed(1)),
        },
        database: {
          baselineBytes: baselineFiles.db,
          walPeakBytes: walPeak,
          afterCheckpointDbBytes: afterCheckpoint.db,
          afterCheckpointWalBytes: afterCheckpoint.wal,
          hardwareGrowthBytes: afterCheckpoint.db - baselineFiles.db,
          bytesPerRollupRow: rowCost,
          tableBytes: retention.tableBytes,
        },
        growth: growth.filter((_, i) => i % Math.max(1, Math.floor(growth.length / 10)) === 0),
        retention,
        queries,
        recovery,
        exhaustion,
        integrity,
      },
      null,
      2,
    ),
  );
  rmSync(directory, { recursive: true, force: true });
}
