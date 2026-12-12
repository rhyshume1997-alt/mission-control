import { z } from "zod";

/**
 * The desktop worker protocol. The desktop pulls work from Mission Control over the private network; Mission Control never
 * connects to the desktop for agent work. Every message is validated on both sides with these schemas.
 *
 * Authority: a worker credential only lets a worker report its resources and claim jobs that Mission Control has already
 * authorised. Each claimed job carries a short-lived lease; every write about the job (logs, checkpoints, the result) must
 * present that lease, and a lease that has expired, been revoked or been superseded is refused (fencing).
 */

export const executorIds = ["ollama", "opencode", "claude_code", "codex", "gemini", "grok", "chatgpt"] as const;
export type ExecutorId = (typeof executorIds)[number];
/** Executors that use the owner's own subscription sign-in. They only run jobs the owner started. */
export const subscriptionExecutors: readonly ExecutorId[] = ["claude_code", "codex", "gemini", "grok", "chatgpt"];
/** Executors that need the desktop GPU for a local model. */
export const gpuExecutors: readonly ExecutorId[] = ["ollama", "opencode"];
export const workerModes = ["Dev", "Everyday", "Gaming"] as const;
/** read_only: read files. research: read files and the web. develop: edit inside its own worktree. None runs a free shell. */
export const jobProfiles = ["read_only", "research", "develop"] as const;
export type JobProfile = (typeof jobProfiles)[number];

/** Executors whose CLI can pick up an earlier session by id (checked against each CLI's --help on 8 December 2026). */
export const resumableExecutors: readonly ExecutorId[] = ["claude_code", "codex", "gemini", "grok"];
/** The session id of every resumable tool is a UUID. Anything else (a path, a flag, shell characters) is refused. */
const sessionUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const validSessionId = (executor: string, id: unknown): id is string => typeof id === "string" && resumableExecutors.includes(executor as ExecutorId) && sessionUuid.test(id);
/** Names the stable per-project working folder a relay session lives in. The host's own project id, never a path. */
export const sessionKeySchema = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);
/**
 * The only access levels a session may be continued across: read-only and research jobs with no repository. A job may
 * continue a session only when its own level is the same or narrower than the original's.
 */
export const sessionAccessRank: Record<string, number> = { read_only: 1, research: 2 };

/**
 * What a job may do, told to the agent up front. Without it an agent asked to save a file tries, is refused (nobody can
 * approve a headless run), and some tools then end the turn with no answer (Grok Build did, 6 December 2026). The worker
 * enforces the limits either way; this only keeps the agent from wasting the run.
 */
export function accessNote(profile: JobProfile): string {
  if (profile === "develop") return "Access for this run: you may read and edit files in this repository's own branch. You cannot push, and shell commands are limited.";
  const web = profile === "research" ? "You may search the web and read web pages, and read files in this folder." : "You may read files in this folder. You have no web access.";
  return `Access for this run: ${web} You cannot create, edit or delete files, and you cannot run commands. Do not try; any such request is refused. Put your whole answer, including anything you were asked to save, in your final reply.`;
}
export type WorkerMode = (typeof workerModes)[number];

export const workerLimits = {
  promptChars: 40_000, messages: 64, messageChars: 40_000, logLinesPerBatch: 200, logLineChars: 2000, checkpointBytes: 4096,
  outputChars: 200_000, artefacts: 50, artefactBytes: 20 * 1024 * 1024, bodyBytes: 512 * 1024, leaseMs: 90_000, heartbeatMs: 15_000,
  enrolmentMs: 15 * 60_000, requestsPerMinute: 240, heartbeatsPerMinute: 60, startChecksPerMinute: 120, cancelNoticesPerMinute: 60, logBytesDefault: 2 * 1024 * 1024, logRowsTotal: 200_000,
};

