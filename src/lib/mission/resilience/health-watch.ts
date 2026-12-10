/**
 * Health watch: plain rules over readings Mission Control already has (its own data disk, its storage budget, the
 * Lenovo's collector), and the policy that decides when a problem reaches the notifications inbox. No I/O here, and
 * nothing that needs Node: the maintenance report uses these rules in the browser too.
 *
 * Three kinds of answer, kept apart: a problem, a reading that shows no problem, and a reading that could not be taken.
 * Only the second counts towards "resolved", and only once per reading: a stored sample read again is not new
 * evidence. A disk or container that is missing from the list, or whose figures were rejected, leaves its problem open.
 *
 * Flooding is held back four ways: one inbox row per problem (the subject); a problem is posted when it starts, when it
 * gets worse and once a day while it lasts; "resolved" only after CLEAR_AFTER_MS of unbroken clear readings, so a
 * problem that flaps is not announced again; and at most HOURLY_CAP posts an hour, worst first. Anything over the cap is
 * looked at again on the next check.
 */

export type Level = "ok" | "warning" | "critical" | "unknown";
export type HealthSeverity = "warning" | "critical";
export type HealthCondition = { subject: string; severity: HealthSeverity; title: string; message: string };
/** A check that could not be made, with the subject (or subject prefix, ending in a dot) it covers. */
export type Unchecked = { scope: string; reason: string };
/** A reading actually taken for a subject: when it was taken, and the longest gap between readings that still counts
 * as unbroken (a reading per minute here, a report per collector interval from the Lenovo). */
export type Observation = { at: number; maxGap: number };

export type HealthFacts = {
  now: number;
  /** Free space on the disk that holds Mission Control's data. */
  dataDisk: { level: Level; freeBytes: number | null; totalBytes: number | null } | null;
  /** Mission Control's own storage budget (database, WAL and pre-restore copy). */
  storageBudget: "ok" | "warning" | "blocked" | null;
  /** The Lenovo's collector, if one is enrolled. Storage and docker are null when the sample did not carry them. */
  lenovo: {
    lastHeartbeatAt: number | null;
    intervalSec: number;
    /** When the latest stored sample arrived, or null when there is none. */
    sampleAt: number | null;
    storage: { mount: string; usedBytes: number; totalBytes: number }[] | null;
    docker: { name: string; status: string; health: string | null }[] | null;
    /** Entries the sample carried but whose figures were rejected: the mount or name if it was readable, else null. */
    rejected: { disks: (string | null)[]; containers: (string | null)[] };
  } | null;
};

export const DISK_WARN = 0.9;
export const DISK_CRITICAL = 0.97;
/** How long the Lenovo's collector may be silent before it is a problem (three missed reports if that is longer). */
export const SILENT_AFTER_MS = 15 * 60_000;
export const CLEAR_AFTER_MS = 15 * 60_000;
/** Clear readings further apart than this do not count as one unbroken clear spell. */
export const CONTINUITY_MS = 5 * 60_000;
export const REMIND_AFTER_MS = 24 * 3_600_000;
/** A problem that eases and then worsens again is posted again only after this long, unless it is worse than ever. */
export const REESCALATE_AFTER_MS = 3_600_000;
export const HOURLY_CAP = 6;

const gb = (bytes: number) => `${(bytes / 1_000_000_000).toFixed(1)} GB`;

