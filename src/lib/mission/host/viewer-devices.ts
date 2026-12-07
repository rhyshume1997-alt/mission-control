import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { writeAudit } from "./auth.ts";
import { newToken } from "./crypto.ts";

/**
 * Viewer devices: a named, revocable, read-only credential for a display such as the Windows desktop companion. It is
 * accepted on exactly one route, `GET /api/v1/office/companion`, and nowhere else. It is not a session, not a collector
 * and not a worker: the router never looks it up anywhere but that route.
 *
 * The token is `<id>.<secret>` (`vd-` and 16 hex characters, a dot, then 43 base64url characters). It is shown once, at
 * creation. Like a desktop worker's secret, only a salted SHA-256 of the secret is stored, and the comparison is
 * constant-time. Failed attempts are counted and, past a limit, refused for a while without checking anything.
 */
export const viewerDeviceMigration = {
  name: "0027_viewer_devices.sql",
  sql: `
    create table viewer_devices (
      id text primary key check (id glob 'vd-[0-9a-f]*' and length(id) = 19),
      name text not null check (length(name) between 1 and 60),
      scope text not null check (scope = 'office_companion'),
      salt text not null,
      secret_hash text not null,
      created_at integer not null,
      created_by text not null,
      last_used_at integer,
      revoked_at integer,
      revoked_by text
    ) strict;
  `,
};

export type ViewerDevice = { id: string; name: string; scope: "office_companion"; createdAt: number; createdBy: string; lastUsedAt: number | null; revokedAt: number | null };
type Row = { id: string; name: string; scope: "office_companion"; salt: string; secret_hash: string; created_at: number; created_by: string; last_used_at: number | null; revoked_at: number | null; revoked_by: string | null };

export const viewerDeviceLimits = {
  /** Devices that are not revoked. A display or two is the purpose; a long list would be a mistake. */
  maxActive: 8,
  /** Failed attempts (any device, any reason) allowed in one window before every attempt is refused until it ends. */
  failuresPerWindow: 30,
  windowMs: 15 * 60_000,
  /** Failures written to the audit log individually in one window. The rest are summarised once, so they cannot flood it. */
  auditedFailuresPerWindow: 5,
  /** Requests per device per minute. The companion polls every few seconds while it is showing. */
  requestsPerMinute: 60,
  /** last_used_at is written at most this often per device. */
  touchMs: 30_000,
} as const;

const TOKEN = /^Bearer (vd-[0-9a-f]{16})\.([A-Za-z0-9_-]{43})$/;

function secretHash(salt: string, secret: string): string {
  return createHash("sha256").update(`${salt}:${secret}`).digest("hex");
}
function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}
const view = (r: Row): ViewerDevice => ({ id: r.id, name: r.name, scope: r.scope, createdAt: r.created_at, createdBy: r.created_by, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at });

export type ViewerAuth = { ok: true; device: ViewerDevice } | { ok: false; status: 401 | 429 };

