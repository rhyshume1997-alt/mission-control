import type { DatabaseSync } from "node:sqlite";
import { statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  defaults,
  monitoringKey,
  type MonitoringStop,
  reportSchema,
  settingsSchema,
  speedRequest,
  type Evidence,
  type Settings,
  type Snapshot,
} from "../network/contracts.ts";
import { PlatformError } from "./platform-store.ts";

const day = 86_400_000;
const hourMs = 3_600_000;
export const limits = {
  samples: 20000,
  hourly: 20000,
  speed: 200,
  reports: 20000,
  outages: 1000,
  disk: 256 * 1024 * 1024,
  logical: 32 * 1024 * 1024,
};
type Report = z.infer<typeof reportSchema>;

export function createNetworkStore(db: DatabaseSync, dataDir: string, clock = Date.now) {
  function transaction<T>(work: () => T): T {
    db.exec("begin immediate");
    try {
      const result = work();
      db.exec("commit");
      return result;
    } catch (error) {
      db.exec("rollback");
      throw error;
    }
  }

  function settings(): Settings {
    const row = db.prepare("select settings from network_policy where singleton = 1").get();
    return row ? settingsSchema.parse(JSON.parse(String(row.settings))) : defaults;
  }

  function prune(policy: Settings, now: number) {
    db.prepare("delete from network_samples where at < ? and kind <> 'speed'").run(
      now - policy.detailDays * day,
    );
    db.prepare("delete from network_samples where at < ? and kind = 'speed'").run(
      now - policy.summaryDays * day,
    );
    db.prepare("delete from network_hourly where hour < ?").run(now - policy.summaryDays * day);
    db.prepare("delete from network_reports where received_at < ?").run(now - day);
    db.prepare("delete from network_speed_runs where started < ?").run(now - day);
    db.prepare("delete from network_outages where started < ?").run(now - policy.summaryDays * day);

    db.prepare(
      "delete from network_samples where kind <> 'speed' and rowid in (select rowid from network_samples where kind <> 'speed' order by at desc,rowid desc limit -1 offset ?)",
    ).run(limits.samples);
    db.prepare(
      "delete from network_samples where kind = 'speed' and rowid in (select rowid from network_samples where kind = 'speed' order by at desc,rowid desc limit -1 offset ?)",
    ).run(limits.speed);
    db.prepare(
      "delete from network_hourly where rowid in (select rowid from network_hourly order by hour desc,rowid desc limit -1 offset ?)",
    ).run(limits.hourly);
    db.prepare(
      "delete from network_reports where rowid in (select rowid from network_reports order by received_at desc,rowid desc limit -1 offset ?)",
    ).run(limits.reports);
    db.prepare(
      "delete from network_outages where rowid in (select rowid from network_outages order by started desc,rowid desc limit -1 offset ?)",
    ).run(limits.outages);
  }

  function requireStorage() {
    const bytes = [
      "mission.sqlite",
      "mission.sqlite-wal",
      "mission.sqlite-shm",
      "pre-restore.sqlite",
    ].reduce(
      (sum, name) => sum + (statSync(join(dataDir, name), { throwIfNoEntry: false })?.size ?? 0),
      0,
    );
    const usage = db
      .prepare(
        `select
      (select coalesce(sum(length(cast(payload as blob)) + 192),0) from network_samples) +
      (select count(*) * 256 from network_hourly) +
      (select count(*) * 128 from network_reports) +
      (select count(*) * 192 from network_outages) as bytes`,
      )
      .get();
    if (bytes >= limits.disk || Number(usage?.bytes) + 8192 >= limits.logical) {
      throw new PlatformError(507, "network_storage");
    }
  }

  function evidence(row: Record<string, unknown>): Evidence {
    return {
      ...JSON.parse(String(row.payload)),
      id: String(row.id),
      source: String(row.source),
      at: Number(row.at),
      receivedAt: Number(row.received_at),
    } as Evidence;
  }

  return {
    settings,
    save(next: Settings) {
      return transaction(() => {
        for (const grant of next.grants) {
          if (
            !db
              .prepare("select id from collectors where id = ? and revoked_at is null")
              .get(grant.collector)
          ) {
            throw new PlatformError(400, "invalid_collector");
          }
        }
        db.prepare(
          `insert into network_policy values (1,?)
          on conflict(singleton) do update set settings = excluded.settings`,
        ).run(JSON.stringify(next));
        prune(next, clock());
        return next;
      });
    },
    policy(source: string, live: boolean) {
      const current = settings();
      const targets = current.grants.find((grant) => grant.collector === source)?.targets ?? [];
      return {
        enabled: live && current.enabled && targets.length > 0,
        speedEnabled: live && current.enabled && current.speedEnabled,
        intervalSec: current.intervalSec,
        timeoutMs: current.timeoutMs,
        concurrency: current.concurrency,
        speedTimeoutSec: current.speedTimeoutSec,
        speedBytesPerDirection: current.speedBytesPerDirection,
        speedDailyBytes: current.speedDailyBytes,
        targets,
      };
    },
    reserveSpeed(source: string, attempt: z.infer<typeof speedRequest>, live: boolean) {
      const config = settings();
      const targets = config.grants.find((grant) => grant.collector === source)?.targets;
      if (!live || !config.enabled || !config.speedEnabled)
        throw new PlatformError(404, "speed_disabled");
      if (!targets?.some((item) => item.id === attempt.target && item.kind === "speed")) {
        throw new PlatformError(403, "unapproved_target");
      }
      if (
        attempt.directionBytes !== config.speedBytesPerDirection ||
        attempt.timeoutSec !== config.speedTimeoutSec
      ) {
        throw new PlatformError(409, "speed_policy_changed");
      }
      const now = clock();
      const bytes = attempt.directionBytes * 2;
      return transaction(() => {
        db.prepare("delete from network_speed_runs where started < ?").run(now - day);
        const usage = db
          .prepare(
            `select count(*) as n, coalesce(sum(bytes),0) as bytes,
          max(started) as last, max(expires) as active from network_speed_runs`,
          )
          .get();
        if (
          Number(usage?.active) > now ||
          (usage?.last != null && now - Number(usage.last) < 6 * hourMs) ||
          Number(usage?.n) >= 2 ||
          Number(usage?.bytes) + bytes > config.speedDailyBytes
        ) {
          throw new PlatformError(429, "speed_rate");
        }
        requireStorage();
        const windowMs = (attempt.timeoutSec + 30) * 1000;
        db.prepare(
          "insert into network_speed_runs (id,source,target,started,expires,bytes) values (?,?,?,?,?,?)",
        ).run(attempt.id, source, attempt.target, now, now + windowMs, bytes);
        return { id: attempt.id, windowMs };
      });
    },
    ingest(source: string, report: Report, live: boolean) {
      const config = settings();
      const permitted = config.grants.find((grant) => grant.collector === source)?.targets;
      if (!live || !config.enabled || !permitted?.length)
        throw new PlatformError(404, "collection_disabled");
      const now = clock();
      if (
        report.observedAt > now + 15_000 ||
        report.observedAt < now - Math.max(60_000, config.intervalSec * 3000)
      ) {
        throw new PlatformError(400, "invalid_observation_time");
      }
      const at = Math.min(report.observedAt, now);
      const speed = report.samples.some((row) => row.kind === "speed");
      if (speed && (!config.speedEnabled || report.samples.length !== 1))
        throw new PlatformError(403, "speed_disabled");
      if (
        report.samples.some(
          (row) => !permitted.some((item) => row.target === item.id && row.kind === item.kind),
        )
      ) {
        throw new PlatformError(403, "unapproved_target");
      }
      // Pruning is committed even when an otherwise valid report reaches the soft storage guard.
      transaction(() => prune(config, now));
      return transaction(() => {
        if (
          db
            .prepare("select 1 from network_reports where source = ? and report = ?")
            .get(source, report.id)
        ) {
          return { accepted: false, duplicate: true };
        }
        if (speed) {
          const sample = report.samples[0]!;
          const updated = db
            .prepare(
              `update network_speed_runs set reported=1 where id=? and source=? and target=?
            and reported=0 and expires>=? and bytes=?`,
            )
            .run(report.id, source, sample.target, now, sample.transferredBytes ?? 0);
          if (updated.changes !== 1) throw new PlatformError(409, "speed_ticket");
        } else {
          const last = db
            .prepare(
              "select max(received_at) as at from network_reports where source = ? and speed = 0",
            )
            .get(source);
          if (last?.at != null && now - Number(last.at) < config.intervalSec * 1000 - 1000) {
            throw new PlatformError(429, "network_rate");
          }
        }
        requireStorage();
        db.prepare("insert into network_reports values (?,?,?,?)").run(
          source,
          report.id,
          Number(speed),
          now,
        );
        for (const row of report.samples) {
          const previous = db
            .prepare(
              `select status, at from network_samples where source = ? and target = ? and kind = ?
            order by at desc limit 1`,
            )
            .get(source, row.target, row.kind);
          if (previous && Number(previous.at) >= at)
            throw new PlatformError(409, "obsolete_observation");
          const id = `${source}:${report.id}:${row.target}`;
          db.prepare("insert into network_samples values (?,?,?,?,?,?,?,?)").run(
            id,
            source,
            row.target,
            row.kind,
            row.status,
            at,
            now,
            JSON.stringify(row),
          );
          if (row.kind === "speed") continue;
          if (
            row.kind !== "wifi" &&
            row.kind !== "tailscale" &&
            row.status === "failed" &&
            previous?.status === "failed" &&
            at - Number(previous.at) <= config.intervalSec * 3000
          ) {
            db.prepare("insert or ignore into network_outages values (?,?,?,?,null)").run(
              source,
              row.target,
              row.kind,
              Number(previous.at),
            );
          } else if (row.status === "ok") {
            db.prepare(
              "update network_outages set ended = ? where source = ? and target = ? and kind = ? and ended is null",
            ).run(at, source, row.target, row.kind);
          }
          const hour = Math.floor(at / hourMs) * hourMs;
          db.prepare(
            `insert into network_hourly values (?,?,?,?,?,1,?,?,?,?,?,?,?,?)
            on conflict(source,target,kind,method,hour) do update set samples=samples+1,
            failures=failures+excluded.failures,unavailable=unavailable+excluded.unavailable,
            sent=sent+excluded.sent,received=received+excluded.received,
            lat_sum=lat_sum+excluded.lat_sum,lat_count=lat_count+excluded.lat_count,
            jitter_sum=jitter_sum+excluded.jitter_sum,jitter_pairs=jitter_pairs+excluded.jitter_pairs`,
          ).run(
            source,
            row.target,
            row.kind,
            row.method ?? "unknown",
            hour,
            Number(row.status === "failed"),
            Number(row.status === "unavailable"),
            row.packet?.sent ?? 0,
            row.packet?.received ?? 0,
            row.rttMs ?? 0,
            Number(row.rttMs !== undefined),
            (row.packet?.jitterMs ?? 0) * (row.packet?.pairs ?? 0),
            row.packet?.pairs ?? 0,
          );
        }
        prune(config, now);
        return { accepted: true, duplicate: false };
      });
    },
    snapshot(live: boolean): Snapshot {
      const now = clock();
      const current = settings();
      const detailCut = now - current.detailDays * day,
        summaryCut = now - current.summaryDays * day;
      const latest = db
        .prepare(
          `select * from (
        select *, row_number() over(partition by source,target,kind order by at desc,id desc) as rank
        from network_samples where (kind='speed' and at >= ?) or (kind<>'speed' and at >= ?)
      ) where rank=1 order by at desc,id desc limit 128`,
        )
        .all(summaryCut, detailCut)
        .map(evidence);
      const recent = db
        .prepare(
          `select * from network_samples
        where (kind='speed' and at >= ?) or (kind<>'speed' and at >= ?) order by at desc,id desc limit 100`,
        )
        .all(summaryCut, detailCut)
        .map(evidence);
      // Keep successful device records visible when many newer probes failed or another path is chatty.
      const lastSeen = db
        .prepare(
          `select * from (select *,row_number() over(partition by source,target,kind,
          case when kind='device' then json_extract(payload,'$.method')
               when kind='tailscale' then json_extract(payload,'$.path') end
          order by at desc,id desc) as rank
        from network_samples where status='ok' and ((kind in ('device','tailscale') and at>=?) or (kind='speed' and at>=?)))
        where rank=1 order by at desc limit 384`,
        )
        .all(detailCut, summaryCut)
        .map(evidence);
      const history = db
        .prepare(
          `select source,target,kind,method,hour,samples,failures,unavailable,sent,received,
        lat_sum/nullif(lat_count,0) as rttMs,lat_count as latencyCount,
        jitter_sum/nullif(jitter_pairs,0) as jitterMs,jitter_pairs as jitterPairs
        from network_hourly where hour >= ? and kind in ('internet','device','gateway','dns')
        order by hour desc,source,target,method limit 1536`,
        )
        .all(summaryCut) as Snapshot["history"];
      const outages = db
        .prepare(
          `select source,target,kind,started,ended from network_outages
        where started >= ? order by started desc limit 40`,
        )
        .all(summaryCut) as Snapshot["outages"];
      const dedup = [
        ...new Map([...recent, ...lastSeen].map((row) => [row.id, row])).values(),
      ].sort((a, b) => b.at - a.at);
      const enabled = live && current.enabled;
      const revoked = new Set(
        db
          .prepare("select id from collectors where revoked_at is not null")
          .all()
          .map((row) => row.id),
      );
      const granted = new Set(
        current.grants.flatMap((grant) =>
          grant.targets.map((target) =>
            monitoringKey({ source: grant.collector, target: target.id, kind: target.kind }),
          ),
        ),
      );
      const stopped: Snapshot["stopped"] = {};
      for (const row of [...latest, ...dedup, ...history, ...outages]) {
        const key = monitoringKey(row);
        const reason: MonitoringStop | undefined = revoked.has(row.source)
          ? "collector revoked"
          : !granted.has(key)
            ? "grant removed"
            : !enabled
              ? "collection disabled"
              : row.kind === "speed" && !current.speedEnabled
                ? "speed tests disabled"
                : undefined;
        if (reason) stopped[key] = reason;
      }
      return {
        now,
        stopped,
        staleAfter: current.intervalSec * 3000,
        mode: "actual",
        collection: live && current.enabled ? "enabled" : "disabled",
        latest,
        recent: dedup,
        history,
        outages,
      };
    },
  };
}
