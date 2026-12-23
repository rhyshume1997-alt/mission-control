import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { OfficeSnapshot } from "../characters/office-state.ts";
import { officeState } from "../characters/office-state.ts";
import type { Overview } from "../integrations/overview.ts";
import { buildTabletFeed, type CollectorFacts, type TabletFeed, type TabletFacts } from "../tablet/feed.ts";
import { parseThresholds, type ThresholdConfig } from "../telemetry/thresholds.ts";
import type { NormalizedTelemetry } from "./telemetry.ts";

/**
 * The host side of the tablet feed (GET /api/v1/tablet/feed): gathers facts from the database and hands them to the pure
 * builder in tablet/feed.ts. Read-only. It writes nothing, and the answer is the same for a viewer and an operator.
 *
 * NEW SCOPE NEEDING CHATGPT REVIEW: see docs/COMMAND-CENTRE.md, "Tablet feed scope".
 */
const SAMPLES_PER_COLLECTOR = 200;
const THRESHOLD_FILE = "telemetry-thresholds.json";
const MAX_THRESHOLD_BYTES = 16 * 1024;

export function collectorFacts(db: DatabaseSync): CollectorFacts[] {
  const rows = db.prepare("select id, name, platform, inventory_id, interval_sec, last_heartbeat_at, revoked_at from collectors where revoked_at is null order by created_at asc limit 16").all() as
    { id: string; name: string; platform: string; inventory_id: string; interval_sec: number; last_heartbeat_at: number | null; revoked_at: number | null }[];
  const samples = db.prepare("select collected_at, payload from telemetry where collector_id = ? order by collected_at desc, id desc limit ?");
  return rows.map((row): CollectorFacts => ({
    inventoryId: row.inventory_id, name: row.name, platform: row.platform, intervalSec: row.interval_sec, lastHeartbeatAt: row.last_heartbeat_at, revoked: false,
    samples: (samples.all(row.id, SAMPLES_PER_COLLECTOR) as { collected_at: number; payload: string }[]).flatMap((s) => {
      try {
        const payload = JSON.parse(s.payload) as NormalizedTelemetry | null;
        return payload && typeof payload === "object" ? [{ at: s.collected_at, payload }] : [];
      } catch {
        return [];
      }
    }),
  }));
}

/** Which Sys rules have an open incident. Rule ids only, so no device name, path or evidence can reach the tablet. */
export function openSysRules(db: DatabaseSync): string[] {
  return (db.prepare("select distinct rule_id from sys_incidents where state = 'open' order by rule_id limit 64").all() as { rule_id: string }[]).map((r) => r.rule_id);
}

/** The owner's thresholds file, re-read only when it changes. A missing file is normal; a bad one is reported, never fatal. */
export function createThresholdReader(dataDir: string) {
  const file = join(dataDir, THRESHOLD_FILE);
  let cached: { mtimeMs: number; size: number; config: ThresholdConfig; problems: string[] } | null = null;
  return (): { config: ThresholdConfig; problems: string[] } => {
    try {
      const st = statSync(file);
      if (st.size > MAX_THRESHOLD_BYTES) return { ...parseThresholds(null), problems: ["The thresholds file is too large and was ignored."] };
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached;
      let raw: unknown = null;
      let problems: string[] = [];
      try { raw = JSON.parse(readFileSync(file, "utf8")); } catch { problems = ["The thresholds file is not valid JSON and was ignored."]; }
      const parsed = parseThresholds(raw);
      cached = { mtimeMs: st.mtimeMs, size: st.size, config: parsed.config, problems: [...problems, ...parsed.errors] };
      return cached;
    } catch {
      return { ...parseThresholds(null), problems: [] };
    }
  };
}

export type TabletFeedDeps = {
  db: DatabaseSync;
  dataDir: string;
  clock: () => number;
  simulated: boolean;
  /** The office snapshot, for who is working. Throws or returns null when the agents module is off. */
  snapshot: () => OfficeSnapshot | null;
  overview: () => Promise<Overview | null>;
  fleetEnabled: () => boolean;
};

export function createTabletFeed(deps: TabletFeedDeps) {
  const thresholds = createThresholdReader(deps.dataDir);
  let memo: { at: number; feed: TabletFeed } | null = null;
  return async function feed(): Promise<TabletFeed> {
    const now = deps.clock();
    // One build serves every tablet for a few seconds: polling cannot multiply the work.
    if (memo && now >= memo.at && now - memo.at < 4_000) return memo.feed;
    let snapshot: OfficeSnapshot | null = null;
    try { snapshot = deps.snapshot(); } catch { snapshot = null; }
    let overview: Overview | null = null;
    try { overview = await deps.overview(); } catch { overview = null; }
    const t = thresholds();
    const security = (snapshot as unknown as { windowsSecurity?: TabletFacts["security"] } | null)?.windowsSecurity;
    const monitoring = (snapshot as unknown as { monitoring?: TabletFacts["monitoring"] } | null)?.monitoring;
    const built = buildTabletFeed({
      now, simulated: deps.simulated,
      collectors: deps.fleetEnabled() ? collectorFacts(deps.db) : [],
      thresholds: t.config, thresholdProblems: t.problems,
      security: security ?? ({ source: "windows-security", device: null, status: "not_connected", presence: "not_connected", reason: "Security monitoring is not connected.", lastReportAt: null, lastSuccessfulAt: null, reading: null, attention: [], notRead: [] }),
      monitoring: monitoring ?? ({ source: "uptime-kuma", status: "not_connected", presence: "not_connected", reason: "Monitoring is not connected.", statusPage: null, lastReportAt: null, lastSuccessfulAt: null, counts: null, monitors: [], truncated: false } as unknown as TabletFacts["monitoring"]),
      overview: overview ? { services: overview.services, home: overview.home, approvals: overview.approvals } : null,
      characters: snapshot ? officeState(snapshot) : [],
      sysRules: openSysRules(deps.db),
    });
    memo = { at: now, feed: built };
    return built;
  };
}
export type TabletFeedBuilder = ReturnType<typeof createTabletFeed>;
