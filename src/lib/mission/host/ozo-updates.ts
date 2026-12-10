import type { DatabaseSync } from "node:sqlite";
import { writeAudit, type SessionUser } from "./auth.ts";
import { composeBriefing } from "../agents/briefing.ts";
import { relayLabel, type RelayTool } from "../workspace/relay.ts";
import type { ChainView } from "./workspace-executions.ts";
import {
  DEFAULT_BRIEFING_TIME, DEFAULT_BRIEFING_ZONE, STILL_RUNNING_MS, briefingDue, briefingText, currentStep, jobOutcome, nextBriefingLabel, outcomeLine,
  ozoBriefingInput, ozoHeadline, parseBriefingTime, stillRunningLine, validZone, waitingLine,
  type ApprovalRecord, type BriefingRecords, type HopRecord, type IncidentRecord, type JobFacts, type JobRecord, type Line, type ReviewRecord, type ServiceRecord, type StoredBriefing,
} from "../ozo/updates.ts";

/**
 * Progress updates and the morning briefing for Ozo's relay and hop jobs. Everything is read from records the host already
 * keeps (executions, their chains, hop proposals, agent approvals, Sys incidents, the Uptime Kuma report) and turned into
 * text by templates. There is no model, and no write to any of those records: the only writes are this module's own
 * ledger, the stored briefing, and the inbox items.
 *
 * It runs from the host's timer, the same pattern as Sys's evaluation. Each state change is posted once: a ledger row is
 * claimed before the inbox item is posted and released if posting fails, so a retry cannot double-post and a failure does
 * not lose the update.
 */
type Row = Record<string, unknown>;
const DAY = 86_400_000;
const WEEK = 7 * DAY;

export class OzoUpdatesRefused extends Error {}

export type OzoUpdatesDeps = {
  clock: () => number;
  chain: (rootTaskId: string) => ChainView | null;
  /** Post one inbox item. Returns false when nothing was posted (the inbox is switched off); throws when posting failed. */
  post: (n: { subject: string; severity: "info" | "warning"; title: string; message: string; observedAt: number }) => boolean;
  /** Live Sys incidents, or null when Sys has never evaluated. */
  incidents: () => IncidentRecord[] | null;
  services: () => ServiceRecord | null;
};

export type BriefingSettings = { time: string; timezone: string; enabled: boolean };

