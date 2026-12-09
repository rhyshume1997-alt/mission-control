import { statfsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { decide, healthConditions, tracksFromInbox, type HealthFacts, type Post, type Track } from "../resilience/health-watch.ts";
import { resilienceLimits } from "./resilience-store.ts";
import { linkState } from "./telemetry.ts";

type Notify = (input: { subject: string; severity: Post["severity"]; title: string; message: string; observedAt: number; reopen: boolean }) => boolean;

/**
 * Reads the facts the health watch needs. Each part is optional: anything that cannot be read is left out, never
 * turned into a problem.
 */
export function readHealthFacts(db: DatabaseSync, dataDir: string, storageBudget: () => HealthFacts["storageBudget"], now: number): HealthFacts {
  let dataDisk: HealthFacts["dataDisk"] = null;
  try {
    const s = statfsSync(dataDir);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    if (total > 0) {
      const ratio = free / total;
      dataDisk = { level: ratio < resilienceLimits.freeCritical ? "critical" : ratio < resilienceLimits.freeWarn ? "warning" : "ok", freeBytes: free, totalBytes: total };
    }
  } catch { /* unknown: left out */ }

  let budget: HealthFacts["storageBudget"] = null;
  try { budget = storageBudget(); } catch { budget = null; }

  let lenovo: HealthFacts["lenovo"] = null;
  const row = db
    .prepare("select id, interval_sec, last_heartbeat_at from collectors where inventory_id = 'lenovo' and revoked_at is null order by created_at desc limit 1")
    .get() as { id: string; interval_sec: number; last_heartbeat_at: number | null } | undefined;
  if (row) {
    const online = linkState(row.last_heartbeat_at, now, Math.max(15_000, row.interval_sec * 3 * 1000)) === "online";
    let storage: NonNullable<HealthFacts["lenovo"]>["storage"] = null;
    let docker: NonNullable<HealthFacts["lenovo"]>["docker"] = null;
    const sample = db.prepare("select payload from telemetry where collector_id = ? order by received_at desc limit 1").get(row.id) as { payload: string } | undefined;
    if (sample) {
      try {
        const p = JSON.parse(sample.payload) as { storage?: unknown; docker?: unknown };
        if (Array.isArray(p.storage)) storage = p.storage.filter((d): d is { mount: string; usedBytes: number | null; totalBytes: number | null } => !!d && typeof (d as { mount?: unknown }).mount === "string");
        if (Array.isArray(p.docker)) docker = p.docker.filter((c): c is { name: string; status: string; health: string | null } => !!c && typeof (c as { name?: unknown }).name === "string" && typeof (c as { status?: unknown }).status === "string");
      } catch { /* an unreadable sample is left out */ }
    }
    lenovo = { lastHeartbeatAt: row.last_heartbeat_at, online, storage, docker };
  }
  return { now, dataDisk, storageBudget: budget, lenovo };
}

/** The watch itself: call tick() on a timer. It posts through notify() and keeps its own memory between ticks. */
export function createHealthWatch(options: { facts: (now: number) => HealthFacts; notify: Notify; inbox: () => Parameters<typeof tracksFromInbox>[0]; clock?: () => number }) {
  const clock = options.clock ?? Date.now;
  let tracks: Map<string, Track> | null = null;
  const postedAt: number[] = [];
  return {
    tick(): Post[] {
      const now = clock();
      if (tracks === null) {
        try { tracks = tracksFromInbox(options.inbox()); } catch { tracks = new Map(); }
      }
      while (postedAt.length && now - postedAt[0]! >= 3_600_000) postedAt.shift();
      const result = decide(tracks, healthConditions(options.facts(now)), now, postedAt.length);
      const sent: Post[] = [];
      for (const post of result.posts) {
        let ok = false;
        // A new, worse or still-present problem is shown again even if its row was dismissed; "resolved" is not.
        try { ok = options.notify({ subject: post.subject, severity: post.severity, title: post.title, message: post.message, observedAt: now, reopen: post.kind !== "resolved" }); } catch { ok = false; }
        if (!ok) {
          // Not posted (the inbox is off or full): forget this decision so the next tick tries again.
          const before = tracks.get(post.subject);
          if (before) result.tracks.set(post.subject, before);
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
