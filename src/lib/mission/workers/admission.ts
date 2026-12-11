import { restrictedExecutors } from "./delegation-clearance.ts";
import { gpuExecutors, subscriptionExecutors, type ExecutorId, type Resources, type WorkerMode } from "./protocol.ts";

const GiB = 1024 ** 3;

/** RAM kept free for the owner in each mode, on top of what the job needs. There is no override: nothing here can be forced. */
export const modeHeadroomBytes: Record<WorkerMode, number> = { Dev: 4 * GiB, Everyday: 6 * GiB, Gaming: 8 * GiB };
export const admissionLimits = { staleMs: 60_000, gpuBusyPercent: 40, maxJobs: 2, maxGpuJobs: 1 };

/**
 * Measured or conservative footprints. Qwen 4 was measured on 6 December 2026 (about 12.5 GB of RAM fully loaded, 13.8 GB of
 * VRAM with 22 layers of experts in RAM); Qwen 2.5 Coder 14B fits the GPU with about 10 GB of VRAM. Unknown models get a
 * conservative default rather than being assumed small.
 */
const modelFootprints: { match: RegExp; ramBytes: number; vramBytes: number }[] = [
  { match: /^qwen4(:|$)/, ramBytes: 13.5 * GiB, vramBytes: 13.8 * GiB },
  { match: /^qwen2\.5-coder:14b/, ramBytes: 2 * GiB, vramBytes: 10.5 * GiB },
  { match: /:(7|8)b/, ramBytes: 2 * GiB, vramBytes: 6 * GiB },
];
const unknownModel = { ramBytes: 8 * GiB, vramBytes: 12 * GiB };
/**
 * Memory each command-line tool needs while it runs, with room to spare. Measured on the owner's desktop on 6 December 2026:
 * Claude Code 2.1.337 peaked at 262 MB and Codex 0.174.0 (Node wrapper plus its child) at 249 MB on a short session.
 * The figures below are about three times that, for longer sessions that read more files.
 */
const cliFootprint: Record<ExecutorId, number> = { ollama: 0, opencode: 1 * GiB, claude_code: 0.75 * GiB, codex: 0.75 * GiB, gemini: 0.75 * GiB, grok: 0.75 * GiB, chatgpt: 1 * GiB };

export function executorNeeds(executor: ExecutorId, model: string | null): { ramBytes: number; vramBytes: number } {
  if (!gpuExecutors.includes(executor)) return { ramBytes: cliFootprint[executor], vramBytes: 0 };
  const known = model ? modelFootprints.find((f) => f.match.test(model)) : undefined;
  const base = known ?? unknownModel;
  return { ramBytes: base.ramBytes + cliFootprint[executor], vramBytes: base.vramBytes };
}

export type Running = { executor: ExecutorId };
export type Verdict = { ok: true } | { ok: false; reason: string; defer: boolean };
const gb = (b: number) => (b / GiB).toFixed(1);

/**
 * Whether this desktop may start a job now. `defer` means "try again later" (memory, GPU in use, stale readings);
 * a refusal without defer means the job may never run here (for example a subscription executor on an unattended job).
 */
export function admit(input: { executor: ExecutorId; model: string | null; ownerInitiated: boolean; resources: Resources; running: Running[]; now: number }): Verdict {
  const { executor, resources: r, running } = input;
  // Never deferred: a tool that cannot be held to reading only is not admitted by any worker, whoever queued the job.
  if (restrictedExecutors.includes(executor)) return { ok: false, reason: `${executor} is not cleared to be given work, so it was not started`, defer: false };
  if (subscriptionExecutors.includes(executor) && !input.ownerInitiated) return { ok: false, reason: "subscription executors only run jobs the owner started", defer: false };
  if (gpuExecutors.includes(executor) && !input.model) return { ok: false, reason: "a local model job must name its model", defer: false };
  if (input.now - r.at > admissionLimits.staleMs) return { ok: false, reason: "resource readings are stale", defer: true };
  if (running.length >= admissionLimits.maxJobs) return { ok: false, reason: "the worker is already running its maximum number of jobs", defer: true };
  const need = executorNeeds(executor, input.model);
  const headroom = modeHeadroomBytes[r.mode];
  if (r.ramFreeBytes - need.ramBytes < headroom)
    return { ok: false, reason: `only ${gb(r.ramFreeBytes)} GB of RAM free; this job needs about ${gb(need.ramBytes)} GB and ${r.mode} mode keeps ${gb(headroom)} GB free`, defer: true };
  if (need.vramBytes > 0) {
    if (running.some((j) => gpuExecutors.includes(j.executor))) return { ok: false, reason: "another local model job is using the GPU", defer: true };
    if (r.vramFreeBytes === null || r.vramTotalBytes === null) return { ok: false, reason: "graphics memory could not be read", defer: true };
    if (r.gpuUtil !== null && r.gpuUtil > admissionLimits.gpuBusyPercent) return { ok: false, reason: `the GPU is ${Math.round(r.gpuUtil)}% busy with something else`, defer: true };
    if (r.vramFreeBytes < need.vramBytes) return { ok: false, reason: `only ${gb(r.vramFreeBytes)} GB of graphics memory free; this model needs about ${gb(need.vramBytes)} GB`, defer: true };
  }
  return { ok: true };
}
