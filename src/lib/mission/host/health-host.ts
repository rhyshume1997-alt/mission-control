import { statfsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { decide, healthCheck, interrupted, tracksFromInbox, withPublication, type HealthFacts, type Post, type Track } from "../resilience/health-watch.ts";
import { resilienceLimits } from "./resilience-store.ts";

type Notify = (input: { subject: string; severity: Post["severity"]; title: string; message: string; observedAt: number; reopen: boolean }) => boolean;
type Lenovo = NonNullable<HealthFacts["lenovo"]>;

const MAX_BYTES = 2 ** 53 - 1;
const STATUS = /^(up|restarting|paused|exited|created|dead|removing)\b/i;
const HEALTH = /^(healthy|unhealthy|starting|none)$/i;
/** How far ahead of the server's clock a collector's clock may run before its samples are not trusted. */
const CLOCK_SKEW_MS = 5 * 60_000;
const bytes = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_BYTES ? v : null);
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() !== "" ? v.slice(0, max) : null);

/**
 * The collector's sample is JSON it wrote; it was checked when it arrived, but it is checked again here before any
 * figure is used. A disk without a sane size, or a container without a name and status, is left out and listed as
 * rejected (by mount or name when those were readable), so its check counts as not made. Null means the sample did
 * not carry the list at all.
 */
export function sampleLists(payload: unknown): { storage: Lenovo["storage"]; docker: Lenovo["docker"]; rejected: Lenovo["rejected"] } {
  const rejected: Lenovo["rejected"] = { disks: [], containers: [] };
  const p = payload && typeof payload === "object" ? (payload as { storage?: unknown; docker?: unknown }) : {};
  let storage: Lenovo["storage"] = null;
  if (Array.isArray(p.storage)) {
    storage = [];
    for (const d of p.storage.slice(0, 32)) {
      const r = d && typeof d === "object" ? (d as Record<string, unknown>) : {};
      const mount = text(r.mount, 120);
      const used = bytes(r.usedBytes);
      const total = bytes(r.totalBytes);
      if (mount && used !== null && total !== null && total > 0 && used <= total) storage.push({ mount, usedBytes: used, totalBytes: total });
      else rejected.disks.push(mount);
    }
  }
  let docker: Lenovo["docker"] = null;
  if (Array.isArray(p.docker)) {
    docker = [];
    for (const c of p.docker.slice(0, 64)) {
      const r = c && typeof c === "object" ? (c as Record<string, unknown>) : {};
      const name = text(r.name, 200);
      const status = text(r.status, 80);
      // A status must be one Docker prints; a health value, when there is one, must be one Docker knows.
      const health = r.health === null || r.health === undefined || r.health === "" ? null : typeof r.health === "string" && HEALTH.test(r.health) ? r.health : undefined;
      if (name && status && STATUS.test(status) && health !== undefined) docker.push({ name, status, health });
      else rejected.containers.push(name);
    }
  }
  return { storage, docker, rejected };
}

/** Reads the facts the health watch needs. Anything that cannot be read is reported as not read, never as a problem. */
export function readHealthFacts(db: DatabaseSync, dataDir: string, storageBudget: () => HealthFacts["storageBudget"], now: number): HealthFacts {
  let dataDisk: HealthFacts["dataDisk"] = null;
  try {
    const s = statfsSync(dataDir);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    if (Number.isFinite(total) && Number.isFinite(free) && total > 0 && free >= 0) {
      const ratio = free / total;
      dataDisk = { level: ratio < resilienceLimits.freeCritical ? "critical" : ratio < resilienceLimits.freeWarn ? "warning" : "ok", freeBytes: free, totalBytes: total };
    }
  } catch { /* not read */ }

  let budget: HealthFacts["storageBudget"] = null;
  try { budget = storageBudget(); } catch { budget = null; }

  let lenovo: HealthFacts["lenovo"] = null;
  const row = db
    .prepare("select id, interval_sec, last_heartbeat_at from collectors where inventory_id = 'lenovo' and revoked_at is null order by created_at desc limit 1")
    .get() as { id: string; interval_sec: number; last_heartbeat_at: number | null } | undefined;
  if (row) {
    // The newest sample by when it was taken, not when it arrived: a sample that arrives late never replaces a newer one,
    // whatever the watch remembers (so this holds across restarts, and for subjects that have never had a problem).
    // One stamped in the future is never chosen. The collector keeps at most 200 samples, so the sort is cheap.
    const sample = db
      .prepare(
        `select payload, received_at, collected_at from telemetry
         where collector_id = ? and collected_at <= received_at + ? and collected_at <= ?
         order by collected_at desc, received_at desc limit 1`,
      )
      .get(row.id, CLOCK_SKEW_MS, now + CLOCK_SKEW_MS) as { payload: string; received_at: number; collected_at: number } | undefined;
    let lists: Pick<Lenovo, "storage" | "docker" | "rejected"> = { storage: null, docker: null, rejected: { disks: [], containers: [] } };
    const takenAt = sample && Number.isFinite(sample.collected_at) ? Math.min(sample.collected_at, sample.received_at) : null;
    if (sample && takenAt !== null) {
      try { lists = sampleLists(JSON.parse(sample.payload)); } catch { /* an unreadable sample carries nothing */ }
    }
    const interval = Number.isFinite(row.interval_sec) && row.interval_sec > 0 ? row.interval_sec : 30;
    lenovo = { lastHeartbeatAt: row.last_heartbeat_at, intervalSec: interval, sampleAt: takenAt, ...lists };
  }
  return { now, dataDisk, storageBudget: budget, lenovo };
}