const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}-[a-z0-9]{6,40}$`));
export const workerIdSchema = id("wk");
export const leaseIdSchema = id("ls");
const secretish = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/);
const nonNegative = z.number().int().min(0);
const modelName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/);

export const enrolRequest = z.strictObject({ token: secretish, name: z.string().regex(/^[A-Za-z0-9 ._-]{2,40}$/) });
export const enrolResponse = z.strictObject({ workerId: workerIdSchema, secret: secretish });

export const resourcesSchema = z.strictObject({
  ramFreeBytes: nonNegative,
  ramTotalBytes: nonNegative,
  /** Null when the GPU could not be read. Unknown is never treated as free. */
  vramFreeBytes: nonNegative.nullable(),
  vramTotalBytes: nonNegative.nullable(),
  gpuUtil: z.number().min(0).max(100).nullable(),
  mode: z.enum(workerModes),
  at: nonNegative,
});
export type Resources = z.infer<typeof resourcesSchema>;

export const executorInfo = z.strictObject({
  id: z.enum(executorIds),
  /** The version the executable reported when the worker started, or null when it could not be run. */
  version: z.string().max(80).nullable(),
  verified: z.boolean(),
  /** Why a tool that is set up is not usable right now, in plain words (for example "needs sign-in"). Absent when it is usable. */
  reason: z.string().max(120).optional(),
  models: z.array(modelName).max(32),
});
export type ExecutorInfo = z.infer<typeof executorInfo>;

/** One line of plain text from a stored reason. Controls and newlines cannot start a second log line. */
export function plainExecutorReason(reason: string | undefined): string | null {
  if (!reason) return null;
  const text = reason.replace(/[^\x20-\x7e]/g, " ").replace(/ +/g, " ").trim().slice(0, 120);
  return text || null;
}

/**
 * The worker log's phrase for one executor. The stored reason is appended only when the check did not pass.
 * A verified executor shows its version, and a reason on that row is not printed.
 */
export function executorLogPhrase(info: { id: string; verified: boolean; version: string | null; reason?: string }): string {
  if (info.verified) return `${info.id} ${info.version ?? "ok"}`;
  const why = plainExecutorReason(info.reason);
  return why ? `${info.id} not available: ${why}` : `${info.id} not available`;
}

/** The Agents page note. Empty when the executor passed its check. */
export function executorUnverifiedNote(info: { verified: boolean; reason?: string }): string {
  if (info.verified) return "";
  const why = plainExecutorReason(info.reason);
  return why ? ` (not verified: ${why})` : " (not verified)";
}

/** The character sheet's words for the same check. */
export function executorOfficeWords(info: { verified: boolean; reason?: string }): string {
  if (info.verified) return "installed, version checked";
  const why = plainExecutorReason(info.reason);
  return why ? `not verified: ${why}` : "not verified";
}

const leaseAuth = { leaseId: leaseIdSchema, leaseToken: secretish };

export const heartbeatRequest = z.strictObject({
  resources: resourcesSchema,
  executors: z.array(executorInfo).max(executorIds.length),
  /** Leases this worker is still working on. Each is renewed only if it is still valid. */
  running: z.array(z.strictObject(leaseAuth)).max(4),
});
export const heartbeatResponse = z.strictObject({
  /** Leases to stop at once because the owner cancelled them or the global stop is on. The worker reports the stop. */
  cancel: z.array(leaseIdSchema).max(8),
  /** Leases that are no longer valid (expired, revoked or superseded). The worker stops and publishes nothing more. */
  lost: z.array(leaseIdSchema).max(8),
  /** `validForMs` is the lease time granted, counted on Mission Control's clock; the worker counts it from when it asked. */
  renewed: z.array(z.strictObject({ leaseId: leaseIdSchema, expiresAt: nonNegative, validForMs: nonNegative })).max(4),
  /** The server asks the worker not to claim anything (global stop, gate closed or worker paused). */
  pauseClaims: z.boolean(),
});

/** An (executor, model) pair the worker has checked against its own free memory right now. */
export const admissiblePair = z.strictObject({ executor: z.enum(executorIds), model: modelName.nullable() });
/**
 * Protocol features a worker supports. Mission Control hands jobs only to workers that declare `start_check`: they ask
 * `jobs/start` immediately before launching a tool and again as soon as it runs. Older workers get no jobs until upgraded.
 */
/**
 * `claude_isolation_v1`: the worker launches read-only and research Claude Code jobs with the isolation flags (claudeIsolationArgs).
 * Work started from a desktop device on Claude Code is leased only to a worker that declares it.
 */
/** The turn limit approved for work started from a desktop device (shown in the proposal and bound in its digest). */
export const deviceWorkMaxTurns = 20;
export const workerCapabilities = ["start_check", "resume_sessions", "creative_workspace", "claude_isolation_v1"] as const;
export type WorkerCapability = (typeof workerCapabilities)[number];
export const claimRequest = z.strictObject({
  resources: resourcesSchema,
  admissible: z.array(admissiblePair).max(40),
  capabilities: z.array(z.enum(workerCapabilities)).max(8).optional(),
  /** What this worker really does to hold Claude Code to reading (a fingerprint of its own isolation code) and the Claude Code version it found. */
  policy: z.strictObject({ claude: z.string().regex(/^[0-9a-f]{64}$/), claudeVersion: z.string().max(80).nullable() }).optional(),
});

export const messageSchema = z.strictObject({ role: z.enum(["system", "user", "assistant"]), content: z.string().max(workerLimits.messageChars) });
export const checkpointPayload = z.record(z.string(), z.unknown()).refine((v) => Buffer.byteLength(JSON.stringify(v)) <= workerLimits.checkpointBytes, "checkpoint too large");
export const jobSchema = z.strictObject({
  taskId: z.string().regex(/^t-[a-z0-9-]{1,40}$/),
  attempt: z.number().int().min(1).max(10),
  ...leaseAuth,
  leaseExpiresAt: nonNegative,
  executor: z.enum(executorIds),
  model: modelName.nullable(),
  title: z.string().max(120),
  /** For command-line executors. */
  prompt: z.string().max(workerLimits.promptChars),
  /** For model executors. */
  messages: z.array(messageSchema).max(workerLimits.messages),
  workspace: z.strictObject({
    /** Project scope: the job's files live under this project only. */
    project: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
    /** An owner-approved repository id from the worker's own configuration, never a path. */
    repo: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/).nullable(),
    baseBranch: z.string().regex(/^[A-Za-z0-9._/-]{1,80}$/).refine((b) => !b.includes("..") && !b.startsWith("/") && !b.startsWith("-"), "invalid branch").nullable(),
    /**
     * Creative work in the owner's own video project. It names no path: the worker uses the one folder its own configuration
     * calls the creative workspace, or refuses. `renders` is whether the owner allowed Claude Code to start a render.
     */
    creative: z.strictObject({ renders: z.boolean() }).optional(),
  }),
  limits: z.strictObject({ timeoutMs: z.number().int().min(5_000).max(3_600_000), maxOutputChars: z.number().int().min(100).max(workerLimits.outputChars), maxLogBytes: z.number().int().min(1024).max(16 * 1024 * 1024) }),
  ownerInitiated: z.boolean(),
  /**
   * What the job may do. read_only: read and search the files, nothing else. develop: also edit files and run the
   * worker's allow-listed test commands, only inside the job's own git worktree. Never more than the worker's own config allows.
   */
  profile: z.enum(jobProfiles).optional(),
  /** Work started from a desktop device: the most turns the tool may take, fixed when the owner approved it. The worker uses the smaller of this and its own limit. */
  maxTurns: z.number().int().min(1).max(200).optional(),
  /** The last checkpoint of an earlier attempt, so interrupted work can continue (for example a Claude Code session id). */
  resume: checkpointPayload.nullable(),
  /**
   * A relay follow-up in an Ozo project. `sessionKey` names the project's stable working folder for this tool, so the tool's
   * own session store can find an earlier session. `resumeSessionId` is the tool's real earlier session, looked up by Mission
   * Control and never taken from a request. Only read-only and research jobs with no repository carry either.
   */
  sessionKey: sessionKeySchema.optional(),
  resumeSessionId: z.string().max(64).optional(),
}).superRefine((job, ctx) => {
  if (job.workspace.creative && (job.executor !== "claude_code" || job.profile !== "develop" || job.workspace.repo !== null || !job.ownerInitiated || job.sessionKey || job.resumeSessionId)) ctx.addIssue({ code: "custom", path: ["workspace", "creative"], message: "creative work is Claude Code, develop access, owner-started, no repository and no session" });
  if (job.resumeSessionId !== undefined && !validSessionId(job.executor, job.resumeSessionId)) ctx.addIssue({ code: "custom", path: ["resumeSessionId"], message: "invalid session id for this tool" });
  if (job.resumeSessionId !== undefined && !job.sessionKey) ctx.addIssue({ code: "custom", path: ["sessionKey"], message: "a resumed session needs its folder key" });
  if ((job.sessionKey || job.resumeSessionId) && (job.workspace.repo !== null || job.profile === "develop")) ctx.addIssue({ code: "custom", path: ["sessionKey"], message: "only read-only and research jobs with no repository continue a session" });
});
export type Job = z.infer<typeof jobSchema>;
export const claimResponse = z.strictObject({ job: jobSchema.nullable(), retryAfterMs: z.number().int().min(0).max(600_000) });

export const logAppend = z.strictObject({ ...leaseAuth, seq: z.number().int().min(0).max(1_000_000), lines: z.array(z.string().max(workerLimits.logLineChars)).min(1).max(workerLimits.logLinesPerBatch) });
export const writeResponse = z.strictObject({ ok: z.literal(true), cancel: z.boolean() });
export const checkpointRequest = z.strictObject({ ...leaseAuth, payload: checkpointPayload });
/**
 * The worker's last check with Mission Control immediately before it launches a tool. Refused (409) when the task was
 * cancelled, the global stop or a pause is on, or the lease has run out; the worker then launches nothing.
 */
export const startRequest = z.strictObject({ ...leaseAuth });
export const startResponse = z.strictObject({ ok: z.literal(true), expiresAt: z.number().int().min(0), validForMs: z.number().int().min(0) });

export const artefactSchema = z.strictObject({
  path: z.string().max(200).refine((p) => safeArtefactPath(p) !== null, "unsafe artefact path"),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().min(0).max(workerLimits.artefactBytes),
  mime: z.string().regex(/^[a-z]+\/[a-z0-9.+-]{1,60}$/),
});
export type Artefact = z.infer<typeof artefactSchema>;
export const usageSchema = z.strictObject({ inputTokens: nonNegative.nullable(), outputTokens: nonNegative.nullable(), source: z.enum(["subscription", "local", "api"]) });
export type Usage = z.infer<typeof usageSchema>;
export const completeRequest = z.strictObject({ ...leaseAuth, output: z.string().max(workerLimits.outputChars), usage: usageSchema, artefacts: z.array(artefactSchema).max(workerLimits.artefacts) });
export const failRequest = z.strictObject({ ...leaseAuth, reason: z.string().min(1).max(300), retryable: z.boolean() });

/**
 * A safe artefact path: relative, forward slashes, no `..`, no drive letter, no leading slash or dot, limited characters.
 * Returns the normalised path or null.
 */
export function safeArtefactPath(path: string): string | null {
  if (!path || path.length > 200) return null;
  if (path.includes("\\") || path.includes("\0")) return null;
  if (/^[A-Za-z]:/.test(path) || path.startsWith("/")) return null;
  const parts = path.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || part.startsWith(".")) return null;
    if (!/^[A-Za-z0-9 _.-]{1,80}$/.test(part)) return null;
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(part)) return null;
  }
  return parts.join("/");
}

export const mimeByExtension: Record<string, string> = {
  txt: "text/plain", md: "text/markdown", json: "application/json", html: "text/html", css: "text/css", js: "text/javascript", ts: "text/plain",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml", pdf: "application/pdf", csv: "text/csv",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
export const mimeFor = (path: string) => mimeByExtension[path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
