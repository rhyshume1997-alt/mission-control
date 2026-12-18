import { pipeName, voiceSlot } from "./voice-slot.ts";
import { execFileSync } from "node:child_process";
import { restrictedExecutors } from "../../src/lib/mission/workers/delegation-clearance.ts";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { admit } from "../../src/lib/mission/workers/admission.ts";
import { executorLogPhrase, gpuExecutors, workerLimits, type ExecutorInfo, type Job, type Resources } from "../../src/lib/mission/workers/protocol.ts";
import { collectArtefacts } from "./artefacts.ts";
import { ServerError, type Client } from "./client.ts";
import type { WorkerConfig } from "./config.ts";
import { emptyHooksDir, jobEnv } from "./env.ts";
import { claudePolicyFingerprint, ExecError, type Executor } from "./executors.ts";
import { appendSecurityEvent, securityEvent } from "./security-events.ts";
import type { Probe } from "./resources.ts";
import { NotLaunched } from "./process.ts";
import { WorkspaceError, creativeFilesNote, creativeRun, jobDirs, prepareWorktree, stableSessionDir } from "./workspace.ts";
import { creativeWorkNote } from "../../src/lib/mission/workspace/creative.ts";
import type { AskRunner } from "./ask.ts";

type StopReason = "cancelled" | "lease_lost" | "shutdown";
type RunningJob = { job: Job; ac: AbortController; localDeadline: number; done: Promise<void> };

export type WorkerDeps = {
  config: WorkerConfig;
  dataDir: string;
  client: Client;
  executors: Executor[];
  probe: Probe;
  heartbeatMs?: number;
  /** The worker's own activity log (console in normal use). */
  say?: (line: string) => void;
  /** The environment jobs are filtered from. Defaults to the worker's own. */
  baseEnv?: NodeJS.ProcessEnv;
  /** Ozo Ask: tool-less questions, polled on their own timer, apart from jobs. */
  ask?: AskRunner;
  askPollMs?: number;
};

const LEASE_MARGIN_MS = 5_000;

/**
 * Mission Control said no at the last check before launch (cancelled, stopped, paused or the lease ran out), or the
 * worker's own reading of the lease ran out before launch. Nothing ran.
 */
class StartRefused extends Error {}
/** A local deadline from a lease answer: counted from when the request was sent, so it never overstates the time left. */
const deadlineFrom = (sentAt: number, validForMs: number) => sentAt + validForMs - LEASE_MARGIN_MS;

/** Splits, trims and redacts lines, then sends them in batches. Stops for good once the lease is lost. */
function createLogBatcher(client: Client, job: Job, secrets: string[], onStop: (why: StopReason) => void) {
  const lease = { leaseId: job.leaseId, leaseToken: job.leaseToken };
  let seq = 0;
  let queue: string[] = [];
  let bytes = 0;
  let capped = false;
  let lost = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<void> = Promise.resolve();
  const redact = (s: string) => secrets.reduce((acc, secret) => (secret ? acc.split(secret).join("[redacted]") : acc), s).replace(/\b(sk-[A-Za-z0-9_-]{16,})\b/g, "[redacted]");

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  async function send(lines: string[], final: boolean) {
    const s = seq++;
    for (let attempt = 0; attempt < 3 && !lost; attempt++) {
      try {
        const r = await client.log({ ...lease, seq: s, lines });
        if (r.cancel) onStop("cancelled");
        return;
      } catch (error) {
        if (error instanceof ServerError && (error.leaseLost || error.unauthorised)) { lost = true; onStop("lease_lost"); return; }
        if (error instanceof ServerError && error.cancel.includes(job.leaseId)) { onStop("cancelled"); return; }
        // Rate limited: wait as asked rather than adding to the load. Logs never share an allowance with the heartbeat
        // or the start check, so waiting here cannot delay a cancel.
        // The last flush of a job that is ending does not hold the job up for long: it tries briefly, then gives up.
        await sleep(error instanceof ServerError && error.status === 429 && !final ? 30_000 : 1000 * (attempt + 1));
      }
    }
  }
  /** Sends what is queued. A timed flush spaces batches a second apart; the final flush sends at once. */
  function flush(final = true): Promise<void> {
    if (timer) { clearTimeout(timer); timer = null; }
    chain = chain.then(async () => {
      while (queue.length && !lost) {
        const batch = queue.slice(0, workerLimits.logLinesPerBatch);
        queue = queue.slice(batch.length);
        await send(batch, final);
        if (!final && queue.length) await sleep(1000);
      }
      if (lost) queue = [];
    });
    return chain;
  }
  let lastBlank = false;
  return {
    push(line: string) {
      if (lost || capped) return;
      // A run of blank lines is kept as one: it carries nothing, and every line counts towards the job's log limit.
      const blank = line.trim() === "";
      if (blank && lastBlank) return;
      lastBlank = blank;
      for (let i = 0; i < Math.max(1, line.length); i += workerLimits.logLineChars) {
        const piece = redact(line.slice(i, i + workerLimits.logLineChars));
        bytes += Buffer.byteLength(piece) + 1;
        if (bytes > job.limits.maxLogBytes) { capped = true; queue.push("[log limit reached on the worker]"); break; }
        queue.push(piece);
      }
      if (!timer) timer = setTimeout(() => void flush(false), 1000);
    },
    flush: () => flush(true),
    /** Drops anything unsent and refuses further lines (the lease is gone). */
    close() {
      if (timer) { clearTimeout(timer); timer = null; }
      lost = true;
      queue = [];
    },
    get lost() { return lost; },
  };
}

