import type { DatabaseSync } from "node:sqlite";
import { statSync } from "node:fs";
import { join } from "node:path";
import {
  hardwareReport,
  type HardwareDevice,
  type HistoryPoint,
  type Observation,
} from "../hardware.ts";

const hour = 3_600_000;
export function acceptHardware(
  db: DatabaseSync,
  directory: string,
  collector: string,
  input: unknown,
  at: number,
  now: number,
) {
  const parsed = hardwareReport.safeParse(input);
  if (!parsed.success) return "invalid_hardware";
  const sample = parsed.data;
  if (at > now + 15_000 || at < now - 300_000) return "hardware_time";
  if (Buffer.byteLength(JSON.stringify(sample)) > 16_384) return "hardware_size";
  if (
    db
      .prepare("select 1 from hardware_samples where collector=? and id=?")
      .get(collector, sample.id)
  )
    return null;
  const latest = db
    .prepare("select at, received from hardware_samples where collector=? order by at desc limit 1")
    .get(collector);
  if (latest && (at <= Number(latest.at) || now - Number(latest.received) < 29_000))
    return "hardware_cadence";
  const bytes = [
    "mission.sqlite",
    "mission.sqlite-wal",
    "mission.sqlite-shm",
    "pre-restore.sqlite",
  ].reduce(
    (total, name) =>
      total + (statSync(join(directory, name), { throwIfNoEntry: false })?.size ?? 0),
    0,
  );
  if (bytes >= 256 * 1024 * 1024) return "hardware_storage";
  db.prepare("delete from hardware_samples where at<?").run(now - 48 * hour);
  db.prepare("delete from hardware_hourly where hour<?").run(now - 90 * 24 * hour);
  const size = db
    .prepare(
      `select (select coalesce(sum(length(cast(payload as blob))+128),0) from hardware_samples)
    + (select count(*)*240 from hardware_hourly) as bytes`,
    )
    .get();
  if (Number(size?.bytes) + 16_384 + sample.readings.length * 240 >= 48 * 1024 * 1024)
    return "hardware_storage";
  db.prepare("insert into hardware_samples values(?,?,?,?,?)").run(
    collector,
    sample.id,
    at,
    now,
    JSON.stringify(sample),
  );
  const bucket = db.prepare(`insert into hardware_hourly values(?,?,?,?,?,?,1,?,?)
    on conflict(collector,resource,metric,source,boot,hour) do update set
    n=n+1,total=total+excluded.total,maximum=max(maximum,excluded.maximum)`);
  for (const row of sample.readings) {
    if (typeof row.value !== "number") continue;
    bucket.run(
      collector,
      row.resource,
      row.metric,
      row.source,
      sample.boot ?? "",
      Math.floor(at / hour) * hour,
      row.value,
      row.value,
    );
  }
  db.exec(`delete from hardware_samples where (collector,id) in (select collector,id from hardware_samples order by at desc,collector,id limit -1 offset 6000);
    delete from hardware_hourly where (collector,resource,metric,source,boot,hour) in (select collector,resource,metric,source,boot,hour from hardware_hourly order by hour desc,collector,resource,metric,source,boot limit -1 offset 60000);`);
  return null;
}

export function hardwareDevices(
  db: DatabaseSync,
  allowed: (id: string) => boolean,
  now: number,
  selected?: string,
): HardwareDevice[] {
  const rows = db
    .prepare("select id,name,revoked_at,interval_sec from collectors order by created_at limit 16")
    .all();
  return rows.map((device) => {
    const id = String(device.id);
    const active = device.revoked_at === null && allowed(id);
    const detail = selected === id;
    const observations: Observation[] = db
      .prepare(
        `select at,received,payload from hardware_samples
      where collector=? and at>=? order by at desc limit ?`,
      )
      .all(id, now - 48 * hour, detail ? 32 : 1)
      .map((row) => ({
        at: Number(row.at),
        received: Number(row.received),
        sample: JSON.parse(String(row.payload)),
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
      history: detail
        ? (db
            .prepare(
              `select hour,resource,metric,source,boot,n,total/n as mean,
        maximum as max from hardware_hourly where collector=? and hour>=? order by hour desc limit 1000`,
            )
            .all(id, now - 90 * 24 * hour) as HistoryPoint[])
        : [],
    };
  });
}
