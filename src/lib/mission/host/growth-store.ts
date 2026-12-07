import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { writeAudit, type SessionUser } from "./auth.ts";
import { newToken } from "./crypto.ts";
import { auditSummary, type AuditSummary } from "../growth/audit-summary.ts";
import { checkAuditUrl } from "../growth/audit-url.ts";
import { enquiryStatuses, isSyntheticEmail, validFollowUpDate, type EnquiryStatus, type IntakeLead } from "../growth/enquiry.ts";

/**
 * Digital Growth Studio store. Rules that hold for every function here:
 * - every read and write names its business workspace, and a row from another workspace is reported as not found;
 * - enquiry text (names, emails, messages) is never passed to writeAudit or any log: audit details carry ids and counts only;
 * - nothing here contacts anything: it stores what the owner or an enrolled credential sends.
 */
export const growthLimits = {
  enquiriesPerWorkspace: 5000,
  clientsPerWorkspace: 200,
  sitesPerWorkspace: 100,
  auditsKeptPerSite: 60,
  researchPerHour: 10,
  queuedPerWorkspace: 5,
  credentialsPerWorkspace: 6,
  intakePerMinute: 60,
  runnerPerMinute: 30,
  auditRunMs: 6 * 60_000,
};

export class GrowthError extends Error {
  readonly status: number;
  constructor(status: number, code: string) { super(code); this.status = status; }
}
const fail = (status: number, code: string): never => { throw new GrowthError(status, code); };

export type CredentialKind = "enquiry_intake" | "audit_runner";
export type CredentialAuth = { id: string; workspaceId: string; kind: CredentialKind };

const hashSecret = (salt: string, secret: string) => createHash("sha256").update(`${salt}:${secret}`).digest("hex");
const sameHex = (a: string, b: string) => { const x = Buffer.from(a, "hex"); const y = Buffer.from(b, "hex"); return x.length === y.length && x.length > 0 && timingSafeEqual(x, y); };
const json = (s: unknown): string => JSON.stringify(s);
const parse = <T>(s: unknown, fallback: T): T => { try { return JSON.parse(String(s)) as T; } catch { return fallback; } };

