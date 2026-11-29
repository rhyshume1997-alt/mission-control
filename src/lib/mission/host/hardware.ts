import type { DatabaseSync, StatementSync } from "node:sqlite";
import { statSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";
import { join } from "node:path";
import {
  hardwareReport,
  metrics,
  type Hardware,
  type HardwareDevice,
  type HistoryEvent,
  type HistoryGap,
  type HistoryRange,
  type HistorySeries,
  type HistoryView,
  type Observation,
} from "../hardware.ts";

const hour = 3_600_000;
const day = 24 * hour;

/** Planned caps from the v0.5 specification. Tests and the replay harness may tighten them. */
export type HardwareLimits = {
  rawReports: number;
  hourlyRows: number;
  /** Logical bytes the Hardware tables may account for. */
  logicalBytes: number;
  /** Tracked host files (database, WAL, SHM, pre-restore copy). */
  hostBytes: number;
  reportBytes: number;
  rawRetentionMs: number;
  hourlyRetentionMs: number;
  eventRows: number;
  /** Distinct resources one collector may keep. A collector cannot inflate the shared tables. */
  resourcesPerCollector: number;
  /** New identity epochs one resource may start per 24 hours. */
  epochsPerResourceDay: number;
};
export const defaultHardwareLimits: HardwareLimits = {
  rawReports: 6000,
  // The specification's initial 60,000 cap cannot hold 90 days of hourly summaries for two machines at
  // representative cardinality (about 32 series per hour, 69,120 rows). Measured in scripts/measure-hardware.mjs.
  hourlyRows: 100_000,
  logicalBytes: 48 * 1024 * 1024,
  hostBytes: 256 * 1024 * 1024,
  reportBytes: 16_384,
  rawRetentionMs: 48 * hour,
  hourlyRetentionMs: 90 * day,
  eventRows: 1000,
  resourcesPerCollector: 128,
  epochsPerResourceDay: 8,
};
/** Conservative estimates of stored row cost, used only for the logical guard. */
const rollupRowBytes = 192; // Measured 160 bytes per rollup row including b-tree overhead.
/** Coverage buckets, events, epochs and state are bounded (about 4,320 + 1,000 + 100 rows). */
export const sidecarBytes = 512 * 1024;

export type HardwareError =
  | "invalid_hardware"
  | "hardware_time"
  | "hardware_size"
  | "hardware_cadence"
  | "hardware_storage"
  | "hardware_identity"
  | "hardware_internal";
export type HardwareOutcome = { stored: boolean; duplicate?: boolean; error?: HardwareError };

/** Static capacities are kept as identity epochs, and per-core series only in raw detail. */
const staticMetrics = new Set<string>(["ramTotal", "diskTotal", "vramTotal", "uptime"]);
/** Counters whose first sample after a restart or reset is legitimately unavailable. */
const counterMetrics = new Set<string>(["diskRead", "diskWrite", "paging"]);
const capacityMetric = (resource: string) =>
  resource === "system"
    ? "ramTotal"
    : resource.startsWith("gpu-")
      ? "vramTotal"
      : resource.startsWith("drive-") || resource.startsWith("volume-")
        ? "diskTotal"
        : null;

type Statements = ReturnType<typeof prepare>;
const cache = new WeakMap<DatabaseSync, Statements>();
function statements(db: DatabaseSync): Statements {
  let value = cache.get(db);
  if (!value) cache.set(db, (value = prepare(db)));
  return value;
}
function prepare(db: DatabaseSync) {
  const p = (sql: string): StatementSync => db.prepare(sql);
  return {
    duplicate: p("select 1 as x from hardware_samples where collector=? and id=?"),
    state: p("select at,received,boot,run,cadence from hardware_state where collector=?"),
    putState: p(`insert into hardware_state(collector,at,received,boot,run,cadence) values(?,?,?,?,?,?) on conflict(collector) do update set
      at=excluded.at,received=excluded.received,boot=excluded.boot,run=excluded.run,cadence=excluded.cadence`),
    expired: p("select count(*) as n,coalesce(sum(size),0) as bytes from hardware_samples where collector=? and at<?"),
    dropExpired: p("delete from hardware_samples where collector=? and at<?"),
    oldest: p("select collector,id,size from hardware_samples order by at limit ?"),
    dropOne: p("delete from hardware_samples where collector=? and id=?"),
    insertRaw: p("insert into hardware_samples(collector,id,at,received,payload,size,packed) values(?,?,?,?,'',?,?)"),
    meta: p("select raw_count,raw_bytes,hourly_rows,maintained from hardware_meta where id=1"),
    recentEpochs: p("select count(*) as n from hardware_epochs where collector=? and resource=? and started>=? and epoch>1"),
    addRaw: p("update hardware_meta set raw_count=raw_count+?,raw_bytes=raw_bytes+? where id=1"),
    epochs: p(`select e.resource,e.epoch,e.basis,e.capacity from hardware_epochs e
      where e.collector=? and e.epoch=(select max(epoch) from hardware_epochs
        where collector=e.collector and resource=e.resource)`),
    putEpoch: p("insert into hardware_epochs(collector,resource,epoch,basis,capacity,started,seen) values(?,?,?,?,?,?,?)"),
    seenEpoch: p("update hardware_epochs set seen=? where collector=? and resource=? and epoch=?"),
    expireEpochs: p("delete from hardware_epochs where collector=? and seen>0 and seen<?"),
    updateEpoch: p("update hardware_epochs set capacity=? where collector=? and resource=? and epoch=?"),
    event: p("insert or ignore into hardware_events values(?,?,?,?,?,?)"),
    bucket: p(`insert into hardware_buckets values(?,?,1,?,?,?,?) on conflict(collector,hour) do update set
      samples=samples+1,covered=covered+excluded.covered,gaps=gaps+excluded.gaps,
      restarts=restarts+excluded.restarts,boots=boots+excluded.boots returning samples`),
    roll: p(`insert into hardware_hourly(collector,resource,metric,source,epoch,boot,hour,n,missing,total,minimum,maximum)
      values(?,?,?,?,?,?,?,1,0,?,?,?) on conflict(collector,metric,hour,resource,source,epoch,boot) do update set
      n=n+1,total=total+excluded.total,minimum=min(coalesce(minimum,excluded.minimum),excluded.minimum),
      maximum=max(maximum,excluded.maximum)`),
    miss: p(`insert into hardware_hourly(collector,resource,metric,source,epoch,boot,hour,n,missing,total,minimum,maximum)
      values(?,?,?,?,?,?,?,0,1,0,null,0) on conflict(collector,metric,hour,resource,source,epoch,boot) do update set
      missing=missing+1`),
    maintained: p("update hardware_meta set maintained=?,hourly_rows=(select count(*) from hardware_hourly) where id=1"),
  };
}

function hostBytes(directory: string) {
  return ["mission.sqlite", "mission.sqlite-wal", "mission.sqlite-shm", "pre-restore.sqlite"].reduce(
    (total, name) => total + (statSync(join(directory, name), { throwIfNoEntry: false })?.size ?? 0),
    0,
  );
}

function classify(error: unknown): HardwareError {
  const detail = error as { errcode?: number; message?: string };
  // SQLITE_FULL 13, SQLITE_IOERR 10, SQLITE_NOMEM 7, SQLITE_TOOBIG 18, SQLITE_READONLY 8, SQLITE_CANTOPEN 14.
  return [7, 8, 10, 13, 14, 18].includes(Number(detail?.errcode)) ||
    /full|space|quota|disk|i\/o/i.test(String(detail?.message))
    ? "hardware_storage"
    : "hardware_internal";
}

/**
 * Validate and persist one optional hardware report. This is transactional in its own right (a
 * savepoint) and never throws. A rejection leaves no raw row, no summary and no epoch change, and the
 * caller's legacy writes are unaffected.
 */
export function ingestHardware(
  db: DatabaseSync,
  directory: string,
  collector: string,
  input: unknown,
  at: number,
  now: number,
  overrides: Partial<HardwareLimits> = {},
): HardwareOutcome {
  const limits = { ...defaultHardwareLimits, ...overrides };
  const parsed = hardwareReport.safeParse(input);
  if (!parsed.success) return { stored: false, error: "invalid_hardware" };
  const sample = parsed.data;
  if (at > now + 15_000 || at < now - 300_000) return { stored: false, error: "hardware_time" };
  const payload = JSON.stringify(sample);
  const size = Buffer.byteLength(payload);
  if (size > limits.reportBytes) return { stored: false, error: "hardware_size" };
  try {
    const q = statements(db);
    if (q.duplicate.get(collector, sample.id)) return { stored: false, duplicate: true };
    const previous = q.state.get(collector) as
      | { at: number; received: number; boot: string; run: string; cadence: number }
      | undefined;
    if (previous && (at <= Number(previous.at) || now - Number(previous.received) < 29_000))
      return { stored: false, error: "hardware_cadence" };
    db.exec("savepoint hardware_ingest");
    let result: HardwareOutcome;
    try {
      result = persist(db, q, directory, collector, sample, payload, size, at, now, previous, limits);
    } catch (error) {
      db.exec("rollback to hardware_ingest");
      db.exec("release hardware_ingest");
      return { stored: false, error: classify(error) };
    }
    db.exec("release hardware_ingest");
    return result;
  } catch (error) {
    return { stored: false, error: classify(error) };
  }
}

/** Compatible wrapper: null on success or on a harmless duplicate, otherwise the rejection code. */
export function acceptHardware(
  db: DatabaseSync,
  directory: string,
  collector: string,
  input: unknown,
  at: number,
  now: number,
  overrides: Partial<HardwareLimits> = {},
) {
  return ingestHardware(db, directory, collector, input, at, now, overrides).error ?? null;
}

function persist(
  db: DatabaseSync,
  q: Statements,
  directory: string,
  collector: string,
  sample: Hardware,
  payload: string,
  size: number,
  at: number,
  now: number,
  previous: { at: number; received: number; boot: string; run: string; cadence: number } | undefined,
  limits: HardwareLimits,
): HardwareOutcome {
  // Retention first, so an exhausted store can recover without a successful write.
  const expired = q.expired.get(collector, now - limits.rawRetentionMs) as { n: number; bytes: number };
  if (Number(expired.n)) {
    q.dropExpired.run(collector, now - limits.rawRetentionMs);
    q.addRaw.run(-Number(expired.n), -Number(expired.bytes));
  }
  const meta = q.meta.get() as {
    raw_count: number;
    raw_bytes: number;
    hourly_rows: number;
    maintained: number;
  };
  const packed = deflateSync(Buffer.from(payload), { level: 6 });
  const logical =
    Number(meta.raw_bytes) + Number(meta.hourly_rows) * rollupRowBytes + sidecarBytes;
  if (
    hostBytes(directory) >= limits.hostBytes ||
    logical + packed.length + 128 + sample.readings.length * rollupRowBytes >= limits.logicalBytes
  )
    return { stored: false, error: "hardware_storage" };

  const boot = sample.boot ?? "";
  const run = sample.run ?? "";
  const cadenceMs = (sample.cadenceSec ?? 60) * 1000;
  const bucketHour = Math.floor(at / hour) * hour;
  const delta = previous ? at - Number(previous.at) : 0;
  const gap = previous !== undefined && delta > 2.5 * cadenceMs;
  const bootChanged = previous !== undefined && previous.boot !== boot;
  const runChanged = previous !== undefined && previous.run !== run;
  const covered = previous ? Math.min(delta, cadenceMs) : cadenceMs;

  // Identity and capacity epochs. A resource that changes identity basis or capacity starts a new
  // epoch so that observations of different hardware are never combined in one series.
  // A resource unseen for the whole retention window frees its slot before the bounds are checked.
  q.expireEpochs.run(collector, Math.floor((now - limits.hourlyRetentionMs) / hour) * hour);
  const known = new Map<string, { epoch: number; basis: string; capacity: number | null }>();
  for (const row of q.epochs.all(collector) as any[])
    known.set(String(row.resource), {
      epoch: Number(row.epoch),
      basis: String(row.basis),
      capacity: row.capacity === null ? null : Number(row.capacity),
    });
  const basis = new Map((sample.identities ?? []).map((row) => [row.resource, row.basis as string]));
  const capacities = new Map<string, number>();
  for (const row of sample.readings) {
    if (
      row.state === "measured" &&
      typeof row.value === "number" &&
      capacityMetric(row.resource) === row.metric
    )
      capacities.set(row.resource, row.value);
  }
  // Plan first, validate against the per-collector bounds, then write. A collector that invents
  // resources or churns identities is refused before it can inflate the shared tables.
  type Step = { resource: string; kind: "new" | "bump" | "adopt" | "keep"; epoch: number; basis: string; capacity: number | null; cause?: "identity" | "capacity" };
  const plan: Step[] = [];
  // Per-core series carry no identity or capacity and keep no hourly rollup, so they need no epoch.
  const resources = new Set(
    [...sample.readings.map((row) => row.resource), ...basis.keys()].filter((resource) => !/^cpu-[0-9]/.test(resource)),
  );
  for (const resource of resources) {
    const capacity = capacities.get(resource) ?? null;
    const current = known.get(resource);
    const declared = basis.get(resource) ?? current?.basis ?? "slot";
    if (!current) {
      plan.push({ resource, kind: "new", epoch: 1, basis: declared, capacity });
      continue;
    }
    const capacityChanged = capacity !== null && current.capacity !== null && capacity !== current.capacity;
    const basisChanged = basis.has(resource) && declared !== current.basis;
    if (capacityChanged || basisChanged)
      plan.push({ resource, kind: "bump", epoch: current.epoch + 1, basis: declared, capacity: capacity ?? current.capacity, cause: basisChanged ? "identity" : "capacity" });
    else if (current.capacity === null && capacity !== null)
      plan.push({ resource, kind: "adopt", epoch: current.epoch, basis: current.basis, capacity });
    else plan.push({ resource, kind: "keep", epoch: current.epoch, basis: current.basis, capacity: current.capacity });
  }
  if (known.size + plan.filter((step) => step.kind === "new").length > limits.resourcesPerCollector)
    return { stored: false, error: "hardware_identity" };
  for (const step of plan)
    if (
      step.kind === "bump" &&
      Number((q.recentEpochs.get(collector, step.resource, at - day) as { n: number }).n) >= limits.epochsPerResourceDay
    )
      return { stored: false, error: "hardware_identity" };
  const epochOf = new Map<string, number>();
  for (const step of plan) {
    epochOf.set(step.resource, step.epoch);
    if (step.kind === "new") q.putEpoch.run(collector, step.resource, 1, step.basis, step.capacity, at, at);
    else if (step.kind === "bump") {
      q.putEpoch.run(collector, step.resource, step.epoch, step.basis, step.capacity, at, at);
      q.event.run(collector, at, step.cause!, step.resource, 0, step.epoch);
    } else if (step.kind === "adopt") q.updateEpoch.run(step.capacity, collector, step.resource, step.epoch);
  }

  // Lossless deflate: representative reports shrink 6 to 9 times, which is what lets 48 hours of two
  // devices sit inside the logical storage guard beside 90 days of hourly summaries.
  q.insertRaw.run(collector, sample.id, at, now, packed.length + 128, packed);
  q.addRaw.run(1, packed.length + 128);
  for (const row of sample.readings) {
    if (/^cpu-[0-9]/.test(row.resource) || staticMetrics.has(row.metric)) continue;
    const epoch = epochOf.get(row.resource) ?? 1;
    if (row.state === "measured" && typeof row.value === "number") {
      q.roll.run(collector, row.resource, row.metric, row.source, epoch, boot, bucketHour, row.value, row.value, row.value);
    } else if (counterMetrics.has(row.metric) && row.state !== "unsupported") {
      q.miss.run(collector, row.resource, row.metric, row.source, epoch, boot, bucketHour);
    }
  }
  const bucket = q.bucket.get(
    collector,
    bucketHour,
    covered,
    gap ? 1 : 0,
    runChanged ? 1 : 0,
    bootChanged ? 1 : 0,
  ) as { samples: number };
  if (bootChanged) q.event.run(collector, at, "boot", "", 0, 0);
  if (runChanged) q.event.run(collector, at, "run", "", 0, 0);
  if (gap) q.event.run(collector, Number(previous!.at), "gap", "", at, 0);
  q.putState.run(collector, at, now, boot, run, Math.round(cadenceMs / 1000));

  // Enforce the raw cap with the O(log n) at index.
  const after = q.meta.get() as { raw_count: number };
  if (Number(after.raw_count) > limits.rawReports) {
    let removed = 0;
    let bytes = 0;
    for (const row of q.oldest.all(Number(after.raw_count) - limits.rawReports) as any[]) {
      q.dropOne.run(row.collector, row.id);
      removed++;
      bytes += Number(row.size);
    }
    q.addRaw.run(-removed, -bytes);
  }
  // Hourly work happens once per collector-hour, not on every report.
  if (Number(bucket.samples) === 1) {
    for (const [resource, epoch] of epochOf) q.seenEpoch.run(at, collector, resource, epoch);
    maintain(db, q, now, limits);
  }
  return { stored: true };
}

/** Age and row-cap enforcement for hourly data, whole hours at a time so coverage stays honest. */
function maintain(db: DatabaseSync, q: Statements, now: number, limits: HardwareLimits) {
  const cutoff = Math.floor((now - limits.hourlyRetentionMs) / hour) * hour;
  db.prepare("delete from hardware_hourly where hour<?").run(cutoff);
  db.prepare("delete from hardware_buckets where hour<?").run(cutoff);
  db.prepare("delete from hardware_events where at<?").run(cutoff);
  q.maintained.run(Math.floor(now / hour) * hour);
  let rows = Number((q.meta.get() as { hourly_rows: number }).hourly_rows);
  if (rows > limits.hourlyRows) {
    // Fair eviction: the collector holding the most rows loses its oldest whole hour first, so one
    // collector flooding the shared table can only erase its own history, never another device's.
    const perHour = new Map<string, { hour: number; n: number }[]>();
    for (const row of db
      .prepare("select collector,hour,count(*) as n from hardware_hourly group by collector,hour order by hour")
      .all() as { collector: string; hour: number; n: number }[])
      (perHour.get(String(row.collector)) ?? perHour.set(String(row.collector), []).get(String(row.collector))!).push({ hour: Number(row.hour), n: Number(row.n) });
    const held = new Map([...perHour].map(([id, list]) => [id, list.reduce((total, entry) => total + entry.n, 0)]));
    const cut = new Map<string, number>();
    while (rows > limits.hourlyRows && held.size) {
      const [victim] = [...held].sort((a, b) => b[1] - a[1])[0]!;
      const oldest = perHour.get(victim)!.shift();
      if (!oldest) {
        held.delete(victim);
        continue;
      }
      held.set(victim, held.get(victim)! - oldest.n);
      rows -= oldest.n;
      cut.set(victim, oldest.hour + hour);
    }
    for (const [victim, before] of cut) {
      db.prepare("delete from hardware_hourly where collector=? and hour<?").run(victim, before);
      db.prepare("delete from hardware_buckets where collector=? and hour<?").run(victim, before);
      db.prepare("update hardware_state set cap_cut=max(cap_cut,?) where collector=?").run(before, victim);
    }
    if (cut.size) q.maintained.run(Math.floor(now / hour) * hour);
  }
  // Superseded epochs go once no retained rollup refers to them.
  db.prepare(`delete from hardware_epochs where epoch<(select max(epoch) from hardware_epochs x
      where x.collector=hardware_epochs.collector and x.resource=hardware_epochs.resource)
    and not exists(select 1 from hardware_hourly h where h.collector=hardware_epochs.collector
      and h.resource=hardware_epochs.resource and h.epoch=hardware_epochs.epoch)`).run();
  db.prepare(
    `delete from hardware_events where (collector,at,kind,resource) in
      (select collector,at,kind,resource from hardware_events order by at desc limit -1 offset ?)`,
  ).run(limits.eventRows);
}

export type HistoryQuery = {
  collector: string;
  range: HistoryRange;
  metrics: (keyof typeof metrics)[];
  resource?: string;
  source?: string;
  epoch?: number;
  from?: number;
  to?: number;
};
export const maxSeries = 16;
const rangeSpan: Record<Exclude<HistoryRange, "custom">, number> = {
  "24h": day,
  "7d": 7 * day,
  "90d": 90 * day,
};

/**
 * Bounded history. A query names a device, one or more metrics, an optional resource, source and
 * identity epoch, and a date range. Hourly buckets cover up to eight days. Longer ranges use daily
 * buckets, so a series never returns more than 193 points and a response holds at most 16 series.
 * The range, not a shared row limit, determines how much data is returned.
 */
export function hardwareHistory(
  db: DatabaseSync,
  query: HistoryQuery,
  now: number,
  overrides: Partial<HardwareLimits> = {},
): HistoryView | { error: "invalid_range" } {
  const limits = { ...defaultHardwareLimits, ...overrides };
  let from: number;
  let to: number;
  if (query.range === "custom") {
    from = Number(query.from);
    to = Number(query.to);
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      to <= from ||
      to - from > limits.hourlyRetentionMs + hour ||
      to > now + hour
    )
      return { error: "invalid_range" };
  } else {
    to = now;
    from = now - rangeSpan[query.range];
  }
  from = Math.floor(from / hour) * hour;
  const bucketMs = to - from <= 8 * day ? hour : day;
  const filters = ["collector=?", "hour>=?", "hour<?"];
  const args: (string | number)[] = [query.collector, from, to];
  if (query.resource) {
    filters.push("resource=?");
    args.push(query.resource);
  }
  if (query.source) {
    filters.push("source=?");
    args.push(query.source);
  }
  if (query.epoch !== undefined) {
    filters.push("epoch=?");
    args.push(query.epoch);
  }
  const names = query.metrics.slice(0, 4);
  filters.push(`metric in (${names.map(() => "?").join(",")})`);
  args.push(...names);
  const where = filters.join(" and ");
  const found = db
    .prepare(
      `select resource,metric,source,epoch,boot,sum(missing) as missing,max(hour) as last from hardware_hourly
        where ${where} group by resource,metric,source,epoch,boot order by last desc,resource,metric limit ?`,
    )
    .all(...args, maxSeries + 1) as any[];
  const seriesTruncated = found.length > maxSeries;
  const picked = found.slice(0, maxSeries);
  const key = (row: any) => [row.resource, row.metric, row.source, row.epoch, row.boot].join("\u0000");
  const series = new Map<string, HistorySeries>(
    picked.map((row) => [
      key(row),
      {
        resource: String(row.resource),
        metric: String(row.metric) as keyof typeof metrics,
        source: String(row.source),
        epoch: Number(row.epoch),
        boot: String(row.boot),
        missing: Number(row.missing),
        points: [],
      },
    ]),
  );
  if (picked.length) {
    const rows = db
      .prepare(
        `select resource,metric,source,epoch,boot,(hour/cast(? as integer))*cast(? as integer) as t,sum(n) as n,
          case when sum(n)>0 then sum(total)/sum(n) else 0 end as mean,min(minimum) as min,max(maximum) as max
          from hardware_hourly where ${where} and n>0
          group by resource,metric,source,epoch,boot,t order by resource,metric,source,epoch,boot,t limit ?`,
      )
      .all(bucketMs, bucketMs, ...args, maxSeries * 193) as any[];
    for (const row of rows) {
      series.get(key(row))?.points.push({
        t: Number(row.t),
        n: Number(row.n),
        mean: Number(row.mean),
        min: row.min === null ? null : Number(row.min),
        max: Number(row.max),
      });
    }
  }

  const bounds = db
    .prepare("select min(hour) as first from hardware_buckets where collector=?")
    .get(query.collector) as { first: number | null };
  const retainedFrom = bounds.first === null ? null : Number(bounds.first);
  const totals = db
    .prepare(
      `select coalesce(sum(covered),0) as covered,coalesce(sum(samples),0) as reports,
        coalesce(sum(restarts),0) as restarts,coalesce(sum(boots),0) as boots
        from hardware_buckets where collector=? and hour>=? and hour<?`,
    )
    .get(query.collector, from, to) as any;
  const effectiveFrom = retainedFrom === null ? to : Math.max(from, retainedFrom);
  const expectedMs = Math.max(0, to - effectiveFrom);
  const coveredMs = Math.min(expectedMs, Number(totals.covered));
  const events = (
    db
      .prepare(
        `select at,kind,resource,until,epoch from hardware_events where collector=? and at>=? and at<?
          order by at desc limit 200`,
      )
      .all(query.collector, from, to) as any[]
  ).map(
    (row): HistoryEvent => ({
      at: Number(row.at),
      kind: row.kind,
      resource: String(row.resource),
      until: Number(row.until),
      epoch: Number(row.epoch),
    }),
  );
  const gaps: HistoryGap[] = events
    .filter((row) => row.kind === "gap")
    .slice(0, 50)
    .map((row) => ({ from: row.at, to: row.until, kind: "gap" as const }));
  const state = db
    .prepare("select at,cadence from hardware_state where collector=?")
    .get(query.collector) as { at: number; cadence: number } | undefined;
  if (state && to - Number(state.at) > 2.5 * Number(state.cadence) * 1000 && Number(state.at) >= from)
    gaps.unshift({ from: Number(state.at), to, kind: "silent" });
  const cut = Number(
    (
      db.prepare("select cap_cut from hardware_state where collector=?").get(query.collector) as
        | { cap_cut: number }
        | undefined
    )?.cap_cut ?? 0,
  );
  return {
    range: query.range,
    from,
    to,
    bucketMs,
    retainedFrom,
    retention: {
      days: Math.round(limits.hourlyRetentionMs / day),
      rowCap: cut > 0 && cut > now - limits.hourlyRetentionMs && (retainedFrom === null || retainedFrom <= cut),
    },
    coverage: {
      expectedMs,
      coveredMs,
      ratio: expectedMs > 0 ? coveredMs / expectedMs : null,
      reports: Number(totals.reports),
      restarts: Number(totals.restarts),
      bootChanges: Number(totals.boots),
      gaps,
    },
    seriesTruncated,
    series: [...series.values()],
    events,
  };
}

