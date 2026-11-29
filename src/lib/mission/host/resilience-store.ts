import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, writeBackupFile } from "./db.ts";
import { writeAudit, type SessionUser } from "./auth.ts";
import { CryptoError, decryptBackup, encryptBackup, isEncrypted, sha256Hex } from "../resilience/backup-crypto.ts";
import { canMove, severities, type IncidentState } from "../resilience/incidents.ts";
import { procedures } from "../resilience/rotation.ts";
import { untrustedText } from "../agents/policy.ts";

export const resilienceLimits = { backups: 20, totalBytes: 256 * 1024 * 1024, singleBytes: 64 * 1024 * 1024, incidents: 500, rotations: 500, freeWarn: 0.15, freeCritical: 0.05 };
export class ResilienceError extends Error {
  readonly status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}
const fail = (status: number, code: string): never => { throw new ResilienceError(status, code); };
const knownMigrations = new Set(MIGRATIONS.map((m) => m.name));

export type VerifyResult = { ok: boolean; note: string; deep: boolean };

/** Backup files, integrity verification, restore rehearsal, incidents, rotation records and storage monitoring. */
export function createResilienceStore(db: DatabaseSync, dataDir: string, clock: () => number = Date.now) {
  const dir = join(dataDir, "backups");
  const row = (id: string) => db.prepare("select * from resilience_backups where id=?").get(id) as Record<string, unknown> | undefined;
  const toBackup = (r: Record<string, unknown>) => ({
    id: String(r.id), at: Number(r.at), bytes: Number(r.bytes), sha256: String(r.sha256), encrypted: r.encrypted === 1,
    verifiedAt: r.verified_at == null ? null : Number(r.verified_at), verifyOk: r.verify_ok == null ? null : r.verify_ok === 1, verifyNote: String(r.verify_note),
    rehearsedAt: r.rehearsed_at == null ? null : Number(r.rehearsed_at), rehearsalOk: r.rehearsal_ok == null ? null : r.rehearsal_ok === 1, rehearsalNote: String(r.rehearsal_note),
  });
  const filePath = (id: string) => join(dir, `${id}.bak`);

  /** Open a copy of backup contents in a private temp directory and run checks. The live database is never touched. */
  function inspect(plain: Buffer): { ok: boolean; note: string; migrations: string[]; users: number | null } {
    const tmp = mkdtempSync(join(tmpdir(), "mc-verify-"));
    const file = join(tmp, "copy.sqlite");
    try {
      if (plain.subarray(0, 16).toString() !== "SQLite format 3\0") return { ok: false, note: "Not a SQLite database.", migrations: [], users: null };
      writeFileSync(file, plain, { mode: 0o600 });
      const copy = new DatabaseSync(file, { readOnly: true });
      try {
        const check = copy.prepare("pragma integrity_check").all().map((r) => String(r.integrity_check));
        if (check.length !== 1 || check[0] !== "ok") return { ok: false, note: `Integrity check failed: ${check[0]?.slice(0, 80)}`, migrations: [], users: null };
        const migrations = copy.prepare("select name from schema_migrations order by name").all().map((r) => String(r.name));
        const unknown = migrations.filter((m) => !knownMigrations.has(m));
        if (unknown.length) return { ok: false, note: "Made by a newer version: unknown migration present.", migrations, users: null };
        const users = Number(copy.prepare("select count(*) as n from users").get()?.n);
        return { ok: true, note: `Integrity check passed; ${migrations.length} migrations; ${users} users.`, migrations, users };
      } finally { copy.close(); }
    } catch {
      return { ok: false, note: "The file could not be opened as a Mission Control database.", migrations: [], users: null };
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
  const plainOf = (r: Record<string, unknown>, passphrase: string | undefined): { plain: Buffer | null; note: string } => {
    const bytes = readFileSync(filePath(String(r.id)));
    if (sha256Hex(bytes) !== r.sha256) return { plain: null, note: "The file no longer matches its recorded SHA-256. It was altered or corrupted." };
    if (!isEncrypted(bytes)) return { plain: bytes, note: "" };
    if (!passphrase) return { plain: null, note: "Hash matches. Content not checked because the backup is encrypted and no passphrase was given." };
    try { return { plain: decryptBackup(bytes, passphrase), note: "" }; } catch (e) { return { plain: null, note: e instanceof CryptoError ? "Wrong passphrase or damaged encrypted file." : "failed" }; }
  };

  return {
    storage() {
      try {
        const s = statfsSync(dataDir);
        const total = Number(s.blocks) * Number(s.bsize);
        const free = Number(s.bavail) * Number(s.bsize);
        const ratio = total > 0 ? free / total : 0;
        return { totalBytes: total, freeBytes: free, freeRatio: ratio, level: ratio < resilienceLimits.freeCritical ? "critical" : ratio < resilienceLimits.freeWarn ? "warning" : "ok", dbBytes: this.dbBytes() };
      } catch { return { totalBytes: null, freeBytes: null, freeRatio: null, level: "unknown", dbBytes: this.dbBytes() }; }
    },
    dbBytes(): number {
      const p = join(dataDir, "mission.sqlite");
      return existsSync(p) ? statSync(p).size : 0;
    },
    backups: () => db.prepare("select * from resilience_backups order by at desc").all().map(toBackup),

    async create(user: SessionUser, passphrase: string | undefined) {
      const existing = db.prepare("select count(*) as n, coalesce(sum(bytes),0) as b from resilience_backups").get()!;
      if (Number(existing.n) >= resilienceLimits.backups) fail(409, "too_many_backups");
      const st = this.storage();
      if (st.freeBytes !== null && st.freeBytes < Math.max(2 * st.dbBytes, 16 * 1024 * 1024)) { writeAudit(db, user.email, "Backup refused", "insufficient space"); fail(507, "insufficient_space"); }
      const tmp = mkdtempSync(join(tmpdir(), "mc-snap-"));
      try {
        const snap = join(tmp, "snap.sqlite");
        await writeBackupFile(db, snap);
        let bytes: Buffer = readFileSync(snap);
        if (passphrase !== undefined) { try { bytes = encryptBackup(bytes, passphrase); } catch { fail(400, "passphrase_length"); } }
        if (bytes.length > resilienceLimits.singleBytes) fail(413, "backup_too_large");
        if (Number(existing.b) + bytes.length > resilienceLimits.totalBytes) fail(409, "backup_quota");
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const id = `bk-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
        writeFileSync(filePath(id), bytes, { mode: 0o600 });
        chmodSync(filePath(id), 0o600);
        db.prepare("insert into resilience_backups(id,at,bytes,sha256,encrypted,file,created_by) values (?,?,?,?,?,?,?)").run(id, clock(), bytes.length, sha256Hex(bytes), Number(passphrase !== undefined), `${id}.bak`, user.email);
        writeAudit(db, user.email, "Backup created", `${id} ${bytes.length} bytes encrypted=${passphrase !== undefined}`);
        return toBackup(row(id)!);
      } finally { rmSync(tmp, { recursive: true, force: true }); }
    },
    verify(user: SessionUser, id: string, passphrase?: string): VerifyResult {
      const r = row(id) ?? fail(404, "not_found");
      if (!existsSync(filePath(id))) { db.prepare("update resilience_backups set verified_at=?, verify_ok=0, verify_note=? where id=?").run(clock(), "The backup file is missing.", id); writeAudit(db, user.email, "Backup verification failed", `${id} missing`); return { ok: false, note: "The backup file is missing.", deep: false }; }
      const { plain, note } = plainOf(r!, passphrase);
      let result: VerifyResult;
      if (plain) { const i = inspect(plain); result = { ok: i.ok, note: i.note, deep: true }; }
      else result = { ok: note.startsWith("Hash matches"), note, deep: false };
      db.prepare("update resilience_backups set verified_at=?, verify_ok=?, verify_note=? where id=?").run(clock(), Number(result.ok), result.note.slice(0, 200), id);
      writeAudit(db, user.email, result.ok ? "Backup verified" : "Backup verification failed", `${id} deep=${result.deep}`);
      return result;
    },
    /** A rehearsal proves a restore would work without performing one. It needs readable content, so an encrypted backup needs its passphrase. */
    rehearse(user: SessionUser, id: string, passphrase?: string) {
      const r = row(id) ?? fail(404, "not_found");
      if (!existsSync(filePath(id))) fail(409, "file_missing");
      const { plain, note } = plainOf(r!, passphrase);
      let ok = false;
      let text = note;
      if (plain) {
        const i = inspect(plain);
        const current = db.prepare("select name from schema_migrations order by name").all().map((m) => String(m.name));
        const behind = current.filter((m) => !i.migrations.includes(m));
        ok = i.ok;
        text = i.ok ? `${i.note} ${behind.length ? `Restoring would drop ${behind.length} newer migration(s) (${behind.join(", ")}); the application re-applies them on start.` : "Schema matches the running version."} The live database was not touched.` : i.note;
      }
      db.prepare("update resilience_backups set rehearsed_at=?, rehearsal_ok=?, rehearsal_note=? where id=?").run(clock(), Number(ok), text.slice(0, 300), id);
      writeAudit(db, user.email, ok ? "Restore rehearsal passed" : "Restore rehearsal failed", id);
      return { ok, note: text, liveDatabaseTouched: false as const };
    },
    remove(user: SessionUser, id: string, confirm: string) {
      if (!row(id)) fail(404, "not_found");
      if (confirm !== `DELETE ${id}`) fail(400, "confirmation_required");
      rmSync(filePath(id), { force: true });
      db.prepare("delete from resilience_backups where id=?").run(id);
      writeAudit(db, user.email, "Backup deleted", id);
    },

    maintenance(user: SessionUser, action: string, confirm: string | undefined) {
      if (action === "integrity_check") {
        const rows = db.prepare("pragma integrity_check").all().map((r) => String(r.integrity_check));
        const ok = rows.length === 1 && rows[0] === "ok";
        writeAudit(db, user.email, "Database integrity check", ok ? "ok" : "FAILED");
        return { ok, detail: ok ? "ok" : rows.slice(0, 5).join("; ").slice(0, 300) };
      }
      if (action === "checkpoint") { db.exec("pragma wal_checkpoint(passive)"); writeAudit(db, user.email, "Database checkpoint", "passive"); return { ok: true, detail: "Passive WAL checkpoint done." }; }
      if (action === "optimize") { db.exec("pragma optimize"); writeAudit(db, user.email, "Database optimize", "done"); return { ok: true, detail: "Query planner statistics refreshed." }; }
      if (action === "vacuum") {
        if (confirm !== "VACUUM") fail(400, "confirmation_required");
        const st = this.storage();
        if (st.freeBytes !== null && st.freeBytes < 2 * st.dbBytes) fail(507, "insufficient_space");
        db.exec("vacuum");
        writeAudit(db, user.email, "Database vacuum", "done");
        return { ok: true, detail: "Database rebuilt and compacted." };
      }
      return fail(400, "invalid");
    },

    incidents: () => db.prepare("select * from resilience_incidents order by opened_at desc limit 200").all().map((r) => ({
      id: String(r.id), openedAt: Number(r.opened_at), title: String(r.title), severity: String(r.severity), state: String(r.state) as IncidentState, detail: String(r.detail),
      events: db.prepare("select at, actor, event, note from resilience_incident_events where incident_id=? order by seq").all(String(r.id)).map((e) => ({ at: Number(e.at), actor: String(e.actor), event: String(e.event), note: String(e.note) })),
    })),
    openIncident(user: SessionUser, title: string, severity: string, detail: string) {
      if (!(severities as readonly string[]).includes(severity) || title.trim().length < 3 || title.length > 120) fail(400, "invalid");
      if (Number(db.prepare("select count(*) as n from resilience_incidents").get()?.n) >= resilienceLimits.incidents) fail(409, "too_many_incidents");
      const id = `inc-${randomUUID().replaceAll("-", "").slice(0, 10)}`;
      db.prepare("insert into resilience_incidents values (?,?,?,?,?,?,?)").run(id, clock(), untrustedText(title).slice(0, 120), severity, "open", untrustedText(detail).slice(0, 1000), user.email);
      db.prepare("insert into resilience_incident_events(incident_id,at,actor,event,note) values (?,?,?,?,?)").run(id, clock(), user.email, "opened", "");
      writeAudit(db, user.email, "Incident opened", `${id} ${severity}`);
      return id;
    },
    moveIncident(user: SessionUser, id: string, to: IncidentState, note: string) {
      const r = db.prepare("select state from resilience_incidents where id=?").get(id) ?? fail(404, "not_found");
      if (!canMove(String(r.state) as IncidentState, to)) fail(409, "illegal_transition");
      db.prepare("update resilience_incidents set state=? where id=?").run(to, id);
      db.prepare("insert into resilience_incident_events(incident_id,at,actor,event,note) values (?,?,?,?,?)").run(id, clock(), user.email, to, untrustedText(note).slice(0, 300));
      writeAudit(db, user.email, "Incident updated", `${id} ${to}`);
    },
    rotations: () => db.prepare("select kind, at from resilience_rotations order by at desc limit 500").all().map((r) => ({ kind: String(r.kind), at: Number(r.at) })),
    recordRotation(user: SessionUser, kind: string) {
      if (!procedures.some((p) => p.kind === kind)) fail(404, "unknown_procedure");
      db.prepare("insert into resilience_rotations(kind,at,recorded_by) values (?,?,?)").run(kind, clock(), user.email);
      db.prepare("delete from resilience_rotations where seq in (select seq from resilience_rotations order by seq desc limit -1 offset ?)").run(resilienceLimits.rotations);
      writeAudit(db, user.email, "Rotation recorded", kind);
    },
    wakeGate: () => db.prepare("select enabled from resilience_gates where gate='wake_on_lan'").get()?.enabled === 1,
    setWakeGate(user: SessionUser, on: boolean) {
      db.prepare("update resilience_gates set enabled=?, changed_at=?, changed_by=? where gate='wake_on_lan'").run(Number(on), clock(), user.email);
      writeAudit(db, user.email, "Wake gate changed", on ? "on" : "off");
    },
    securityEvents: () => db.prepare("select at, actor, action, detail from audit_log where action like '%fail%' or action like '%refus%' or action like '%revok%' or action like '%restor%' or action like '%gate%' or action like '%stop%' or action like '%denied%' or action like '%rate%' or action like 'Viewer%' or action like 'Incident%' or action like 'Rotation%' order by id desc limit 60").all().map((r) => ({ at: Number(r.at), actor: String(r.actor), action: String(r.action), detail: String(r.detail) })),
  };
}
export type ResilienceStore = ReturnType<typeof createResilienceStore>;
