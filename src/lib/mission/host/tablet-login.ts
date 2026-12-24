import type { DatabaseSync } from "node:sqlite";
import { createUser, writeAudit, type SessionUser } from "./auth.ts";
import { verifyPassword } from "./crypto.ts";
import { TABLET_ACCOUNT } from "../tablet/login.ts";

/**
 * The tablet's own login: one fixed account the owner switches on from Settings with a password of its choosing.
 * It is stored as a viewer, but a viewer can read more than a wall screen should, so the router asks `tabletMay` before
 * anything else and refuses every request that is not listed here.
 */
const ALLOWED = new Set([
  "GET /api/v1/tablet/feed",
  "GET /api/v1/auth/session",
  "GET /api/v1/health",
  "POST /api/v1/auth/login",
  "POST /api/v1/auth/logout",
]);

export const isTablet = (user: SessionUser | null): boolean => user?.email === TABLET_ACCOUNT;
export const tabletMay = (method: string, path: string): boolean => ALLOWED.has(`${method} ${path}`);

const find = (db: DatabaseSync) => db.prepare("select id, created_at from users where email = ?").get(TABLET_ACCOUNT) as { id: string; created_at: number } | undefined;

export function tabletLogin(db: DatabaseSync, now = Date.now()): { exists: boolean; setAt: number | null; signedIn: number } {
  const row = find(db);
  if (!row) return { exists: false, setAt: null, signedIn: 0 };
  const { n } = db.prepare("select count(*) as n from sessions where user_id = ? and expires_at > ?").get(row.id, now) as { n: number };
  return { exists: true, setAt: row.created_at, signedIn: n };
}

function drop(db: DatabaseSync): boolean {
  const row = find(db);
  if (!row) return false;
  db.prepare("delete from sessions where user_id = ?").run(row.id);
  db.prepare("delete from users where id = ?").run(row.id);
  return true;
}

function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("begin immediate");
  try { const value = run(); db.exec("commit"); return value; } catch (error) { db.exec("rollback"); throw error; }
}

/** Creates the login, or replaces its password. Either way every tablet already signed in is signed out. */
export function setTabletLogin(db: DatabaseSync, password: string, owner: SessionUser): { ok: true } | { ok: false; error: "password_length" | "same_as_owner" } {
  if (password.length < 10 || password.length > 200) return { ok: false, error: "password_length" };
  // The owner's password typed into a shared screen would hand over the whole of Mission Control.
  const { password_hash } = db.prepare("select password_hash from users where id = ?").get(owner.id) as { password_hash: string };
  if (verifyPassword(password, password_hash)) return { ok: false, error: "same_as_owner" };
  transaction(db, () => {
    const replaced = drop(db);
    const made = createUser(db, TABLET_ACCOUNT, password, "viewer");
    if (!made.ok) throw new Error(made.error);
    writeAudit(db, owner.email, replaced ? "Tablet password changed" : "Tablet login created", "View only");
  });
  return { ok: true };
}

export function removeTabletLogin(db: DatabaseSync, owner: SessionUser): boolean {
  return transaction(db, () => {
    const dropped = drop(db);
    if (dropped) writeAudit(db, owner.email, "Tablet login removed", "Every tablet signed out");
    return dropped;
  });
}