const headline: (keyof typeof metrics)[] = ["cpuUtil", "ramUsed", "memoryPressure"];

export function hardwareDevices(
  db: DatabaseSync,
  allowed: (id: string) => boolean,
  now: number,
  selected?: string,
  overrides: Partial<HardwareLimits> = {},
): HardwareDevice[] {
  const rows = db
    .prepare("select id,name,revoked_at,interval_sec from collectors order by created_at limit 16")
    .all();
  const limits = { ...defaultHardwareLimits, ...overrides };
  return rows.map((device) => {
    const id = String(device.id);
    const active = device.revoked_at === null && allowed(id);
    const detail = selected === id;
    const observations: Observation[] = db
      .prepare(
        `select at,received,payload,packed from hardware_samples
      where collector=? and at>=? order by at desc limit ?`,
      )
      .all(id, now - limits.rawRetentionMs, detail ? 32 : 1)
      .map((row) => ({
        at: Number(row.at),
        received: Number(row.received),
        sample: JSON.parse(
          row.packed
            ? inflateSync(row.packed as Uint8Array, { maxOutputLength: 65_536 }).toString("utf8")
            : String(row.payload),
        ),
      }));
    const latest = observations[0] ?? null;
    const comparison = (entry: Observation, detailed: boolean): Observation => ({
      ...entry,
      sample: {
        ...entry.sample,
        readings: entry.sample.readings.filter((row) =>
          detailed
            ? row.metric === "cpuUtil" && row.resource === "cpu"
            : ["ramAvailable", "ramTotal", "vramTotal", "vramUsed"].includes(row.metric),
        ),
      },
    });
    let history: HistoryView | null = null;
    if (detail) {
      const view = hardwareHistory(db, { collector: id, range: "7d", metrics: headline, resource: undefined }, now, overrides);
      history = "error" in view ? null : view;
    }
    return {
      id,
      label: String(device.name),
      state: !active
        ? "disabled"
        : !latest
          ? "no_data"
          : now - latest.at >
              Math.max(180_000, (latest.sample.cadenceSec ?? Number(device.interval_sec)) * 3000)
            ? "stale"
            : "current",
      latest: latest && !detail ? comparison(latest, false) : latest,
      recent: detail ? observations.map((entry) => comparison(entry, true)) : [],
      history,
    };
  });
}
