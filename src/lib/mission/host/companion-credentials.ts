import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { writeAudit } from "./auth.ts";
import { newToken } from "./crypto.ts";
import { createCredentialLimiter } from "./credential-limiter.ts";
import { sameHex, secretHash } from "./viewer-devices.ts";

/**
 * Interactive companion credentials: a named device may chat with Ozo, send a prompt and decide pending approvals, on
 * behalf of the operator who created the credential, and nothing else. Separate from the read-only viewer-device token,
 * which stays read-only: no route turns one into the other. Design and limits: docs/SECURITY.md, "Companion credentials".
 *
 * The token is `mcc1.<host id>.<credential id>.<secret>`. The host id is this Mission Control's own random identity
 * (created by the migration), so a token issued here is refused by any other Mission Control. Only a salted SHA-256 of
 * the secret is stored; comparison is constant-time. Every credential expires (1 to 365 days, 90 by default) and can be
 * rotated (a new secret, the old one stops at once, the expiry starts again) or revoked. All of it is audited.
 */
export const companionCredentialMigration = {
  name: "0030_companion_credentials.sql",
  sql: `
    create table host_identity (
      singleton integer primary key check (singleton = 1),
      host_id text not null check (length(host_id) = 16)
    ) strict;
    insert into host_identity (singleton, host_id) values (1, lower(hex(randomblob(8))));
    create table companion_credentials (
      id text primary key check (id glob 'cc-[0-9a-f]*' and length(id) = 19),
      name text not null check (length(name) between 1 and 60),
      scope text not null check (scope = 'companion_interactive'),
      user_id text not null references users(id),
      salt text not null,
      secret_hash text not null,
      lifetime_days integer not null check (lifetime_days between 1 and 365),
      created_at integer not null,
      created_by text not null,
      expires_at integer not null,
      rotated_at integer,
      last_used_at integer,
      revoked_at integer,
      revoked_by text
    ) strict;
  `,
};

export const companionLimits = {
  maxActive: 4,
  defaultDays: 90,
  minDays: 1,
  maxDays: 365,
  requestsPerMinute: 120,
  failuresPerBucket: 30,
  failuresGlobal: 300,
  windowMs: 15 * 60_000,
  auditedFailuresPerWindow: 5,
  touchMs: 30_000,
  maxDeviceEntries: 64,
  maxFailureBuckets: 64,
} as const;

/** What the credential may do. Fixed: there is no way to widen it. */
export const companionScopes = ["chat", "approvals"] as const;

export type CompanionCredential = {
  id: string; name: string; scope: "companion_interactive"; lifetimeDays: number; createdAt: number; createdBy: string;
  expiresAt: number; rotatedAt: number | null; lastUsedAt: number | null; revokedAt: number | null; state: "active" | "expired" | "revoked";
};
type Row = {
  id: string; name: string; scope: "companion_interactive"; user_id: string; salt: string; secret_hash: string; lifetime_days: number;
  created_at: number; created_by: string; expires_at: number; rotated_at: number | null; last_used_at: number | null; revoked_at: number | null; revoked_by: string | null;
};
export type CompanionAuth =
  | { ok: true; credential: CompanionCredential; user: { id: string; email: string } }
  | { ok: false; status: 401 | 429 };

const TOKEN = /^Bearer mcc1\.([0-9a-f]{16})\.(cc-[0-9a-f]{16})\.([A-Za-z0-9_-]{43})$/;
const DAY = 86_400_000;

