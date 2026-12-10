import { createHash, createHmac, randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { writeAudit } from "./auth.ts";
import { newToken } from "./crypto.ts";
import { createCredentialLimiter } from "./credential-limiter.ts";
import { sameHex } from "./viewer-devices.ts";

/**
 * Interactive companion credentials: a named device may chat with Ozo, send a prompt and decide pending approvals, on
 * behalf of the operator who created the credential, and nothing else. Separate from the read-only viewer-device token,
 * which stays read-only: no route turns one into the other. Design and limits: docs/SECURITY.md, "Companion credentials".
 *
 * The token is `mcc1.<host id>.<credential id>.<secret>`. The host id is derived from two things: a random identity in
 * the database (created by the migration) and a deployment-local key kept in a file in the data directory, outside the
 * database and so outside every database backup. Only a salted HMAC-SHA-256 of the secret, keyed with that local key, is
 * stored; comparison is constant-time. A token issued here is therefore refused by any other Mission Control, including
 * one started from a copy of this database: restored onto the same machine (the key file is still there) credentials keep
 * working; restored onto a new machine they must be issued again. Every credential expires (1 to 365 days, 90 by
 * default) and can be rotated by the operator who created it (a new secret, the old one stops at once, the expiry starts
 * again) or revoked by any operator. All of it is audited.
 */
export const companionCredentialMigration = {
  name: "0045_companion_credentials.sql",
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

/** The deployment-local key file, in the data directory. Never in the database and never in a backup. */
export const companionKeyFile = "companion-host.key";

/**
 * The revocation list, beside the key and kept out of backups the same way: one line per secret that was revoked or
 * replaced by a rotation (its keyed hash and when it would have expired). A database restored from before a revocation
 * still holds the old row; this list, which a restore does not roll back, refuses it. The list is created with the key, and
 * a key without its list is refused, so the two must travel together.
 */
export const companionRevokedFile = "companion-revoked";
const revokedHeader = "mcc-revoked-v1";

/**
 * `fresh`: the key was made just now, so the list is made with it. A key found without its list is never paired with a new
 * empty one (the database cannot show what was revoked under that key before it was copied or restored): it stays unused
 * until the owner restores the list, or removes the key to start a new identity.
 */
function loadRevoked(dataDir: string, fresh: boolean): Set<string> | null {
  const file = join(dataDir, companionRevokedFile);
  try {
    if (fresh) writeFileSync(file, `${revokedHeader}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") return null;
  }
  try {
    const [header, ...lines] = readFileSync(file, "utf8").split("\n");
    if (header?.trim() !== revokedHeader) return null;
    const set = new Set<string>();
    for (const line of lines) {
      const m = /^([0-9a-f]{64}) \d+$/.exec(line.trim());
      if (m) set.add(m[1]!);
    }
    return set;
  } catch {
    return null;
  }
}

/**
 * Read the deployment-local key, creating it (0600) at first start. A file that exists but is unreadable or malformed is
 * not replaced, because replacing it would silently change the host's identity: credentials stop until the owner acts.
 */
export function loadCompanionKey(dataDir: string): string | null {
  const file = join(dataDir, companionKeyFile);
  try {
    writeFileSync(file, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") return null;
  }
  try {
    chmodSync(file, 0o600);
    const key = readFileSync(file, "utf8").trim();
    return /^[0-9a-f]{64}$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

/** The decision recorded for a device: the operator's address, shortened if need be so the device id always fits. */
export function companionActor(email: string, credentialId: string): string {
  const suffix = ` (companion ${credentialId})`;
  return `${email.slice(0, 120 - suffix.length)}${suffix}`;
}

/** What the credential may do. Fixed: there is no way to widen it. "work" is added only to a credential created with it. */
export const companionScopes = ["chat", "approvals"] as const;
export const companionScopesFor = (credential: { canWork: boolean }): string[] => (credential.canWork ? [...companionScopes, "work"] : [...companionScopes]);

export type CompanionCredential = {
  id: string; name: string; scope: "companion_interactive"; lifetimeDays: number; createdAt: number; createdBy: string;
  expiresAt: number; rotatedAt: number | null; lastUsedAt: number | null; revokedAt: number | null; state: "active" | "expired" | "revoked";
  /** The work scope: set only when the credential is created and never changed after. */
  canWork: boolean;
  /** Whether the operator asking created it. Only the creator may rotate it. */
  createdByYou: boolean;
};
type Row = {
  id: string; name: string; scope: "companion_interactive"; user_id: string; salt: string; secret_hash: string; lifetime_days: number;
  created_at: number; created_by: string; expires_at: number; rotated_at: number | null; last_used_at: number | null; revoked_at: number | null; revoked_by: string | null; can_work: number;
};
export type CompanionAuth =
  | { ok: true; credential: CompanionCredential; user: { id: string; email: string } }
  | { ok: false; status: 401 | 429 };

const TOKEN = /^Bearer mcc1\.([0-9a-f]{16})\.(cc-[0-9a-f]{16})\.([A-Za-z0-9_-]{43})$/;
const DAY = 86_400_000;

export function createCompanionCredentials(db: DatabaseSync, options: { dataDir: string; clock?: () => number; audit?: (actor: string, action: string, detail: string) => void }) {
  const clock = options.clock ?? Date.now;
  const audit = options.audit ?? ((actor: string, action: string, detail: string) => writeAudit(db, actor, action, detail));
  const createdKey = !existsSync(join(options.dataDir, companionKeyFile));
  const loadedKey = loadCompanionKey(options.dataDir);
  const revokedList = loadedKey ? loadRevoked(options.dataDir, createdKey) : null;
  // Without its revocation list the key is not used: nothing is issued or accepted until the owner restores both or neither.
  const key = revokedList ? loadedKey : null;
  const revoked = revokedList ?? new Set<string>();
  /** Set when the list could not be written: from then on nothing is issued or accepted until a restart can write it. */
  let broken = false;
  /**
   * Record a secret as no longer valid, in the list first and flushed to disk, so neither a crash nor a restored database
   * can make it usable again. False, and nothing recorded, when the list could not be written.
   */
  const remember = (secretHash: string, expiresAt: number): boolean => {
    if (!revokedList) return false;
    let fd: number | undefined;
    try {
      fd = openSync(join(options.dataDir, companionRevokedFile), "a", 0o600);
      writeSync(fd, `${secretHash} ${expiresAt}\n`);
      fsyncSync(fd);
      revoked.add(secretHash);
      return true;
    } catch {
      return false;
    } finally {
      if (fd !== undefined) try { closeSync(fd); } catch { /* already closed */ }
    }
  };
  // Without the local key nothing is issued or accepted; a throwaway key keeps the comparisons constant-time.
  const hmacKey = key ?? randomBytes(32).toString("hex");
  // Every revocation the database holds must also be on the list (one may have been recorded while the list could not be
  // written). Added at start, before anything is accepted; if that fails, nothing is.
  if (key) {
    for (const r of db.prepare("select secret_hash, expires_at from companion_credentials where revoked_at is not null").all() as { secret_hash: string; expires_at: number }[])
      if (!revoked.has(r.secret_hash) && !remember(r.secret_hash, r.expires_at)) broken = true;
  }
  const keyedHash = (salt: string, secret: string) => createHmac("sha256", hmacKey).update(`${salt}:${secret}`).digest("hex");
  const decoySalt = randomBytes(16).toString("hex");
  const decoyHash = keyedHash(decoySalt, newToken());
  const limiter = createCredentialLimiter({
    clock, audit, actor: "companion-device", label: "Companion credential",
    requestsPerMinute: companionLimits.requestsPerMinute, failuresPerBucket: companionLimits.failuresPerBucket,
    failuresGlobal: companionLimits.failuresGlobal, windowMs: companionLimits.windowMs,
    auditedFailuresPerWindow: companionLimits.auditedFailuresPerWindow,
    maxDeviceEntries: companionLimits.maxDeviceEntries, maxFailureBuckets: companionLimits.maxFailureBuckets,
  });
  const fail = (bucket: string, detail: string): CompanionAuth => ({ ok: false, status: limiter.failure(bucket, detail) });
  const stored = (db.prepare("select host_id from host_identity where singleton = 1").get() as { host_id: string }).host_id;
  const derived = createHash("sha256").update(`mcc-host|${stored}|${hmacKey}`).digest("hex").slice(0, 16);
  const hostId = (): string => derived;
  const view = (r: Row, viewer?: string): CompanionCredential => ({
    id: r.id, name: r.name, scope: r.scope, lifetimeDays: r.lifetime_days, createdAt: r.created_at, createdBy: r.created_by,
    expiresAt: r.expires_at, rotatedAt: r.rotated_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at,
    state: r.revoked_at !== null ? "revoked" : r.expires_at <= clock() ? "expired" : "active", canWork: Number(r.can_work) === 1,
    createdByYou: viewer !== undefined && viewer === r.user_id,
  });
  const row = (id: string) => db.prepare("select * from companion_credentials where id = ?").get(id) as Row | undefined;
  const issue = (id: string, secret: string) => `mcc1.${hostId()}.${id}.${secret}`;

  return {
    hostId,

    /** Operator: a new credential for a named device. The token is returned here once and never again. */
    create(input: { name: string; expiresInDays?: number; work?: boolean }, user: { id: string; email: string }): { credential: CompanionCredential; token: string } | { error: "invalid_name" | "invalid_expiry" | "capacity" | "unavailable" } {
      if (!key || broken) return { error: "unavailable" };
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
      db.prepare(`insert into companion_credentials (id, name, scope, user_id, salt, secret_hash, lifetime_days, created_at, created_by, expires_at, can_work)
        values (?, ?, 'companion_interactive', ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, clean, user.id, salt, keyedHash(salt, secret), days, now, user.email.slice(0, 120), now + days * DAY, input.work === true ? 1 : 0);
      audit(user.email, "Companion credential created", `${id} ${clean} (${input.work === true ? "chat, approvals and work" : "chat and approvals"}, ${days} days)`);
      return { credential: view(row(id)!, user.id), token: issue(id, secret) };
    },

    /** Operator: every credential, newest first, marked with whether the asking operator created it. Salts and hashes are never returned. */
    list(viewerId?: string): CompanionCredential[] {
      return (db.prepare("select * from companion_credentials order by created_at desc, id").all() as Row[]).map((r) => view(r, viewerId));
    },

    /**
     * The operator who created it, and only that operator: a new secret for an active credential. The old secret stops at
     * once and the expiry starts again. Another operator may revoke it but never take it over, because a new secret would
     * let them act as its creator. An expired credential is not brought back (create a new one), so the cap holds.
     */
    rotate(id: string, user: { id: string; email: string }): { credential: CompanionCredential; token: string } | { error: "not_found" | "not_creator" | "expired" | "unavailable" } {
      if (!key || broken) return { error: "unavailable" };
      if (!/^cc-[0-9a-f]{16}$/.test(id)) return { error: "not_found" };
      const current = row(id);
      if (!current || current.revoked_at !== null) return { error: "not_found" };
      if (current.user_id !== user.id) return { error: "not_creator" };
      const now = clock();
      if (current.expires_at <= now) return { error: "expired" };
      const secret = newToken();
      const salt = randomBytes(16).toString("hex");
      // The old secret goes on the list before it is replaced; if it cannot be written, nothing is changed.
      if (!remember(current.secret_hash, current.expires_at)) return { error: "unavailable" };
      const changed = db.prepare("update companion_credentials set salt = ?, secret_hash = ?, rotated_at = ?, expires_at = ? where id = ? and user_id = ? and revoked_at is null and expires_at > ?")
        .run(salt, keyedHash(salt, secret), now, now + current.lifetime_days * DAY, id, user.id, now);
      if (Number(changed.changes) !== 1) return { error: "not_found" };
      limiter.forget(id);
      audit(user.email, "Companion credential rotated", `${id} ${current.name}`);
      return { credential: view(row(id)!, user.id), token: issue(id, secret) };
    },

    /**
     * Operator: revoke at once. A revocation is never refused: if the revocation list cannot be written, the database still
     * records it (and while the list is unusable nothing is accepted anyway), and the audit entry says the list was not
     * written, because a database restored from before this moment would then hold the credential as active.
     */
    revoke(id: string, actor: string): boolean {
      if (!/^cc-[0-9a-f]{16}$/.test(id)) return false;
      const current = row(id);
      if (!current || current.revoked_at !== null) return false;
      const listed = remember(current.secret_hash, current.expires_at);
      if (!listed) {
        // Refused at once in this process, and nothing else accepted until a restart can write the list.
        revoked.add(current.secret_hash);
        broken = true;
      }
      const changed = db.prepare("update companion_credentials set revoked_at = ?, revoked_by = ? where id = ? and revoked_at is null").run(clock(), actor.slice(0, 120), id);
      if (Number(changed.changes) !== 1) return false;
      limiter.forget(id);
      audit(actor, "Companion credential revoked", listed ? id : `${id} (the revocation list could not be written: companion credentials are refused until it can be; do not restore an older database before then)`);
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
      const matches = sameHex(r?.secret_hash ?? decoyHash, keyedHash(r?.salt ?? decoySalt, m[3]!));
      if (!key || broken) return fail("anonymous", "This Mission Control's local key or revocation list is missing, unreadable or unwritable");
      if (m[1] !== hostId()) return fail("anonymous", "Credential issued by another Mission Control");
      if (!r) return fail("anonymous", "Unknown credential");
      if (!matches) return fail(r.id, `${r.id} wrong secret`);
      if (r.revoked_at !== null || revoked.has(r.secret_hash)) return fail(r.id, `${r.id} revoked`);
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