export function createOzoUpdates(db: DatabaseSync, deps: OzoUpdatesDeps) {
  const { clock } = deps;
  const labelOf = (tool: string) => relayLabel[tool as RelayTool] ?? tool;

  // ---- Settings ----
  const readSettings = (): BriefingSettings & { baselineAt: number | null } => {
    const r = db.prepare("select * from ozo_briefing_settings where id = 1").get() as Row | undefined;
    return r
      ? { time: String(r.time), timezone: String(r.timezone), enabled: Number(r.enabled) === 1, baselineAt: r.baseline_at === null ? null : Number(r.baseline_at) }
      : { time: DEFAULT_BRIEFING_TIME, timezone: DEFAULT_BRIEFING_ZONE, enabled: true, baselineAt: null };
  };
  /** The moment updates started being watched. Older finished jobs are never announced after the fact. */
  const baseline = (): number => {
    const s = readSettings();
    if (s.baselineAt !== null) return s.baselineAt;
    const now = clock();
    db.prepare("insert into ozo_briefing_settings (id, time, timezone, enabled, baseline_at, updated_at) values (1, ?, ?, ?, ?, ?) on conflict(id) do update set baseline_at = excluded.baseline_at")
      .run(s.time, s.timezone, Number(s.enabled), now, now);
    return now;
  };

  // ---- Where a job belongs: its conversation's project, else the repository's project ----
  const jobRows = (where: string, ...args: (string | number)[]): Row[] => db.prepare(
    `select e.id, e.chat_id, e.root_task_id, e.project as exec_project, e.author, e.state, e.created_at, e.updated_at, p.name as project_name
     from ws_executions e left join ws_chats c on c.id = e.chat_id left join ws_projects p on p.id = c.project_id where ${where} order by e.updated_at asc, e.id asc`,
  ).all(...args) as Row[];
  const projectOf = (r: Row) => (r.project_name ? String(r.project_name) : String(r.exec_project) === "general" ? "General" : String(r.exec_project));
  const factsOf = (r: Row, view: ChainView | null): JobFacts => ({
    executionId: String(r.id), chatId: String(r.chat_id), toolLabel: labelOf(String(r.author)), project: projectOf(r), state: String(r.state) as JobFacts["state"],
    createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), review: view ? { state: view.review.state, note: view.review.note } : null, steps: view?.steps.map((s) => ({ state: s.state })) ?? [],
  });

  // ---- Posting once ----
  /** Claim the subject, post, and release the claim if the post did not happen. Returns whether an item was posted. */
  const postOnce = (subject: string, kind: string, link: string | null, at: number, line: Line): boolean => {
    const claimed = db.prepare("insert or ignore into ozo_notices (subject, kind, link, at, posted_at) values (?, ?, ?, ?, ?)").run(subject, kind, link, at, clock());
    if (Number(claimed.changes) !== 1) return false;
    try {
      if (deps.post({ subject, severity: line.severity, title: line.title, message: line.message, observedAt: at })) return true;
    } catch { /* released below, so the next pass tries again */ }
    db.prepare("delete from ozo_notices where subject = ?").run(subject);
    return false;
  };

  /** One pass over the records. Safe to call as often as you like: a state already posted is never posted again. */
  function sync(): number {
    const now = clock();
    const since = Math.max(baseline(), now - DAY);
    let posted = 0;

    // A job that finished, failed or needs the owner's decision.
    for (const r of jobRows("e.state = 'delivered' and e.updated_at >= ?", since)) {
      const subject = `ozo-done-${String(r.id)}`;
      if (db.prepare("select 1 from ozo_notices where subject = ?").get(subject)) continue;
      const facts = factsOf(r, deps.chain(String(r.root_task_id)));
      const outcome = jobOutcome(facts);
      if (!outcome) continue;
      if (postOnce(subject, outcome, `/c/${facts.chatId}`, facts.updatedAt, outcomeLine(outcome, facts))) posted++;
    }

    // A job that has run longer than ten minutes: said once, never repeated.
    for (const r of jobRows("e.state = 'running' and e.created_at <= ?", now - STILL_RUNNING_MS)) {
      const subject = `ozo-long-${String(r.id)}`;
      if (db.prepare("select 1 from ozo_notices where subject = ?").get(subject)) continue;
      const facts = factsOf(r, deps.chain(String(r.root_task_id)));
      if (postOnce(subject, "still_running", `/c/${facts.chatId}`, now, stillRunningLine(facts, currentStep(facts.steps), now))) posted++;
    }

    // An Ozo proposal waiting for the owner.
    for (const h of pendingHops()) {
      if (postOnce(`ozo-waiting-${h.id}`, "waiting", `/c/${h.chatId}`, h.at, waitingLine(h))) posted++;
    }
    return posted;
  }

  const pendingHops = (): HopRecord[] =>
    (db.prepare(
      `select h.id, h.chat_id, h.to_tool, h.created_at, e.author as from_tool, e.project as exec_project, p.name as project_name
       from ws_hops h left join ws_executions e on e.id = h.source_execution left join ws_chats c on c.id = h.chat_id left join ws_projects p on p.id = c.project_id
       where h.state = 'proposed' order by h.created_at asc, h.id asc`,
    ).all() as Row[]).map((r) => ({
      id: String(r.id), chatId: String(r.chat_id), fromLabel: r.from_tool ? labelOf(String(r.from_tool)) : "the tool", toLabel: labelOf(String(r.to_tool)),
      project: r.project_name ? String(r.project_name) : String(r.exec_project ?? "general") === "general" ? "General" : String(r.exec_project), at: Number(r.created_at),
    }));

  // ---- The briefing ----
  /** The records the briefing is built from, read once. A source that cannot be read is null, never a guess. */
  function collect(since: number, now: number): BriefingRecords {
    const jobs: JobRecord[] = [];
    for (const r of jobRows("e.state = 'delivered' and e.updated_at >= ? and e.updated_at <= ?", since, now)) {
      const facts = factsOf(r, deps.chain(String(r.root_task_id)));
      const outcome = jobOutcome(facts);
      if (outcome) jobs.push({ executionId: facts.executionId, chatId: facts.chatId, toolLabel: facts.toolLabel, project: facts.project, outcome, at: facts.updatedAt });
    }
    // Agent approvals and reviews are read straight from the agents host's own tables. A review that belongs to a
    // conversation's job is already counted under that job.
    const approvals: ApprovalRecord[] = (db.prepare("select id, action, created_at from agent_approvals where state = 'pending' and expires_at > ? order by created_at asc, id asc").all(now) as Row[])
      .map((r) => ({ id: String(r.id), action: String(r.action), at: Number(r.created_at) }));
    const reviews: ReviewRecord[] = (db.prepare("select id, updated_at from agent_reviews where state = 'awaiting_owner' and root_task_id not in (select root_task_id from ws_executions) order by updated_at asc, id asc").all() as Row[])
      .map((r) => ({ id: String(r.id), at: Number(r.updated_at) }));
    return {
      jobs,
      hops: pendingHops(),
      approvals,
      reviews,
      incidents: deps.incidents(),
      services: deps.services(),
    };
  }

  const storedFrom = (r: Row): { day: string; generatedAt: number; since: number; text: string } & StoredBriefing => {
    const body = JSON.parse(String(r.body)) as Pick<StoredBriefing, "zone" | "briefing" | "headline">;
    return { day: String(r.day), generatedAt: Number(r.generated_at), since: Number(r.since), text: String(r.text), ...body };
  };
  const lastDay = (): string | null => (db.prepare("select day from ozo_briefings order by day desc limit 1").get() as Row | undefined)?.day as string | undefined ?? null;

  /** Build and store the briefing for a local day, and post "Your morning briefing is ready". Once per day. */
  function generate(day: string, zone: string): StoredBriefing | null {
    const now = clock();
    const previous = db.prepare("select generated_at from ozo_briefings order by generated_at desc limit 1").get() as Row | undefined;
    const sinceRaw = previous ? Number(previous.generated_at) : now - DAY;
    const since = Math.max(sinceRaw, now - WEEK);
    sync();
    const records = collect(since, now);
    const briefing = composeBriefing(ozoBriefingInput(records, now, zone), now);
    const headline = ozoHeadline(briefing);
    const text = briefingText(briefing, { since: previous ? sinceRaw : null, zone });
    const body = JSON.stringify({ zone, briefing, headline });
    const stored = db.prepare("insert or ignore into ozo_briefings (day, generated_at, since, body, text) values (?, ?, ?, ?, ?)").run(day, now, since, body, text);
    if (Number(stored.changes) !== 1) return null;
    postOnce(`ozo-briefing-${day}`, "briefing", "/", now, { severity: "info", title: "Your morning briefing is ready", message: `Your morning briefing is ready: ${headline}` });
    return { day, generatedAt: now, since, zone, briefing, headline };
  }

  /** Make today's briefing if it is time and there is not one yet. */
  function maybeBriefing(): StoredBriefing | null {
    const s = readSettings();
    if (!s.enabled) return null;
    const due = briefingDue(clock(), s.time, s.timezone, lastDay());
    return due.due ? generate(due.day, s.timezone) : null;
  }

  return {
    /** The host's timer calls this. It never throws: the next pass retries. */
    tick(): void {
      try { sync(); } catch (error) { console.error(`[ozo-updates] update pass failed: ${error instanceof Error ? error.constructor.name : "unknown"}`); }
      try { maybeBriefing(); } catch (error) { console.error(`[ozo-updates] briefing failed: ${error instanceof Error ? error.constructor.name : "unknown"}`); }
    },
    sync,
    maybeBriefing,
    /** Read only: the newest stored briefing. Reading never generates one. */
    latest(): ReturnType<typeof storedFrom> | null {
      const r = db.prepare("select * from ozo_briefings order by day desc limit 1").get() as Row | undefined;
      return r ? storedFrom(r) : null;
    },
    settings(): BriefingSettings & { next: string } {
      const s = readSettings();
      return { time: s.time, timezone: s.timezone, enabled: s.enabled, next: s.enabled ? nextBriefingLabel(clock(), s.time, s.timezone, lastDay()) : "switched off" };
    },
    /** Only the owner chooses when the briefing is made. A viewer or preview session cannot. */
    setSettings(user: SessionUser, input: { time: string; timezone?: string; enabled: boolean }): BriefingSettings {
      if (user.role !== "operator" || user.preview) throw new OzoUpdatesRefused("Only the owner can change the briefing time.");
      if (parseBriefingTime(input.time) === null) throw new OzoUpdatesRefused("Give the time as hours and minutes, for example 07:30.");
      const zone = input.timezone ?? readSettings().timezone;
      if (!validZone(zone)) throw new OzoUpdatesRefused("That time zone is not recognised.");
      const t = clock();
      db.prepare("insert into ozo_briefing_settings (id, time, timezone, enabled, baseline_at, updated_at) values (1, ?, ?, ?, null, ?) on conflict(id) do update set time = excluded.time, timezone = excluded.timezone, enabled = excluded.enabled, updated_at = excluded.updated_at")
        .run(input.time, zone, Number(input.enabled), t);
      writeAudit(db, user.email, "Briefing settings", `${input.enabled ? "on" : "off"} at ${input.time} ${zone}`);
      return { time: input.time, timezone: zone, enabled: input.enabled };
    },
  };
}
export type OzoUpdates = ReturnType<typeof createOzoUpdates>;