export function createWorker(deps: WorkerDeps) {
  const heartbeatMs = deps.heartbeatMs ?? workerLimits.heartbeatMs;
  const say = deps.say ?? (() => undefined);
  const advertised = ["start_check", "resume_sessions", "creative_workspace", "claude_isolation_v1"] as const;
  /** One line the owner can read in worker.log to confirm which build is running: no secrets, only the commit, the Claude Code version and the capabilities. */
  const identity = () => workerIdentityLine(workerCommit(), infos.find((i) => i.id === "claude_code")?.version ?? null, advertised);
  let announced = false;
  const running = new Map<string, RunningJob>();
  let infos: ExecutorInfo[] = [];
  let pauseClaims = false;
  let stopped = false;
  let lastResources: Resources | null = null;
  let wake: (() => void) | null = null;
  const voice = voiceSlot(() => stopped || running.size > 0, deps.probe);
  const hooksDir = emptyHooksDir(deps.dataDir);

  const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); signal.removeEventListener("abort", done); wake = null; resolve(); }
    wake = done;
    signal.addEventListener("abort", done, { once: true });
  });

  async function refreshInfo() {
    const env = jobEnv({ tempDir: deps.dataDir, emptyHooksDir: hooksDir, source: deps.baseEnv });
    infos = await Promise.all(deps.executors.map((e) => e.info(env, deps.dataDir)));
    say(`Executors: ${infos.map((i) => executorLogPhrase(i)).join(", ") || "none enabled"}`);
  }

  /** The (executor, model) pairs this desktop could start right now. Subscription CLIs are offered for owner-started jobs only; the server and the executor both check that again. */
  function admissiblePairs(resources: Resources) {
    const now = Date.now();
    const runningList = [...running.values()].map((r) => ({ executor: r.job.executor }));
    const pairs: { executor: ExecutorInfo["id"]; model: string | null }[] = [];
    for (const info of infos) {
      if (!info.verified) continue;
      const models = gpuExecutors.includes(info.id) ? info.models : [null];
      for (const model of models) {
        if (admit({ executor: info.id, model, ownerInitiated: true, resources, running: runningList, now }).ok) pairs.push({ executor: info.id, model });
      }
    }
    return pairs.slice(0, 40);
  }

  function stopJob(leaseId: string, why: StopReason) {
    const r = running.get(leaseId);
    if (r && !r.ac.signal.aborted) {
      say(`Stopping ${r.job.taskId} (${why.replace("_", " ")})`);
      r.ac.abort(why);
    }
  }

  async function heartbeat() {
    try {
      const resources = await deps.probe();
      lastResources = resources;
      const sentAt = Date.now();
      const reply = await deps.client.heartbeat({ resources, executors: infos, running: [...running.values()].map((r) => ({ leaseId: r.job.leaseId, leaseToken: r.job.leaseToken })) });
      pauseClaims = reply.pauseClaims;
      // At the first successful registration, and again after any failure, so the log shows which build is connected.
      if (!announced) { announced = true; say(identity()); }
      for (const leaseId of reply.cancel) stopJob(leaseId, "cancelled");
      for (const leaseId of reply.lost) stopJob(leaseId, "lease_lost");
      for (const renewal of reply.renewed) {
        const r = running.get(renewal.leaseId);
        if (r) r.localDeadline = Math.max(r.localDeadline, deadlineFrom(sentAt, renewal.validForMs));
      }
    } catch (error) {
      // A rate-limited reply still names the jobs that were cancelled or stopped (Mission Control keeps an allowance for that).
      if (error instanceof ServerError) for (const leaseId of error.cancel) stopJob(leaseId, "cancelled");
      if (error instanceof ServerError && error.unauthorised) {
        say("Mission Control refused this worker's credential. Stopping; enrol again if it was revoked by mistake.");
        stopped = true;
        for (const id of running.keys()) stopJob(id, "lease_lost");
        wake?.();
      } else { announced = false; say(`Heartbeat failed: ${error instanceof Error ? error.message : String(error)}`); }
    }
    // If renewals stop arriving, stop the job before its lease runs out, so nothing runs without authority.
    for (const [id, r] of running) if (Date.now() > r.localDeadline) stopJob(id, "lease_lost");
  }

  async function execute(job: Job, ac: AbortController) {
    const lease = { leaseId: job.leaseId, leaseToken: job.leaseToken };
    const stop = (why: StopReason) => { if (!ac.signal.aborted) ac.abort(why); };
    const secrets = [deps.config.secret ?? "", job.leaseToken];
    const logger = createLogBatcher(deps.client, job, secrets, stop);
    // A refusal reported by the executor: a durable local record (append-only JSONL in the data folder) and a clear line
    // in the step's log, which the server keeps with the execution's history.
    const refused = (action: string) => {
      const event = securityEvent({ workerId: deps.config.workerId, job, action, secrets });
      logger.push(`Security: permission refused: ${event.action}`);
      try { appendSecurityEvent(deps.dataDir, event); } catch (error) { say(`Could not record a security event for ${job.taskId}: ${error instanceof Error ? error.message : String(error)}`); }
    };
    /** `evenIfClosed`: sent although the log is closed (the lease may still be live on Mission Control's side). */
    const publish = async (fn: () => Promise<unknown>, evenIfClosed = false) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        if (logger.lost && !evenIfClosed) return;
        try { await fn(); return; } catch (error) {
          if (error instanceof ServerError) { say(`Mission Control refused the result for ${job.taskId}: ${error.code}`); return; }
          await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        }
      }
    };
    try {
      const executor = deps.executors.find((e) => e.id === job.executor);
      if (!executor) throw new ExecError(`${job.executor} is not enabled on this worker`, false);
      // Whatever the resources say (or if none has been read yet): Codex, Gemini and Grok cannot be held to reading only, so this worker never launches them.
      if (restrictedExecutors.includes(job.executor)) throw new ExecError(`${job.executor} is not cleared to be given work, so it was not started`, false);
      const verdict = lastResources ? admit({ executor: job.executor, model: job.model, ownerInitiated: job.ownerInitiated, resources: lastResources, running: [...running.values()].filter((r) => r.job.leaseId !== job.leaseId).map((r) => ({ executor: r.job.executor })), now: Date.now() }) : { ok: true as const };
      if (!verdict.ok) throw new ExecError(verdict.reason, verdict.defer);
      const dirs = jobDirs(deps.dataDir, job);
      const env = (extra?: Record<string, string>) => jobEnv({ tempDir: dirs.tmp, emptyHooksDir: hooksDir, extra, source: deps.baseEnv });
      // The coding CLIs work in a checkout of the repository. Gemini and Grok were missing here at first, so they started in
      // an empty folder and could not see the code (found 6 December 2026).
      const needsRepo = job.executor === "claude_code" || job.executor === "codex" || job.executor === "gemini" || job.executor === "grok" || job.executor === "opencode";
      // A relay job in an Ozo project (read-only or research, no repository) works in a stable folder for its project and tool,
      // so the tool's own session store can find an earlier session there. Other jobs keep their own per-task folder.
      const stable = stableSessionDir(deps.dataDir, job);
      // Creative work (from Ozo) runs in the one folder this worker's own configuration names, or is refused. The job names no path.
      const creative = job.workspace.creative ? creativeRun(deps.config, job) : null;
      if (creative) logger.push(`Creative work: ${creative.subfolder} in the creative workspace; renders ${creative.renders ? "allowed by the owner" : "not allowed"}`);
      const cwd = creative?.project ?? stable?.dir ?? (needsRepo ? await prepareWorktree(deps.config, job, dirs, env()) : null) ?? dirs.sandbox;
      const entry = running.get(job.leaseId);
      // The last check before launch, made by the executor immediately before it spawns (after the checkout and anything
      // else it prepares). A claim can be in transit while the owner cancels or stops, or the lease can run out meanwhile.
      // Nothing is launched unless Mission Control confirms, and the time allowed counts from the lease it grants then.
      let authorised = false;
      const authorise = async (): Promise<number> => {
        if (ac.signal.aborted) throw new ExecError("stopped", false);
        if (entry && Date.now() > entry.localDeadline) throw new StartRefused("lease_lost");
        const sentAt = Date.now();
        let grant: { validForMs: number };
        try {
          grant = await deps.client.start(lease);
        } catch (error) {
          if (error instanceof ServerError && (error.leaseLost || error.unauthorised)) throw new StartRefused(error.code);
          throw new ExecError(`could not confirm the start with Mission Control (${error instanceof Error ? error.message : String(error)})`, true);
        }
        const notAfter = deadlineFrom(sentAt, grant.validForMs);
        if (entry) entry.localDeadline = notAfter;
        // Checked again after the wait: the answer may have taken longer than the lease it granted.
        if (ac.signal.aborted) throw new ExecError("stopped", false);
        if (Date.now() > notAfter) throw new StartRefused("lease_lost");
        authorised = true;
        if (!logger.lost) logger.push(`Started ${job.executor}${job.model ? ` (${job.model})` : ""}, attempt ${job.attempt}`);
        return notAfter;
      };
      // As soon as the tool is running, ask again: a stop committed while the first answer was in transit is seen within
      // one round trip and the process tree is killed. A busy or failing server (429, 5xx, no answer) is asked again with
      // a short back-off; if the start cannot be confirmed within one heartbeat interval, the tool is stopped.
      const launched = () => {
        const bound = Date.now() + heartbeatMs;
        void (async () => {
          for (let wait = 250; !ac.signal.aborted; wait = Math.min(wait * 2, 4000)) {
            try {
              await deps.client.start(lease);
              return;
            } catch (error) {
              if (error instanceof ServerError && (error.leaseLost || error.unauthorised)) {
                say(`Mission Control refused ${job.taskId} just after launch (${error.code.replace("_", " ")}); stopping it`);
                stop(error.code === "cancelled" ? "cancelled" : "lease_lost");
                return;
              }
              if (error instanceof ServerError && error.cancel.includes(job.leaseId)) { stop("cancelled"); return; }
              if (Date.now() + wait > bound) {
                say(`Mission Control could not confirm ${job.taskId} just after launch (${error instanceof Error ? error.message : String(error)}); stopping it`);
                stop("lease_lost");
                return;
              }
              await new Promise((r) => setTimeout(r, wait));
            }
          }
        })();
      };
      const result = await executor.run({
        // The worker adds the name of this run's subfolder after the brief (the brief itself is what the owner approved).
        job: creative ? { ...job, prompt: `${job.prompt}${creativeWorkNote(creative.subfolder, creative.work, creative.renders)}` } : job,
        dirs, cwd, env, ...(creative ? { creative } : {}), ...(stable ? { sessionFolderExisted: stable.existed } : {}), signal: ac.signal, log: (line) => logger.push(line), refused, authorise, launched,
        checkpoint: async (payload) => {
          if (logger.lost || ac.signal.aborted || !authorised) return;
          try {
            const r = await deps.client.checkpoint({ ...lease, payload });
            if (r.cancel) stop("cancelled");
          } catch (error) {
            if (error instanceof ServerError && error.leaseLost) stop("lease_lost");
          }
        },
      });
      if (ac.signal.aborted) throw new ExecError("stopped", false);
      // For creative work, say where the files are. Paths only: nothing is copied or uploaded.
      if (creative) result.output = `${creativeFilesNote(creative)}${result.output}`.slice(0, job.limits.maxOutputChars + 20_000);
      const { artefacts, skipped } = await collectArtefacts(dirs.out);
      for (const s of skipped) logger.push(`Not reported as an artefact: ${s}`);
      logger.push(`Finished: ${result.output.length} characters, ${artefacts.length} artefact(s)`);
      await logger.flush();
      if (ac.signal.aborted) throw new ExecError("stopped", false);
      await publish(() => deps.client.complete({ ...lease, output: result.output, usage: result.usage, artefacts }));
      say(`Completed ${job.taskId}`);
    } catch (error) {
      if (error instanceof NotLaunched && error.reason === "lease_expired") {
        // Nothing ran. The lease may still be valid on Mission Control's side, so the task is handed back for a retry
        // (closing the log first must not stop that report: it was skipped until the RC3 review found it).
        logger.close();
        await publish(() => deps.client.fail({ ...lease, reason: "the worker's lease could have run out before the tool was launched; nothing ran", retryable: true }), true);
        say(`Not started ${job.taskId}: its lease could have run out before launch`);
        return;
      }
      if (error instanceof StartRefused) {
        // Mission Control has already settled the task (cancelled, stopped, paused or expired); there is nothing to publish.
        logger.close();
        say(`Not started ${job.taskId}: Mission Control refused the start (${error.message.replace("_", " ")})`);
        return;
      }
      const why = ac.signal.aborted ? (ac.signal.reason as StopReason) : null;
      if (why === "lease_lost" || logger.lost) {
        logger.close();
        say(`Lease lost for ${job.taskId}; nothing more is published for it`);
        return;
      }
      const message = why === "cancelled" ? "cancelled by Mission Control"
        : why === "shutdown" ? "the worker shut down"
        : error instanceof Error ? error.message : String(error);
      const retryable = why === "shutdown" ? true : why === "cancelled" ? false
        : error instanceof ExecError ? error.retryable : !(error instanceof WorkspaceError);
      logger.push(`Failed: ${message}`);
      await logger.flush();
      if (logger.lost) { say(`Lease lost for ${job.taskId}; nothing more is published for it`); return; }
      await publish(() => deps.client.fail({ ...lease, reason: message.slice(0, 300) || "failed", retryable }));
      say(`Failed ${job.taskId}: ${message}`);
    }
  }

  /** `askedAt` is when the claim was sent: the lease was granted after it, so counting from it never overstates the time left. */
  function start(job: Job, askedAt: number) {
    const ac = new AbortController();
    const entry = { job, ac, localDeadline: askedAt + workerLimits.leaseMs - LEASE_MARGIN_MS } as RunningJob;
    running.set(job.leaseId, entry);
    say(`Claimed ${job.taskId} attempt ${job.attempt} for ${job.executor}`);
    entry.done = execute(job, ac).finally(() => { running.delete(job.leaseId); wake?.(); });
  }

  return {
    heartbeat,
    refreshInfo,
    admissiblePairs,
    running: () => [...running.values()].map((r) => ({ taskId: r.job.taskId, executor: r.job.executor, leaseId: r.job.leaseId })),
    /** One claim attempt. Returns how long to wait before the next one. */
    async claimOnce(): Promise<number> {
      if (stopped || pauseClaims || running.size >= 2) return heartbeatMs;
      if (!voice.begin()) return heartbeatMs;
      try {
        const resources = await deps.probe();
        lastResources = resources;
        const pairs = admissiblePairs(resources);
        if (!pairs.length) return heartbeatMs;
        const askedAt = Date.now();
        const reply = await deps.client.claim({ resources, admissible: pairs, capabilities: [...advertised], policy: { claude: claudePolicyFingerprint(), claudeVersion: infos.find((i) => i.id === "claude_code")?.version ?? null } });
        if (reply.job) { start(reply.job, askedAt); return 1000; }
        return Math.max(1000, reply.retryAfterMs);
      } finally { voice.end(); }
    },
    /** Runs until the signal aborts or the credential is refused. Idle between claims; never a busy loop. */
    async run(signal: AbortSignal): Promise<void> {
      await refreshInfo();
      say(identity());
      await heartbeat();
      const pipe = pipeName();
      if (process.platform === "win32" && pipe) voice.listen(pipe);
      let beats = 0;
      const timer = setInterval(() => {
        void heartbeat();
        if (++beats % 40 === 0) { void refreshInfo(); void deps.ask?.refresh().catch(() => undefined); }
      }, heartbeatMs);
      // Ozo Ask runs one question at a time on its own timer; it never holds a lease or a job slot, and stops with the worker.
      let askTimer: ReturnType<typeof setInterval> | null = null;
      if (deps.ask) {
        const ask = deps.ask;
        say(`Ozo Ask: ${(await ask.refresh().catch(() => [])).join(", ") || "no AI available"} (no tools)`);
        askTimer = setInterval(() => { if (!stopped && !signal.aborted) void ask.once(); }, deps.askPollMs ?? 5_000);
      }
      let failures = 0;
      try {
        while (!signal.aborted && !stopped) {
          let wait: number;
          try {
            wait = await this.claimOnce();
            failures = 0;
          } catch (error) {
            if (error instanceof ServerError && error.unauthorised) { stopped = true; break; }
            failures++;
            wait = Math.min(60_000, 2000 * 2 ** failures);
            say(`Claim failed (${error instanceof Error ? error.message : String(error)}); waiting ${Math.round(wait / 1000)} s`);
          }
          await sleep(wait, signal);
        }
      } finally {
        voice.close();
        clearInterval(timer);
        if (askTimer) clearInterval(askTimer);
        for (const id of running.keys()) stopJob(id, signal.aborted ? "shutdown" : "lease_lost");
        await Promise.all([...running.values()].map((r) => r.done));
      }
    },
    /** Waits for every running job to finish (tests). */
    idle: () => Promise.all([...running.values()].map((r) => r.done)),
  };
}
export type Worker = ReturnType<typeof createWorker>;

/** The short git commit this worker's code is at, or "unknown" when it cannot be read. Only a hexadecimal hash is ever returned. */
let commitSeen: string | null = null;
export function workerCommit(): string {
  // Read once per process: spawning git blocks, and the commit cannot change while this code runs.
  if (commitSeen !== null) return commitSeen;
  commitSeen = readCommit();
  return commitSeen;
}
function readCommit(): string {
  try {
    const out = execFileSync("git", ["rev-parse", "--short=7", "HEAD"], { cwd: dirname(fileURLToPath(import.meta.url)), timeout: 3000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, env: { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "" } }).toString().trim();
    return /^[0-9a-f]{7,12}$/.test(out) ? out : "unknown";
  } catch { return "unknown"; }
}
export const workerIdentityLine = (commit: string, claudeVersion: string | null, capabilities: readonly string[]): string =>
  `Worker ${/^[0-9a-f]{7,12}$/.test(commit) ? commit : "unknown"}, Claude Code ${claudeVersion ? claudeVersion.replace(/[^\x20-\x7e]/g, "").slice(0, 80) : "not found"}, capabilities: ${capabilities.join(", ")}`;
