import { appendFileSync } from "node:fs";
import type { ExecutorId, Job, JobProfile } from "../../src/lib/mission/workers/protocol.ts";
import { secretPatterns } from "../../src/lib/mission/agents/handover.ts";
import { resolveInside } from "./config.ts";

/**
 * Security events: a structured record each time an executor reports that it refused something an agent tried (a read
 * outside the job's folder, a denied tool). The refusal is the protection working; the record is so it is never lost in
 * a log tail. Kept for later use by Sys, the planned security character.
 *
 * Written append-only, one JSON object per line, to `security-events.jsonl` in the worker's data folder. Nothing is ever
 * rewritten or deleted here. The reported text is cleaned, redacted and clipped; no secret is ever written.
 */
export const securityEventsFile = "security-events.jsonl";
export const securityLimits = { actionChars: 300 };

export type SecurityEvent = {
  /** Format version. */
  v: 1;
  /** ISO 8601 time the worker saw the refusal. */
  at: string;
  workerId: string | null;
  taskId: string;
  attempt: number;
  executor: ExecutorId;
  kind: "permission_refused";
  /** What was refused, as the executor reported it: cleaned, redacted and clipped. */
  action: string;
  /** The job's access profile (null when the job named none, which the worker treats as read-only). */
  profile: JobProfile | null;
};

const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");
/** Removes terminal colour codes and control characters, collapses whitespace, redacts anything secret-shaped and clips. */
export function cleanAction(raw: string, secrets: string[] = []): string {
  let s = raw.replace(ansi, "");
  s = [...s].map((c) => { const code = c.charCodeAt(0); return code < 32 || code === 127 ? " " : c; }).join("").replace(/\s+/g, " ").trim();
  for (const secret of secrets) if (secret) s = s.split(secret).join("[redacted]");
  for (const p of secretPatterns) s = s.replace(new RegExp(p.source, p.flags.includes("g") ? p.flags : `${p.flags}g`), "[redacted]");
  return s.length > securityLimits.actionChars ? `${s.slice(0, securityLimits.actionChars)}…` : s;
}

export function securityEvent(input: { workerId: string | null; job: Pick<Job, "taskId" | "attempt" | "executor" | "profile">; action: string; secrets?: string[]; now?: Date }): SecurityEvent {
  return {
    v: 1, at: (input.now ?? new Date()).toISOString(), workerId: input.workerId, taskId: input.job.taskId, attempt: input.job.attempt,
    executor: input.job.executor, kind: "permission_refused", action: cleanAction(input.action, input.secrets) || "(not described)", profile: input.job.profile ?? null,
  };
}

/** Appends one event as a line of JSON. The path is resolved inside the worker's data folder. */
export function appendSecurityEvent(dataDir: string, event: SecurityEvent): void {
  appendFileSync(resolveInside(dataDir, securityEventsFile), `${JSON.stringify(event)}\n`, { encoding: "utf8", mode: 0o600 });
}
