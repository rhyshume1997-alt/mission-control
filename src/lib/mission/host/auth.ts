import type { DatabaseSync } from "node:sqlite";
import { hashPassword, hashToken, newToken, verifyPassword } from "./crypto.ts";
import type { HostConfig } from "./config.ts";

export type Role = "operator" | "viewer";

export type SessionUser = {
  id: string;
  email: string;
  role: Role;
  sessionId: string;
  expiresAt: number;
  preview: boolean;
};

type UserRow = {
  id: string;
  email: string;
  password_hash: string;
  role: Role;
};

let dummyHash: string | null = null;

function dummyPasswordHash(): string {
  dummyHash ??= hashPassword("not-a-real-password");
  return dummyHash;
}

export function ensureOperator(db: DatabaseSync, config: HostConfig): void {
  if (!config.operatorPassword) return;
  const existing = db.prepare("select id from users where email = ?").get(config.operatorEmail) as
    | { id: string }
    | undefined;
  if (existing) return;
  db.prepare(
    "insert into users (id, email, password_hash, role, created_at) values (?, ?, ?, 'operator', ?)",
  ).run(crypto.randomUUID(), config.operatorEmail, hashPassword(config.operatorPassword), Date.now());
  writeAudit(db, config.operatorEmail, "Operator bootstrapped", "Password was set from the environment");
}

export function writeAudit(db: DatabaseSync, actor: string, action: string, detail: string): void {
  db.prepare("insert into audit_log (at, actor, action, detail) values (?, ?, ?, ?)").run(
    Date.now(),
    actor.slice(0, 120),
    action.slice(0, 80),
    detail.slice(0, 240),
  );
}

export function authenticate(
  db: DatabaseSync,
  email: string,
  password: string,
): { ok: true; user: UserRow } | { ok: false } {
  const normalized = email.trim().toLowerCase();
  const row = db.prepare("select id, email, password_hash, role from users where email = ?").get(normalized) as
    | UserRow
    | undefined;
  const hash = row?.password_hash ?? dummyPasswordHash();
  const matches = verifyPassword(password, hash);
  if (!row || !matches) return { ok: false };
  return { ok: true, user: row };
}

export function openSession(
  db: DatabaseSync,
  userId: string,
  sessionMs: number,
  userAgent: string,
): { token: string; expiresAt: number } {
  const token = newToken();
  const expiresAt = Date.now() + sessionMs;
  db.prepare(
    "insert into sessions (id, user_id, token_hash, expires_at, created_at, user_agent) values (?, ?, ?, ?, ?, ?)",
  ).run(crypto.randomUUID(), userId, hashToken(token), expiresAt, Date.now(), userAgent.slice(0, 200));
  return { token, expiresAt };
}

export function sessionFromToken(db: DatabaseSync, token: string | null, now = Date.now()): SessionUser | null {
  if (!token) return null;
  const row = db
    .prepare(
      `select s.id as session_id, s.expires_at, u.id, u.email, u.role
       from sessions s join users u on u.id = s.user_id
       where s.token_hash = ?`,
    )
    .get(hashToken(token)) as
    | { session_id: string; expires_at: number; id: string; email: string; role: Role }
    | undefined;
  if (!row) return null;
  if (row.expires_at <= now) {
    db.prepare("delete from sessions where id = ?").run(row.session_id);
    return null;
  }
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    sessionId: row.session_id,
    expiresAt: row.expires_at,
    preview: row.email === "preview@localhost",
  };
}

export function destroySession(db: DatabaseSync, sessionId: string): void {
  db.prepare("delete from sessions where id = ?").run(sessionId);
}

export function createUser(
  db: DatabaseSync,
  email: string,
  password: string,
  role: Role,
): { ok: true; id: string } | { ok: false; error: string } {
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(normalized) || normalized.length > 120) {
    return { ok: false, error: "Email is not valid" };
  }
  if (password.length < 10 || password.length > 200) {
    return { ok: false, error: "Password must be 10 to 200 characters" };
  }
  const id = crypto.randomUUID();
  try {
    db.prepare(
      "insert into users (id, email, password_hash, role, created_at) values (?, ?, ?, ?, ?)",
    ).run(id, normalized, hashPassword(password), role, Date.now());
  } catch {
    return { ok: false, error: "That email is already registered" };
  }
  return { ok: true, id };
}

export function ensurePreviewUser(db: DatabaseSync): UserRow {
  const existing = db
    .prepare("select id, email, password_hash, role from users where email = ?")
    .get("preview@localhost") as UserRow | undefined;
  if (existing) return existing;
  const id = crypto.randomUUID();
  const passwordHash = hashPassword(newToken());
  db.prepare(
    "insert into users (id, email, password_hash, role, created_at) values (?, 'preview@localhost', ?, 'operator', ?)",
  ).run(id, passwordHash, Date.now());
  return { id, email: "preview@localhost", password_hash: passwordHash, role: "operator" };
}

const attempts = new Map<string, { hits: number; start: number }>();

export function loginAllowed(bucket: string, now = Date.now()): boolean {
  const windowMs = 15 * 60 * 1000;
  const row = attempts.get(bucket);
  if (!row || now - row.start > windowMs) return true;
  return row.hits < 8;
}

export function recordLoginFailure(bucket: string, now = Date.now()): void {
  const windowMs = 15 * 60 * 1000;
  const row = attempts.get(bucket);
  if (!row || now - row.start > windowMs) {
    attempts.set(bucket, { hits: 1, start: now });
    return;
  }
  row.hits += 1;
}

export function clearLoginFailures(bucket: string): void {
  attempts.delete(bucket);
}