/** FNV-1a, 32 bits, as eight hex digits: a stable short tag for a name, so two names are very unlikely to share a subject. */
function tag(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
const slug = (text: string) => text.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "x";

/** A subject is an inbox identifier: letters, digits, dot, dash and underscore, 80 characters at most. */
export const SUBJECTS = { dataDisk: "health.data-disk", budget: "health.storage-budget", silent: "health.lenovo-silent", disk: "health.lenovo-disk.", container: "health.container." } as const;
export const diskSubject = (mount: string) => `${SUBJECTS.disk}${slug(mount === "/" ? "root" : mount)}.${tag(mount)}`;
export const containerSubject = (name: string) => `${SUBJECTS.container}${slug(name)}.${tag(name)}`;

const silentAfter = (intervalSec: number) => Math.max(SILENT_AFTER_MS, intervalSec * 3 * 1000);

export type HealthCheck = { conditions: HealthCondition[]; unchecked: Unchecked[]; observed: Map<string, Observation> };

/**
 * The problems present now, the checks that could not be made (never problems by themselves), and the subjects that
 * were actually read, with when. Only an observed subject without a problem counts as clear.
 */
export function healthCheck(f: HealthFacts): HealthCheck {
  const out: HealthCondition[] = [];
  const unchecked: Unchecked[] = [];
  const observed = new Map<string, Observation>();
  const local: Observation = { at: f.now, maxGap: CONTINUITY_MS };
  const d = f.dataDisk;
  if (!d || d.level === "unknown") unchecked.push({ scope: SUBJECTS.dataDisk, reason: "Free space on Mission Control's disk could not be read." });
  else observed.set(SUBJECTS.dataDisk, local);
  if (d && (d.level === "warning" || d.level === "critical")) {
    const free = d.freeBytes !== null ? `${gb(d.freeBytes)} free` : "little space left";
    out.push({ subject: SUBJECTS.dataDisk, severity: d.level, title: "Mission Control's disk is filling up", message: `The disk that holds Mission Control's data has ${free}. Backups are refused when space runs short. The Backups page shows the database size.` });
  }
  if (f.storageBudget === null) unchecked.push({ scope: SUBJECTS.budget, reason: "Mission Control's storage budget could not be read." });
  else observed.set(SUBJECTS.budget, local);
  if (f.storageBudget !== null && f.storageBudget !== "ok") {
    const blocked = f.storageBudget === "blocked";
    out.push({
      subject: SUBJECTS.budget,
      severity: blocked ? "critical" : "warning",
      title: blocked ? "Mission Control's storage budget is used up" : "Mission Control's storage budget is nearly used",
      message: blocked ? "Optional records are refused until the database is made smaller. Run Optimise or Vacuum on the Backups page." : "The database is past its warning size. Optimise on the Backups page can reclaim space.",
    });
  }

  const l = f.lenovo;
  if (!l) {
    const reason = "No Lenovo collector is enrolled, so its disks, containers and heartbeat are not checked.";
    unchecked.push({ scope: SUBJECTS.silent, reason }, { scope: SUBJECTS.disk, reason }, { scope: SUBJECTS.container, reason });
    return { conditions: out, unchecked, observed };
  }
  const limit = silentAfter(l.intervalSec);
  // Each heartbeat is one reading of the collector, taken when it arrived.
  const remote = (at: number): Observation => ({ at, maxGap: limit });
  if (l.lastHeartbeatAt === null) unchecked.push({ scope: SUBJECTS.silent, reason: "The Lenovo's collector has never reported." });
  else if (f.now - l.lastHeartbeatAt > limit) {
    // Silence is judged now, not measured when the last heartbeat came, so it is never older than what was posted.
    observed.set(SUBJECTS.silent, remote(f.now));
    const minutes = Math.round((f.now - l.lastHeartbeatAt) / 60_000);
    const since = minutes >= 120 ? `${Math.round(minutes / 60)} hours` : `${minutes} minutes`;
    out.push({ subject: SUBJECTS.silent, severity: "warning", title: "No reading from the Lenovo", message: `The Lenovo's collector has not reported for ${since}. The server may be off, or the collector stopped.` });
  } else {
    // Reporting: each heartbeat is one clear reading, dated when it arrived.
    observed.set(SUBJECTS.silent, remote(Math.min(l.lastHeartbeatAt, f.now)));
  }
  // Disk and container readings count only from a recent sample: an old one is not evidence either way.
  const fresh = l.sampleAt !== null && f.now - l.sampleAt <= limit;
  const sample = remote(l.sampleAt ?? 0);
  if (!fresh || l.storage === null) unchecked.push({ scope: SUBJECTS.disk, reason: fresh ? "The Lenovo's latest sample did not include its disks." : "There is no recent sample from the Lenovo, so its disks are not checked." });
  else {
    for (const mount of l.rejected.disks) {
      unchecked.push({ scope: mount === null ? SUBJECTS.disk : diskSubject(mount), reason: `The Lenovo reported ${mount === null ? "a disk" : `the disk at ${mount}`} with figures that could not be used.` });
    }
    for (const disk of l.storage) {
      observed.set(diskSubject(disk.mount), sample);
      const used = disk.usedBytes / disk.totalBytes;
      if (used < DISK_WARN) continue;
      out.push({
        subject: diskSubject(disk.mount),
        severity: used >= DISK_CRITICAL ? "critical" : "warning",
        title: `${disk.mount === "/" ? "The Lenovo's main disk" : `The Lenovo's disk at ${disk.mount}`} is ${Math.round(used * 100)}% full`.slice(0, 100),
        message: `${gb(disk.totalBytes - disk.usedBytes)} left of ${gb(disk.totalBytes)}. Services on the Lenovo can stop when it fills.`,
      });
    }
  }
  if (!fresh || l.docker === null) unchecked.push({ scope: SUBJECTS.container, reason: fresh ? "Docker was not read in the Lenovo's latest sample." : "There is no recent sample from the Lenovo, so its containers are not checked." });
  else {
    for (const name of l.rejected.containers) {
      unchecked.push({ scope: name === null ? SUBJECTS.container : containerSubject(name), reason: `The Lenovo reported ${name === null ? "a container" : `container ${name}`} without a usable name or status.` });
    }
    for (const c of l.docker) {
      observed.set(containerSubject(c.name), sample);
      const text = `${c.status} ${c.health ?? ""}`.toLowerCase();
      const bad = text.includes("unhealthy") ? "is unhealthy" : text.trim().startsWith("restarting") ? "keeps restarting" : null;
      if (!bad) continue;
      out.push({ subject: containerSubject(c.name), severity: "warning", title: `Container ${c.name} ${bad}`.slice(0, 100), message: `On the Lenovo, Docker reports "${c.status.slice(0, 60)}".` });
    }
  }
  // One condition per subject, the worst if two readings land on the same one.
  const bySubject = new Map<string, HealthCondition>();
  for (const c of out) {
    const seen = bySubject.get(c.subject);
    if (!seen || (seen.severity === "warning" && c.severity === "critical")) bySubject.set(c.subject, c);
  }
  // A subject a rejected entry may cover is not observed, even if another entry with the same name looked fine.
  for (const u of unchecked) for (const subject of [...observed.keys()]) if (covers(u.scope, subject)) observed.delete(subject);
  return { conditions: [...bySubject.values()], unchecked, observed };
}

export const healthConditions = (f: HealthFacts): HealthCondition[] => healthCheck(f).conditions;

/** What the watch remembers about one subject between checks. Rebuilt from the inbox after a restart. */
export type Track = {
  active: boolean;
  /** The severity last seen, and the severity last posted. */
  severity: HealthSeverity;
  postedSeverity: HealthSeverity;
  /** The problem was seen below its posted severity since the last post, so rising again is news (after an hour). */
  easedSincePost: boolean;
  lastPostAt: number;
  /** Start of the current unbroken run of clear readings. */
  clearSince: number | null;
  /** When the latest reading counted (problem or clear) was taken: an older reading arriving late is ignored, so
   * recovery can never be dated from before the last known problem. */
  lastSeenAt: number | null;
  title: string;
};
export type Post = { subject: string; severity: HealthSeverity | "info"; title: string; message: string; kind: "new" | "worse" | "reminder" | "resolved" };

const sevRank = { warning: 1, critical: 2 } as const;
const covers = (scope: string, subject: string) => subject === scope || (scope.endsWith(".") && subject.startsWith(scope));

/** The parts of a track that say what was posted. A post that fails restores these and nothing else. */
export function withPublication(observedTrack: Track, before: Track | undefined): Track | null {
  if (!before) return null;
  return { ...observedTrack, active: before.active, postedSeverity: before.postedSeverity, easedSincePost: before.easedSincePost, lastPostAt: before.lastPostAt, title: before.title };
}

/**
 * Decide what to post on this check and the tracks that follow. What was seen is always remembered; what was posted
 * changes only for posts made, so a post held back by the hourly cap is still due on the next check.
 */
export function decide(tracks: ReadonlyMap<string, Track>, check: Pick<HealthCheck, "conditions" | "observed">, now: number, postedLastHour: number): { posts: Post[]; tracks: Map<string, Track> } {
  const next = new Map(tracks);
  const wanted: { post: Post; apply: () => void }[] = [];
  const present = new Map(check.conditions.map((c) => [c.subject, c]));

  for (const c of present.values()) {
    const t = tracks.get(c.subject);
    const at = check.observed.get(c.subject)?.at ?? now;
    // A problem reading taken before the last reading counted is out of date: it neither reopens nor worsens anything.
    // The same reading again is still used, so a post held back by the cap or a failure is retried.
    if (t && t.lastSeenAt !== null && at < t.lastSeenAt) continue;
    if (!t || !t.active) {
      const seen = Math.max(at, t?.lastSeenAt ?? 0);
      const fresh: Track = { active: true, severity: c.severity, postedSeverity: c.severity, easedSincePost: false, lastPostAt: now, clearSince: null, lastSeenAt: seen, title: c.title };
      wanted.push({ post: { ...c, kind: "new" }, apply: () => next.set(c.subject, fresh) });
      continue;
    }
    // Still there: forget any clear spell, and remember what is seen now.
    const rank = sevRank[c.severity];
    const kept: Track = { ...t, severity: c.severity, easedSincePost: t.easedSincePost || rank < sevRank[t.postedSeverity], clearSince: null, lastSeenAt: Math.max(at, t.lastSeenAt ?? 0) };
    next.set(c.subject, kept);
    const posted: Track = { ...kept, postedSeverity: c.severity, easedSincePost: false, lastPostAt: now, title: c.title };
    // Worse than ever posted: at once. Back up to the posted level after easing: only once an hour has passed.
    const worse = rank > sevRank[t.postedSeverity] || (kept.easedSincePost && rank === sevRank[t.postedSeverity] && now - t.lastPostAt >= REESCALATE_AFTER_MS);
    if (worse) wanted.push({ post: { ...c, kind: "worse" }, apply: () => next.set(c.subject, posted) });
    else if (now - t.lastPostAt >= REMIND_AFTER_MS) wanted.push({ post: { ...c, title: `Still: ${c.title}`.slice(0, 100), kind: "reminder" }, apply: () => next.set(c.subject, posted) });
  }

  for (const [subject, t] of tracks) {
    if (present.has(subject)) continue;
    const obs = check.observed.get(subject);
    if (!t.active) {
      // Resolved: keep its watermark moving with clear readings, so a late problem reading taken earlier stays out.
      if (obs && (t.lastSeenAt === null || obs.at > t.lastSeenAt)) next.set(subject, { ...t, lastSeenAt: obs.at });
      continue;
    }
    let clearing = t;
    if (!obs) {
      // Not read this time (or missing from the list): no evidence either way, and the clear spell is broken.
      clearing = { ...t, clearSince: null };
    } else if (t.lastSeenAt === null || obs.at > t.lastSeenAt) {
      // A new clear reading. One read again, or one taken before the last reading counted, changes nothing.
      const unbroken = t.clearSince !== null && t.lastSeenAt !== null && obs.at - t.lastSeenAt <= obs.maxGap;
      clearing = { ...t, clearSince: unbroken ? t.clearSince : obs.at, lastSeenAt: obs.at };
    }
    next.set(subject, clearing);
    // Recovery is established once the clear spell spans CLEAR_AFTER_MS; until "resolved" is posted it stays due.
    if (!obs || clearing.clearSince === null || clearing.lastSeenAt === null || clearing.lastSeenAt - clearing.clearSince < CLEAR_AFTER_MS) continue;
    wanted.push({
      post: { subject, severity: "info", title: `Resolved: ${t.title}`.slice(0, 100), message: "Readings have shown no problem for 15 minutes.", kind: "resolved" },
      apply: () => next.set(subject, { ...clearing, active: false, easedSincePost: false, lastPostAt: now }),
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

/** After a check that could not run at all: every clear spell is broken, as with any missing reading. */
export function interrupted(tracks: ReadonlyMap<string, Track>): Map<string, Track> {
  return new Map([...tracks].map(([k, t]) => [k, t.active ? { ...t, clearSince: null } : t]));
}

/** Rebuild the tracks from the inbox rows the watch posted before, so a restart does not repeat what was posted. */
export function tracksFromInbox(rows: { subject: string; severity: string; title: string; updated_at: number }[]): Map<string, Track> {
  const tracks = new Map<string, Track>();
  for (const r of rows) {
    const severity: HealthSeverity = r.severity === "critical" ? "critical" : "warning";
    tracks.set(r.subject, {
      active: r.severity !== "info",
      severity,
      postedSeverity: severity,
      easedSincePost: false,
      lastPostAt: r.updated_at,
      clearSince: null,
      // Readings from before the last post are not taken as recovery after a restart.
      lastSeenAt: r.updated_at,
      title: r.title.replace(/^(Resolved|Still): /, ""),
    });
  }
  return tracks;
}