export function createGrowthStore(db: DatabaseSync, clock: () => number = Date.now) {
  const rate = new Map<string, { at: number; n: number }>();
  const allow = (key: string, perMinute: number) => {
    const now = clock();
    const r = rate.get(key);
    if (!r || now - r.at >= 60_000) { rate.set(key, { at: now, n: 1 }); return true; }
    if (r.n >= perMinute) return false;
    r.n += 1;
    return true;
  };
  const workspaceExists = (ws: string) => db.prepare("select 1 from business_workspaces where id = ? and archived = 0").get(ws) !== undefined;
  const needWorkspace = (ws: string) => { if (!workspaceExists(ws)) fail(404, "not_found"); };

  const enquiryRow = (r: Record<string, unknown>) => ({
    id: String(r.id), leadId: String(r.lead_id), ref: String(r.ref), name: String(r.name), email: String(r.email), business: String(r.business),
    website: String(r.website), message: String(r.message), budgetBand: String(r.budget_band), serviceInterest: String(r.service_interest),
    urgency: String(r.urgency), fitScore: Number(r.fit_score), fitBand: String(r.fit_band), fitReasons: parse<string[]>(r.fit_reasons, []), warnings: parse<string[]>(r.warnings, []),
    synthetic: r.synthetic === 1, status: String(r.status) as EnquiryStatus, followUpOn: r.follow_up_on === null ? null : String(r.follow_up_on),
    clientId: r.client_id === null ? null : String(r.client_id), notes: String(r.notes), receivedAt: Number(r.received_at), updatedAt: Number(r.updated_at), updatedBy: String(r.updated_by),
  });
  const clientRow = (r: Record<string, unknown>) => ({ id: String(r.id), name: String(r.name), website: String(r.website), notes: String(r.notes), createdAt: Number(r.created_at), archived: r.archived === 1 });
  const siteRow = (r: Record<string, unknown>) => ({ id: String(r.id), clientId: r.client_id === null ? null : String(r.client_id), label: String(r.label), url: String(r.url), kumaMonitor: String(r.kuma_monitor), createdAt: Number(r.created_at), archived: r.archived === 1 });
  const auditRow = (r: Record<string, unknown>) => ({
    id: String(r.id), siteId: String(r.site_id), url: String(r.url), state: String(r.state), requestedAt: Number(r.requested_at), requestedBy: String(r.requested_by),
    claimedAt: r.claimed_at === null ? null : Number(r.claimed_at), finishedAt: r.finished_at === null ? null : Number(r.finished_at),
    summary: r.summary === null ? null : parse<AuditSummary | null>(r.summary, null), failure: r.failure === null ? null : String(r.failure),
  });

  /** Audits left running past their allowance are failed, so a crashed runner never blocks the queue. */
  const sweepAudits = () => {
    const now = clock();
    db.prepare("update growth_audits set state = 'failed', finished_at = ?, failure = 'The runner did not report back in time.' where state = 'running' and claimed_at < ?").run(now, now - growthLimits.auditRunMs);
  };

  return {
    // ---- credentials (the same salted-hash pattern as worker credentials) ----
    createCredential(user: SessionUser, ws: string, kind: CredentialKind, name: string): { id: string; token: string } {
      needWorkspace(ws);
      const label = name.trim();
      if (label.length < 2 || label.length > 60) fail(400, "invalid");
      if (Number(db.prepare("select count(*) as n from growth_credentials where workspace_id = ? and revoked_at is null").get(ws)?.n) >= growthLimits.credentialsPerWorkspace) fail(409, "too_many_credentials");
      const id = `gc-${randomBytes(8).toString("hex")}`;
      const secret = newToken();
      const salt = randomBytes(16).toString("hex");
      db.prepare("insert into growth_credentials (id, workspace_id, kind, name, salt, secret_hash, created_at, created_by) values (?,?,?,?,?,?,?,?)").run(id, ws, kind, label, salt, hashSecret(salt, secret), clock(), user.email);
      writeAudit(db, user.email, "Growth credential created", `${ws} ${kind} ${id}`);
      return { id, token: `${id}.${secret}` };
    },
    credentials(ws: string) {
      needWorkspace(ws);
      return db.prepare("select id, kind, name, created_at, created_by, revoked_at, last_used from growth_credentials where workspace_id = ? order by created_at desc").all(ws).map((r) => ({
        id: String(r.id), kind: String(r.kind), name: String(r.name), createdAt: Number(r.created_at), createdBy: String(r.created_by), revokedAt: r.revoked_at === null ? null : Number(r.revoked_at), lastUsed: r.last_used === null ? null : Number(r.last_used),
      }));
    },
    revokeCredential(user: SessionUser, ws: string, id: string): boolean {
      const done = db.prepare("update growth_credentials set revoked_at = ? where id = ? and workspace_id = ? and revoked_at is null").run(clock(), id, ws);
      if (Number(done.changes) !== 1) return false;
      writeAudit(db, user.email, "Growth credential revoked", `${ws} ${id}`);
      return true;
    },
    /** Bearer `gc-<hex>.<secret>` for exactly one kind. A session cookie is never consulted. */
    authenticate(header: string | null, kind: CredentialKind): CredentialAuth | null {
      const m = /^Bearer (gc-[a-f0-9]{16})\.([A-Za-z0-9_-]{43})$/.exec(header ?? "");
      if (!m) return null;
      const row = db.prepare("select id, workspace_id, kind, salt, secret_hash, revoked_at from growth_credentials where id = ?").get(m[1]!);
      const ok = sameHex(String(row?.secret_hash ?? "00"), hashSecret(String(row?.salt ?? "none"), m[2]!));
      if (!row || !ok || row.revoked_at !== null || row.kind !== kind) return null;
      db.prepare("update growth_credentials set last_used = ? where id = ?").run(clock(), m[1]!);
      return { id: String(row.id), workspaceId: String(row.workspace_id), kind };
    },
    allowCredential: (auth: CredentialAuth) => allow(`${auth.kind}:${auth.id}`, auth.kind === "enquiry_intake" ? growthLimits.intakePerMinute : growthLimits.runnerPerMinute),

    // ---- enquiries ----
    /** Stores new leads for the credential's own workspace only. A lead already stored is reported as a duplicate and left alone. */
    ingest(auth: CredentialAuth, leads: IntakeLead[]): { stored: number; duplicates: number; refused: number } {
      let stored = 0, duplicates = 0, refused = 0;
      const now = clock();
      const total = () => Number(db.prepare("select count(*) as n from growth_enquiries where workspace_id = ?").get(auth.workspaceId)?.n);
      for (const l of leads) {
        if (total() >= growthLimits.enquiriesPerWorkspace) { refused += 1; continue; }
        const done = db.prepare(
          `insert or ignore into growth_enquiries (id, workspace_id, lead_id, ref, name, email, business, website, website_host, message, budget_band, service_interest, urgency, fit_score, fit_band, fit_reasons, warnings, synthetic, status, received_at, updated_at, updated_by, credential_id)
           values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'new',?,?,'intake',?)`,
        ).run(`enq-${randomBytes(8).toString("hex")}`, auth.workspaceId, l.leadId, l.ref, l.name, l.email, l.business, l.website, l.websiteHost, l.message, l.budgetBand, l.serviceInterest, l.urgency, l.fitScore, l.fitBand, json(l.fitReasons), json(l.warnings), isSyntheticEmail(l.email) ? 1 : 0, now, now, auth.id);
        if (Number(done.changes) === 1) stored += 1; else duplicates += 1;
      }
      // Counts only: the lead's own words never reach the audit log.
      if (stored > 0) writeAudit(db, auth.id, "Website enquiries received", `${auth.workspaceId}: ${stored} new`);
      return { stored, duplicates, refused };
    },
    enquiries(ws: string, filter: { status?: string; due?: boolean } = {}) {
      needWorkspace(ws);
      const where = ["workspace_id = ?"];
      const args: (string | number)[] = [ws];
      if (filter.status && (enquiryStatuses as readonly string[]).includes(filter.status)) { where.push("status = ?"); args.push(filter.status); }
      if (filter.due) { where.push("follow_up_on is not null and follow_up_on <= ? and status in ('new','contacted','qualified','proposal')"); args.push(new Date(clock()).toISOString().slice(0, 10)); }
      return db.prepare(`select * from growth_enquiries where ${where.join(" and ")} order by case status when 'new' then 0 else 1 end, received_at desc limit 500`).all(...args).map(enquiryRow);
    },
    enquiryCounts(ws: string) {
      needWorkspace(ws);
      const out: Record<string, number> = Object.fromEntries(enquiryStatuses.map((s) => [s, 0]));
      for (const r of db.prepare("select status, count(*) as n from growth_enquiries where workspace_id = ? group by status").all(ws)) out[String(r.status)] = Number(r.n);
      const today = new Date(clock()).toISOString().slice(0, 10);
      out.followUpsDue = Number(db.prepare("select count(*) as n from growth_enquiries where workspace_id = ? and follow_up_on is not null and follow_up_on <= ? and status in ('new','contacted','qualified','proposal')").get(ws, today)?.n);
      return out;
    },
    updateEnquiry(user: SessionUser, ws: string, id: string, patch: { status?: EnquiryStatus; followUpOn?: string | null; clientId?: string | null; notes?: string }) {
      const row = db.prepare("select * from growth_enquiries where id = ? and workspace_id = ?").get(id, ws);
      if (!row) fail(404, "not_found");
      if (patch.followUpOn && !validFollowUpDate(patch.followUpOn)) fail(400, "invalid");
      if (patch.clientId && !db.prepare("select 1 from growth_clients where id = ? and workspace_id = ?").get(patch.clientId, ws)) fail(404, "client_not_found");
      const next = {
        status: patch.status ?? String(row!.status),
        follow: patch.followUpOn === undefined ? row!.follow_up_on : patch.followUpOn,
        client: patch.clientId === undefined ? row!.client_id : patch.clientId,
        notes: patch.notes ?? String(row!.notes),
      };
      db.prepare("update growth_enquiries set status = ?, follow_up_on = ?, client_id = ?, notes = ?, updated_at = ?, updated_by = ? where id = ? and workspace_id = ?").run(next.status, next.follow as string | null, next.client as string | null, next.notes, clock(), user.email, id, ws);
      writeAudit(db, user.email, "Enquiry updated", `${ws} ${id} ${next.status}`);
      return enquiryRow(db.prepare("select * from growth_enquiries where id = ?").get(id)!);
    },
    deleteEnquiry(user: SessionUser, ws: string, id: string): boolean {
      const done = db.prepare("delete from growth_enquiries where id = ? and workspace_id = ?").run(id, ws);
      if (Number(done.changes) !== 1) return false;
      writeAudit(db, user.email, "Enquiry deleted", `${ws} ${id}`);
      return true;
    },

    // ---- clients ----
    clients(ws: string) {
      needWorkspace(ws);
      return db.prepare("select * from growth_clients where workspace_id = ? order by archived, name").all(ws).map(clientRow);
    },
    createClient(user: SessionUser, ws: string, input: { name: string; website: string; notes: string }) {
      needWorkspace(ws);
      if (Number(db.prepare("select count(*) as n from growth_clients where workspace_id = ?").get(ws)?.n) >= growthLimits.clientsPerWorkspace) fail(409, "too_many_clients");
      const id = `cl-${randomBytes(6).toString("hex")}`;
      db.prepare("insert into growth_clients (id, workspace_id, name, website, notes, created_at) values (?,?,?,?,?,?)").run(id, ws, input.name, input.website, input.notes, clock());
      writeAudit(db, user.email, "Growth client created", `${ws} ${id}`);
      return clientRow(db.prepare("select * from growth_clients where id = ?").get(id)!);
    },
    updateClient(user: SessionUser, ws: string, id: string, input: { name?: string; website?: string; notes?: string; archived?: boolean }) {
      const row = db.prepare("select * from growth_clients where id = ? and workspace_id = ?").get(id, ws);
      if (!row) fail(404, "not_found");
      db.prepare("update growth_clients set name = ?, website = ?, notes = ?, archived = ? where id = ?").run(input.name ?? String(row!.name), input.website ?? String(row!.website), input.notes ?? String(row!.notes), input.archived === undefined ? Number(row!.archived) : Number(input.archived), id);
      writeAudit(db, user.email, "Growth client updated", `${ws} ${id}`);
      return clientRow(db.prepare("select * from growth_clients where id = ?").get(id)!);
    },


    // ---- monthly report data: aggregates only, never enquiry text ----
    reportData(ws: string, month: string) {
      needWorkspace(ws);
      if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)) fail(400, "invalid_month");
      const [y, mo] = month.split("-").map(Number) as [number, number];
      const from = Date.UTC(y, mo - 1, 1);
      const to = Date.UTC(mo === 12 ? y + 1 : y, mo === 12 ? 0 : mo, 1);
      const business = db.prepare("select name from business_workspaces where id = ?").get(ws);
      const byStatus: Record<string, number> = Object.fromEntries(enquiryStatuses.map((s) => [s, 0]));
      const byFit: Record<string, number> = { strong: 0, possible: 0, weak: 0 };
      let received = 0; let synthetic = 0;
      for (const r of db.prepare("select status, fit_band, synthetic from growth_enquiries where workspace_id = ? and received_at >= ? and received_at < ?").all(ws, from, to)) {
        received++; byStatus[String(r.status)] = (byStatus[String(r.status)] ?? 0) + 1; byFit[String(r.fit_band)] = (byFit[String(r.fit_band)] ?? 0) + 1; if (r.synthetic === 1) synthetic++;
      }
      const sites = db.prepare("select * from growth_sites where workspace_id = ? and archived = 0 order by label").all(ws).map((r) => {
        const done = db.prepare("select * from growth_audits where site_id = ? and state = 'done' and finished_at >= ? and finished_at < ? order by finished_at").all(String(r.id), from, to).map(auditRow);
        const failed = Number(db.prepare("select count(*) as n from growth_audits where site_id = ? and state = 'failed' and finished_at >= ? and finished_at < ?").get(String(r.id), from, to)?.n);
        return { ...siteRow(r), audits: done, failedAudits: failed };
      });
      return { workspaceId: ws, business: String(business?.name ?? ws), month, enquiries: { received, synthetic, byStatus, byFit, followUpsDue: this.enquiryCounts(ws).followUpsDue ?? 0 }, sites };
    },

    // ---- research requests (the work itself is an agent task) ----
    recordResearch(user: SessionUser, ws: string, kind: "prospect" | "competitor", subject: string, taskId: string) {
      needWorkspace(ws);
      const id = `rs-${randomBytes(8).toString("hex")}`;
      db.prepare("insert into growth_research (id, workspace_id, kind, subject, task_id, requested_at, requested_by) values (?,?,?,?,?,?,?)").run(id, ws, kind, subject, taskId, clock(), user.email);
      db.prepare("delete from growth_research where workspace_id = ? and id in (select id from growth_research where workspace_id = ? order by requested_at desc limit -1 offset 50)").run(ws, ws);
      writeAudit(db, user.email, "Growth research queued", `${ws} ${id} ${taskId}`);
      return { id, kind, subject, taskId };
    },
    /** At most ten research requests an hour for each owner, across every business. */
    researchAllowed(user: SessionUser): boolean {
      const since = clock() - 3_600_000;
      return Number(db.prepare("select count(*) as n from growth_research where requested_by = ? and requested_at > ?").get(user.email, since)?.n) < growthLimits.researchPerHour;
    },
    research(ws: string) {
      needWorkspace(ws);
      return db.prepare("select * from growth_research where workspace_id = ? order by requested_at desc limit 50").all(ws).map((r) => ({ id: String(r.id), kind: String(r.kind), subject: String(r.subject), taskId: String(r.task_id), requestedAt: Number(r.requested_at), requestedBy: String(r.requested_by) }));
    },

    // ---- sites and audits ----
    sites(ws: string) {
      needWorkspace(ws);
      return db.prepare("select * from growth_sites where workspace_id = ? and archived = 0 order by label").all(ws).map((r) => {
        const latest = db.prepare("select * from growth_audits where site_id = ? and state = 'done' order by finished_at desc limit 1").get(String(r.id));
        const active = db.prepare("select state from growth_audits where site_id = ? and state in ('queued','running') limit 1").get(String(r.id));
        return { ...siteRow(r), latest: latest ? auditRow(latest) : null, activeState: active ? String(active.state) : null };
      });
    },
    addSite(user: SessionUser, ws: string, input: { label: string; url: string; clientId: string | null; kumaMonitor: string }) {
      needWorkspace(ws);
      const checked = checkAuditUrl(input.url);
      if (!checked.ok) throw Object.assign(new GrowthError(400, "invalid_url"), { reason: checked.reason });
      if (input.clientId && !db.prepare("select 1 from growth_clients where id = ? and workspace_id = ?").get(input.clientId, ws)) fail(404, "client_not_found");
      if (Number(db.prepare("select count(*) as n from growth_sites where workspace_id = ? and archived = 0").get(ws)?.n) >= growthLimits.sitesPerWorkspace) fail(409, "too_many_sites");
      const id = `site-${randomBytes(6).toString("hex")}`;
      try {
        db.prepare("insert into growth_sites (id, workspace_id, client_id, label, url, kuma_monitor, created_at) values (?,?,?,?,?,?,?)").run(id, ws, input.clientId, input.label, checked.url, input.kumaMonitor, clock());
      } catch { return fail(409, "exists"); }
      writeAudit(db, user.email, "Growth site added", `${ws} ${id}`);
      return siteRow(db.prepare("select * from growth_sites where id = ?").get(id)!);
    },
    archiveSite(user: SessionUser, ws: string, id: string): boolean {
      const done = db.prepare("update growth_sites set archived = 1 where id = ? and workspace_id = ? and archived = 0").run(id, ws);
      if (Number(done.changes) !== 1) return false;
      db.prepare("update growth_audits set state = 'cancelled', finished_at = ? where site_id = ? and state = 'queued'").run(clock(), id);
      writeAudit(db, user.email, "Growth site archived", `${ws} ${id}`);
      return true;
    },
    /** Queues one audit. The runner takes queued audits one at a time; nothing runs in parallel. */
    requestAudit(user: SessionUser, ws: string, siteId: string) {
      const site = db.prepare("select * from growth_sites where id = ? and workspace_id = ? and archived = 0").get(siteId, ws);
      if (!site) fail(404, "not_found");
      sweepAudits();
      if (db.prepare("select 1 from growth_audits where site_id = ? and state in ('queued','running')").get(siteId)) fail(409, "already_queued");
      if (Number(db.prepare("select count(*) as n from growth_audits where workspace_id = ? and state = 'queued'").get(ws)?.n) >= growthLimits.queuedPerWorkspace) fail(409, "queue_full");
      const id = `aud-${randomBytes(8).toString("hex")}`;
      db.prepare("insert into growth_audits (id, site_id, workspace_id, url, state, requested_at, requested_by) values (?,?,?,?, 'queued', ?, ?)").run(id, siteId, ws, String(site!.url), clock(), user.email);
      writeAudit(db, user.email, "Site audit requested", `${ws} ${siteId}`);
      return auditRow(db.prepare("select * from growth_audits where id = ?").get(id)!);
    },
    cancelAudit(user: SessionUser, ws: string, id: string): boolean {
      const done = db.prepare("update growth_audits set state = 'cancelled', finished_at = ? where id = ? and workspace_id = ? and state = 'queued'").run(clock(), id, ws);
      if (Number(done.changes) !== 1) return false;
      writeAudit(db, user.email, "Site audit cancelled", `${ws} ${id}`);
      return true;
    },
    auditHistory(ws: string, siteId: string) {
      needWorkspace(ws);
      if (!db.prepare("select 1 from growth_sites where id = ? and workspace_id = ?").get(siteId, ws)) fail(404, "not_found");
      return db.prepare("select * from growth_audits where site_id = ? and workspace_id = ? order by requested_at desc limit 60").all(siteId, ws).map(auditRow);
    },
    /** Runner: takes the oldest queued audit in the runner's own workspace, only when none is running. At most one at a time. */
    claimAudit(auth: CredentialAuth): { auditId: string; url: string; deadlineMs: number } | null {
      sweepAudits();
      if (db.prepare("select 1 from growth_audits where state = 'running'").get()) return null;
      const next = db.prepare("select id, url from growth_audits where workspace_id = ? and state = 'queued' order by requested_at limit 1").get(auth.workspaceId);
      if (!next) return null;
      const done = db.prepare("update growth_audits set state = 'running', claimed_at = ?, runner_id = ? where id = ? and state = 'queued'").run(clock(), auth.id, String(next.id));
      if (Number(done.changes) !== 1) return null;
      return { auditId: String(next.id), url: String(next.url), deadlineMs: growthLimits.auditRunMs };
    },
    completeAudit(auth: CredentialAuth, auditId: string, raw: unknown) {
      const summary = auditSummary.safeParse(raw);
      if (!summary.success) fail(400, "invalid_summary");
      const done = db.prepare("update growth_audits set state = 'done', finished_at = ?, summary = ? where id = ? and workspace_id = ? and runner_id = ? and state = 'running'").run(clock(), json(summary.data), auditId, auth.workspaceId, auth.id);
      if (Number(done.changes) !== 1) fail(409, "not_running");
      pruneAudits(auditId);
      writeAudit(db, auth.id, "Site audit finished", `${auth.workspaceId} ${auditId}`);
    },
    failAudit(auth: CredentialAuth, auditId: string, reason: string) {
      const done = db.prepare("update growth_audits set state = 'failed', finished_at = ?, failure = ? where id = ? and workspace_id = ? and runner_id = ? and state = 'running'").run(clock(), reason.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 300), auditId, auth.workspaceId, auth.id);
      if (Number(done.changes) !== 1) fail(409, "not_running");
      writeAudit(db, auth.id, "Site audit failed", `${auth.workspaceId} ${auditId}`);
    },
    sweepAudits,
  };

  function pruneAudits(auditId: string) {
    const site = db.prepare("select site_id from growth_audits where id = ?").get(auditId);
    if (!site) return;
    db.prepare("delete from growth_audits where site_id = ? and id not in (select id from growth_audits where site_id = ? order by requested_at desc limit ?)").run(String(site.site_id), String(site.site_id), growthLimits.auditsKeptPerSite);
  }
}
export type GrowthStore = ReturnType<typeof createGrowthStore>;