export function createCompanionCredentials(db: DatabaseSync, options: { clock?: () => number; audit?: (actor: string, action: string, detail: string) => void } = {}) {
  const clock = options.clock ?? Date.now;
  const audit = options.audit ?? ((actor: string, action: string, detail: string) => writeAudit(db, actor, action, detail));
  const decoySalt = randomBytes(16).toString("hex");
  const decoyHash = secretHash(decoySalt, newToken());
  const limiter = createCredentialLimiter({
    clock, audit, actor: "companion-device", label: "Companion credential",
    requestsPerMinute: companionLimits.requestsPerMinute, failuresPerBucket: companionLimits.failuresPerBucket,
    failuresGlobal: companionLimits.failuresGlobal, windowMs: companionLimits.windowMs,
    auditedFailuresPerWindow: companionLimits.auditedFailuresPerWindow,
    maxDeviceEntries: companionLimits.maxDeviceEntries, maxFailureBuckets: companionLimits.maxFailureBuckets,
  });
  const fail = (bucket: string, detail: string): CompanionAuth => ({ ok: false, status: limiter.failure(bucket, detail) });
  const hostId = (): string => (db.prepare("select host_id from host_identity where singleton = 1").get() as { host_id: string }).host_id;
  const view = (r: Row): CompanionCredential => ({
    id: r.id, name: r.name, scope: r.scope, lifetimeDays: r.lifetime_days, createdAt: r.created_at, createdBy: r.created_by,
    expiresAt: r.expires_at, rotatedAt: r.rotated_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at,
    state: r.revoked_at !== null ? "revoked" : r.expires_at <= clock() ? "expired" : "active",
  });
  const row = (id: string) => db.prepare("select * from companion_credentials where id = ?").get(id) as Row | undefined;
  const issue = (id: string, secret: string) => `mcc1.${hostId()}.${id}.${secret}`;

  return {
    hostId,

    /** Operator: a new credential for a named device. The token is returned here once and never again. */
    create(input: { name: string; expiresInDays?: number }, user: { id: string; email: string }): { credential: CompanionCredential; token: string } | { error: "invalid_name" | "invalid_expiry" | "capacity" } {
      const clean = input.name.replace(/\p{Cc}/gu, "").trim().slice(0, 60);
      if (!clean) return { error: "invalid_name" };
      const days = input.expiresInDays ?? companionLimits.defaultDays;
      if (!Number.isInteger(days) || days < companionLimits.minDays || days > companionLimits.maxDays) return { error: "invalid_expiry" };
      const now = clock();
      const active = db.prepare("select count(*) as n from companion_credentials where revoked_at is null and expires_at > ?").get(now) as { n: number };
      if (Number(active.n) >= companionLimits.maxActive) return { error: "capacity" };
      const id = `cc-${randomBytes(8).toString("hex")}`;
      const secret = newToken();
      const salt = randomBytes(16).toString("hex");
      db.prepare(`insert into companion_credentials (id, name, scope, user_id, salt, secret_hash, lifetime_days, created_at, created_by, expires_at)
        values (?, ?, 'companion_interactive', ?, ?, ?, ?, ?, ?, ?)`).run(id, clean, user.id, salt, secretHash(salt, secret), days, now, user.email.slice(0, 120), now + days * DAY);
      audit(user.email, "Companion credential created", `${id} ${clean} (chat and approvals, ${days} days)`);
      return { credential: view(row(id)!), token: issue(id, secret) };
    },

    /** Operator: every credential, newest first. Salts and hashes are never returned. */
    list(): CompanionCredential[] {
      return (db.prepare("select * from companion_credentials order by created_at desc, id").all() as Row[]).map(view);
    },

    /** Operator: a new secret for a credential that is not revoked. The old secret stops at once; the expiry starts again. */
    rotate(id: string, actor: string): { credential: CompanionCredential; token: string } | null {
      if (!/^cc-[0-9a-f]{16}$/.test(id)) return null;
      const current = row(id);
      if (!current || current.revoked_at !== null) return null;
      const secret = newToken();
      const salt = randomBytes(16).toString("hex");
      const now = clock();
      const changed = db.prepare("update companion_credentials set salt = ?, secret_hash = ?, rotated_at = ?, expires_at = ? where id = ? and revoked_at is null")
        .run(salt, secretHash(salt, secret), now, now + current.lifetime_days * DAY, id);
      if (Number(changed.changes) !== 1) return null;
      limiter.forget(id);
      audit(actor, "Companion credential rotated", `${id} ${current.name}`);
      return { credential: view(row(id)!), token: issue(id, secret) };
    },

    /** Operator: revoke at once. */
    revoke(id: string, actor: string): boolean {
      if (!/^cc-[0-9a-f]{16}$/.test(id)) return false;
      const changed = db.prepare("update companion_credentials set revoked_at = ?, revoked_by = ? where id = ? and revoked_at is null").run(clock(), actor.slice(0, 120), id);
      if (Number(changed.changes) !== 1) return false;
      limiter.forget(id);
      audit(actor, "Companion credential revoked", id);
      return true;
    },

    /**
     * The interactive companion routes only. Refused: another host's token, an unknown, wrong, revoked or expired one, and
     * one whose creator is no longer an operator. A valid credential is limited only by its own request budget.
     */
    authenticate(header: string | null, options: { touch?: boolean } = {}): CompanionAuth {
      if (!header) return fail("anonymous", "No credential");
      const m = TOKEN.exec(header);
      if (!m) return fail("anonymous", "Malformed credential");
      const r = row(m[2]!);
      const matches = sameHex(r?.secret_hash ?? decoyHash, secretHash(r?.salt ?? decoySalt, m[3]!));
      if (m[1] !== hostId()) return fail("anonymous", "Credential issued by another Mission Control");
      if (!r) return fail("anonymous", "Unknown credential");
      if (!matches) return fail(r.id, `${r.id} wrong secret`);
      if (r.revoked_at !== null) return fail(r.id, `${r.id} revoked`);
      const now = clock();
      if (r.expires_at <= now) return fail(r.id, `${r.id} expired`);
      const owner = db.prepare("select id, email, role from users where id = ?").get(r.user_id) as { id: string; email: string; role: string } | undefined;
      if (!owner || owner.role !== "operator" || owner.email === "preview@localhost") return fail(r.id, `${r.id} owner is no longer an operator`);
      if (options.touch !== false) {
        if (!limiter.allow(r.id)) return { ok: false, status: 429 };
        if (r.last_used_at === null || now - r.last_used_at >= companionLimits.touchMs || now < r.last_used_at) {
          db.prepare("update companion_credentials set last_used_at = ? where id = ?").run(now, r.id);
          if (r.last_used_at === null) audit("companion-device", "Companion credential first used", `${r.id} ${r.name}`);
          r.last_used_at = now;
        }
      }
      return { ok: true, credential: view(r), user: { id: owner.id, email: owner.email } };
    },

    /** For tests: how much limiter state is held. */
    limiterState: () => limiter.state(),
  };
}
export type CompanionCredentials = ReturnType<typeof createCompanionCredentials>;
