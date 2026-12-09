/**
 * Health watch: plain rules over readings Mission Control already has (its own data disk, its storage budget, the
 * Lenovo's collector), and the policy that decides when a problem reaches the notifications inbox. No I/O here.
 *
 * Flooding is held back four ways: one inbox row per problem (the subject), a problem is posted when it starts, when
 * it gets worse or once a day while it lasts; a problem must stay clear for CLEAR_AFTER_MS before "resolved" is
 * posted, so a problem that flaps is never announced again; and at most HOURLY_CAP posts an hour, worst first.
 */

export type Level = "ok" | "warning" | "critical" | "unknown";
export type HealthSeverity = "warning" | "critical";
export type HealthCondition = { subject: string; severity: HealthSeverity; title: string; message: string };

export type HealthFacts = {
  now: number;
  /** Free space on the disk that holds Mission Control's data. */
  dataDisk: { level: Level; freeBytes: number | null; totalBytes: number | null } | null;
  /** Mission Control's own storage budget (database, WAL and pre-restore copy). */
  storageBudget: "ok" | "warning" | "blocked" | null;
  /** The Lenovo's collector, if one is enrolled. */
  lenovo: {
    lastHeartbeatAt: number | null;
    online: boolean;
    storage: { mount: string; usedBytes: number | null; totalBytes: number | null }[] | null;
    docker: { name: string; status: string; health: string | null }[] | null;
  } | null;
};

export const DISK_WARN = 0.9;
export const DISK_CRITICAL = 0.97;
/** How long the Lenovo's collector may be silent before it is a problem (the server is meant to be always on). */
export const SILENT_AFTER_MS = 15 * 60_000;
export const CLEAR_AFTER_MS = 15 * 60_000;
export const REMIND_AFTER_MS = 24 * 3_600_000;
export const HOURLY_CAP = 6;

const gb = (bytes: number) => `${(bytes / 1_000_000_000).toFixed(1)} GB`;
/** A subject is an inbox identifier: letters, digits, dot, dash and underscore, 80 characters at most. */
export const subjectOf = (...parts: string[]) =>
  `health.${parts.map((p) => p.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^[._-]+/, "")).join(".")}`.slice(0, 80);

/** Which problems are present now. Only what was actually read counts: a missing reading is never a problem here. */
export function healthConditions(f: HealthFacts): HealthCondition[] {
  const out: HealthCondition[] = [];
  const d = f.dataDisk;
  if (d && (d.level === "warning" || d.level === "critical")) {
    const free = d.freeBytes !== null ? `${gb(d.freeBytes)} free` : "little space left";
    out.push({ subject: subjectOf("data-disk"), severity: d.level, title: "Mission Control's disk is filling up", message: `The disk that holds Mission Control's data has ${free}. Backups are refused when space runs short. The Backups page shows the database size.` });
  }
  if (f.storageBudget === "warning" || f.storageBudget === "blocked") {
    out.push({
      subject: subjectOf("storage-budget"),
      severity: f.storageBudget === "blocked" ? "critical" : "warning",
      title: f.storageBudget === "blocked" ? "Mission Control's storage budget is used up" : "Mission Control's storage budget is nearly used",
      message: f.storageBudget === "blocked" ? "Optional records are refused until the database is made smaller. Run Optimise or Vacuum on the Backups page." : "The database is past its warning size. Optimise on the Backups page can reclaim space.",
    });
  }
  const l = f.lenovo;
  if (l) {
    if (!l.online && l.lastHeartbeatAt !== null && f.now - l.lastHeartbeatAt > SILENT_AFTER_MS) {
      const minutes = Math.round((f.now - l.lastHeartbeatAt) / 60_000);
      const since = minutes >= 120 ? `${Math.round(minutes / 60)} hours` : `${minutes} minutes`;
      out.push({ subject: subjectOf("lenovo-silent"), severity: "warning", title: "No reading from the Lenovo", message: `The Lenovo's collector has not reported for ${since}. The server may be off, or the collector stopped.` });
    }
    if (l.online) {
      for (const disk of l.storage ?? []) {
        if (!disk.totalBytes || disk.usedBytes === null) continue;
        const used = disk.usedBytes / disk.totalBytes;
        if (used < DISK_WARN) continue;
        out.push({
          subject: subjectOf("lenovo-disk", disk.mount === "/" ? "root" : disk.mount),
          severity: used >= DISK_CRITICAL ? "critical" : "warning",
          title: `${disk.mount === "/" ? "The Lenovo's main disk" : `The Lenovo's disk at ${disk.mount}`} is ${Math.round(used * 100)}% full`,
          message: `${gb(disk.totalBytes - disk.usedBytes)} left of ${gb(disk.totalBytes)}. Services on the Lenovo can stop when it fills.`,
        });
      }
      for (const c of l.docker ?? []) {
        const text = `${c.status} ${c.health ?? ""}`.toLowerCase();
        const bad = text.includes("unhealthy") ? "is unhealthy" : text.trim().startsWith("restarting") ? "keeps restarting" : null;
        if (!bad) continue;
        out.push({ subject: subjectOf("container", c.name), severity: "warning", title: `Container ${c.name} ${bad}`, message: `On the Lenovo, Docker reports "${c.status.slice(0, 60)}".` });
      }
    }
  }
  return out;
}