/**
 * The watch itself: call tick() on a timer. It posts through notify(). Its memory of what it posted comes from its own
 * inbox rows, and the hourly count from its own events, so a restart neither repeats a post nor resets the cap.
 */
export function createHealthWatch(options: {
  facts: (now: number) => HealthFacts;
  notify: Notify;
  inbox: () => Parameters<typeof tracksFromInbox>[0];
  /** When the watch posted during the last hour (from the event log), read once at start. */
  postedSince: (since: number) => number[];
  clock?: () => number;
  log?: (message: string) => void;
}) {
  const clock = options.clock ?? Date.now;
  const log = options.log ?? ((m: string) => console.error(m));
  let tracks: Map<string, Track> | null = null;
  let postedAt: number[] = [];
  const lastLogged = new Map<"init" | "facts" | "off" | "post", number>();
  const warn = (key: "init" | "facts" | "off" | "post", now: number, message: string) => {
    // At most one line per kind of failure every 30 minutes.
    if (now - (lastLogged.get(key) ?? -Infinity) < 30 * 60_000) return;
    lastLogged.set(key, now);
    log(`[health] ${message}`);
  };
  return {
    tick(): Post[] {
      const now = clock();
      if (tracks === null) {
        // Until the earlier posts can be read, post nothing: otherwise every lasting problem would look new.
        try {
          const restored = tracksFromInbox(options.inbox());
          postedAt = options.postedSince(now - 3_600_000).filter((t) => now - t < 3_600_000).sort((a, b) => a - b);
          tracks = restored;
        } catch (error) {
          warn("init", now, `earlier posts could not be read (${error instanceof Error ? error.constructor.name : "unknown"}); will try again`);
          return [];
        }
      }
      while (postedAt.length && now - postedAt[0]! >= 3_600_000) postedAt.shift();
      let check: ReturnType<typeof healthCheck>;
      try {
        check = healthCheck(options.facts(now));
      } catch (error) {
        warn("facts", now, `the readings could not be taken (${error instanceof Error ? error.constructor.name : "unknown"})`);
        tracks = interrupted(tracks);
        return [];
      }
      const result = decide(tracks, check, now, postedAt.length);
      const sent: Post[] = [];
      for (const post of result.posts) {
        let ok = false;
        try {
          // A new, worse or still-present problem is shown again even if its row was dismissed; "resolved" is not.
          ok = options.notify({ subject: post.subject, severity: post.severity, title: post.title, message: post.message, observedAt: now, reopen: post.kind !== "resolved" });
          if (!ok) warn("off", now, "the notifications inbox is switched off; health notices wait until it is on");
        } catch (error) {
          warn("post", now, `a notice could not be posted (${error instanceof Error ? error.message.slice(0, 80) : "unknown error"})`);
        }
        if (!ok) {
          // Not posted: undo only what says it was posted, so the next check tries again. What was seen stays.
          const rolled = withPublication(result.tracks.get(post.subject)!, tracks.get(post.subject));
          if (rolled) result.tracks.set(post.subject, rolled);
          else result.tracks.delete(post.subject);
          continue;
        }
        postedAt.push(now);
        sent.push(post);
      }
      tracks = result.tracks;
      return sent;
    },
  };
}