export function createViewerDevices(db: DatabaseSync, options: { clock?: () => number; audit?: (actor: string, action: string, detail: string) => void } = {}) {
  const clock = options.clock ?? Date.now;
  const audit = options.audit ?? ((actor: string, action: string, detail: string) => writeAudit(db, actor, action, detail));
  // A secret to compare against when the id is unknown, so an unknown id costs the same work as a wrong secret.
  const decoySalt = randomBytes(16).toString("hex");
  const decoyHash = secretHash(decoySalt, newToken());
  let bucket = { start: clock(), failures: 0, audited: 0, summarised: false };
  const perDevice = new Map<string, number[]>();

  function currentWindow() {
    const now = clock();
    if (now - bucket.start >= viewerDeviceLimits.windowMs || now < bucket.start) bucket = { start: now, failures: 0, audited: 0, summarised: false };
    return bucket;
  }

  function fail(detail: string): ViewerAuth {
    const w = currentWindow();
    w.failures += 1;
    if (w.audited < viewerDeviceLimits.auditedFailuresPerWindow) {
      w.audited += 1;
      audit("viewer-device", "Viewer device refused", detail);
    }
    return { ok: false, status: 401 };
  }

  return {
    /** Operator: a new device. The token is returned here once and never again. */
    create(name: string, actor: string): { device: ViewerDevice; token: string } | { error: "invalid_name" | "capacity" } {
      const clean = name.replace(/\p{Cc}/gu, "").trim().slice(0, 60);
      if (!clean) return { error: "invalid_name" };
      const active = db.prepare("select count(*) as n from viewer_devices where revoked_at is null").get() as { n: number };
      if (Number(active.n) >= viewerDeviceLimits.maxActive) return { error: "capacity" };
      const id = `vd-${randomBytes(8).toString("hex")}`;
      const secret = newToken();
      const salt = randomBytes(16).toString("hex");
      const now = clock();
      db.prepare("insert into viewer_devices (id, name, scope, salt, secret_hash, created_at, created_by, last_used_at, revoked_at, revoked_by) values (?, ?, 'office_companion', ?, ?, ?, ?, null, null, null)")
        .run(id, clean, salt, secretHash(salt, secret), now, actor.slice(0, 120));
      audit(actor, "Viewer device created", `${id} ${clean} (office companion, read-only)`);
      return { device: view(db.prepare("select * from viewer_devices where id = ?").get(id) as Row), token: `${id}.${secret}` };
    },

    /** Operator: every device, newest first. Salts and hashes are never returned. */
    list(): ViewerDevice[] {
      return (db.prepare("select * from viewer_devices order by created_at desc, id").all() as Row[]).map(view);
    },

    /** Operator: revoke at once. The next request with that token is refused. */
    revoke(id: string, actor: string): boolean {
      if (!/^vd-[0-9a-f]{16}$/.test(id)) return false;
      const changed = db.prepare("update viewer_devices set revoked_at = ?, revoked_by = ? where id = ? and revoked_at is null").run(clock(), actor.slice(0, 120), id);
      if (Number(changed.changes) !== 1) return false;
      audit(actor, "Viewer device revoked", id);
      return true;
    },

    /**
     * The companion route only: `Authorization: Bearer vd-….<secret>`. While too many attempts have failed in the current
     * window, every attempt is refused (429) without looking at the credential, and that is audited once.
     */
    authenticate(header: string | null): ViewerAuth {
      const w = currentWindow();
      if (w.failures >= viewerDeviceLimits.failuresPerWindow) {
        if (!w.summarised) {
          w.summarised = true;
          audit("viewer-device", "Viewer device attempts paused", `${w.failures} failed attempts in ${viewerDeviceLimits.windowMs / 60_000} minutes; refusing all until the window ends`);
        }
        return { ok: false, status: 429 };
      }
      if (!header) return fail("No credential");
      const m = TOKEN.exec(header);
      if (!m) return fail("Malformed credential");
      const row = db.prepare("select * from viewer_devices where id = ?").get(m[1]!) as Row | undefined;
      const matches = sameHex(row?.secret_hash ?? decoyHash, secretHash(row?.salt ?? decoySalt, m[2]!));
      if (!row) return fail("Unknown device");
      if (!matches) return fail(`${row.id} wrong secret`);
      if (row.revoked_at !== null) return fail(`${row.id} revoked`);
      const now = clock();
      const hits = (perDevice.get(row.id) ?? []).filter((t) => now - t < 60_000 && t <= now);
      if (hits.length >= viewerDeviceLimits.requestsPerMinute) { perDevice.set(row.id, hits); return { ok: false, status: 429 }; }
      hits.push(now);
      perDevice.set(row.id, hits);
      if (row.last_used_at === null || now - row.last_used_at >= viewerDeviceLimits.touchMs || now < row.last_used_at) {
        db.prepare("update viewer_devices set last_used_at = ? where id = ?").run(now, row.id);
        if (row.last_used_at === null) audit("viewer-device", "Viewer device first used", `${row.id} ${row.name}`);
        row.last_used_at = now;
      }
      return { ok: true, device: view(row) };
    },
  };
}
export type ViewerDevices = ReturnType<typeof createViewerDevices>;