/** What the watch remembers about one subject between ticks. Rebuilt from the inbox after a restart. */
export type Track = { active: boolean; severity: HealthSeverity; lastPostAt: number; clearSince: number | null; title: string };
export type Post = { subject: string; severity: HealthSeverity | "info"; title: string; message: string; kind: "new" | "worse" | "reminder" | "resolved" };

const sevRank = { warning: 1, critical: 2 } as const;

/** Decide what to post this tick and the tracks that follow. Posts over the hourly cap wait for a later tick. */
export function decide(tracks: ReadonlyMap<string, Track>, conditions: HealthCondition[], now: number, postedLastHour: number): { posts: Post[]; tracks: Map<string, Track> } {
  const next = new Map(tracks);
  const wanted: { post: Post; apply: () => void }[] = [];
  const present = new Map(conditions.map((c) => [c.subject, c]));

  for (const c of conditions) {
    const t = tracks.get(c.subject);
    if (!t || !t.active) {
      wanted.push({ post: { ...c, kind: "new" }, apply: () => next.set(c.subject, { active: true, severity: c.severity, lastPostAt: now, clearSince: null, title: c.title }) });
      continue;
    }
    // Still active (perhaps after a short clear that was never announced): forget the clear.
    const kept: Track = { ...t, clearSince: null };
    next.set(c.subject, kept);
    if (sevRank[c.severity] > sevRank[t.severity]) {
      wanted.push({ post: { ...c, kind: "worse" }, apply: () => next.set(c.subject, { ...kept, severity: c.severity, lastPostAt: now, title: c.title }) });
    } else if (now - t.lastPostAt >= REMIND_AFTER_MS) {
      wanted.push({ post: { ...c, title: `Still: ${c.title}`.slice(0, 100), kind: "reminder" }, apply: () => next.set(c.subject, { ...kept, severity: c.severity, lastPostAt: now, title: c.title }) });
    }
  }

  for (const [subject, t] of tracks) {
    if (!t.active || present.has(subject)) continue;
    const since = t.clearSince ?? now;
    if (now - since < CLEAR_AFTER_MS) {
      next.set(subject, { ...t, clearSince: since });
      continue;
    }
    next.set(subject, { ...t, clearSince: since });
    wanted.push({
      post: { subject, severity: "info", title: `Resolved: ${t.title}`.slice(0, 100), message: "This has not been seen for 15 minutes.", kind: "resolved" },
      apply: () => next.set(subject, { ...t, active: false, clearSince: since, lastPostAt: now }),
    });
  }

  const order = (p: Post) => (p.severity === "critical" ? 0 : p.kind === "worse" ? 1 : p.kind === "new" ? 2 : p.kind === "resolved" ? 3 : 4);
  wanted.sort((a, b) => order(a.post) - order(b.post));
  const room = Math.max(0, HOURLY_CAP - postedLastHour);
  const posts: Post[] = [];
  for (const w of wanted.slice(0, room)) {
    w.apply();
    posts.push(w.post);
  }
  return { posts, tracks: next };
}

/** Rebuild the tracks from the inbox rows the watch posted before, so a restart does not post everything again. */
export function tracksFromInbox(rows: { subject: string; severity: string; title: string; updated_at: number }[]): Map<string, Track> {
  const tracks = new Map<string, Track>();
  for (const r of rows) {
    const resolved = r.severity === "info";
    tracks.set(r.subject, {
      active: !resolved,
      severity: r.severity === "critical" ? "critical" : "warning",
      lastPostAt: r.updated_at,
      clearSince: null,
      title: r.title.replace(/^(Resolved|Still): /, ""),
    });
  }
  return tracks;
}
