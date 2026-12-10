import type { ClaimFilter, QueueJob, WorkerQueue } from "../host/worker-store.ts";
import type { Artefact, Usage } from "./protocol.ts";

/**
 * A test double for the agents store's task queue. Test-only: it is imported by tests and nothing else.
 * It records every call so tests can check exactly what the worker store asked of the queue.
 */
export type FakeTask = QueueJob & { state: "queued" | "running" | "done" | "failed" | "cancelled"; result?: { output: string; usage: Usage; artefacts: Artefact[]; workerId: string }; failures: { reason: string; retryable: boolean }[] };

export function fakeJob(over: Partial<QueueJob> = {}): QueueJob {
  return {
    taskId: "t-demo1", attempt: 1, executor: "ollama", model: "qwen2.5-coder:14b", title: "Demo", prompt: "", messages: [{ role: "user", content: "Say hello" }],
    workspace: { project: "build-ai-here", repo: null, baseBranch: null },
    limits: { timeoutMs: 60_000, maxOutputChars: 10_000, maxLogBytes: 4096 },
    ownerInitiated: false, ...over,
  };
}

export function createFakeQueue(initial: QueueJob[] = [], options: { maxAttempts?: number } = {}) {
  const tasks: FakeTask[] = initial.map((j) => ({ ...j, state: "queued", failures: [] }));
  const calls: string[] = [];
  let paused = false;
  const find = (taskId: string, attempt: number) => tasks.find((t) => t.taskId === taskId && t.attempt === attempt && t.state === "running");
  const queue: WorkerQueue = {
    claim(filter: ClaimFilter) {
      calls.push(`claim ${filter.pairs.map((p) => `${p.executor}/${p.model ?? "-"}`).join(",")}`);
      if (paused) return null;
      const t = tasks.find((x) => x.state === "queued" && filter.pairs.some((p) => p.executor === x.executor && p.model === x.model));
      if (!t) return null;
      t.state = "running";
      const { state: _s, result: _r, failures: _f, ...job } = t;
      return { ...job };
    },
    complete(taskId, attempt, result) {
      calls.push(`complete ${taskId}#${attempt}`);
      const t = find(taskId, attempt);
      if (!t) return;
      t.state = "done";
      t.result = result;
    },
    fail(taskId, attempt, reason, retryable) {
      calls.push(`fail ${taskId}#${attempt} ${retryable ? "retry" : "final"}: ${reason}`);
      const t = find(taskId, attempt);
      if (!t) return;
      t.failures.push({ reason, retryable });
      if (retryable && t.attempt < (options.maxAttempts ?? 3)) {
        t.attempt += 1;
        t.state = "queued";
      } else t.state = "failed";
    },
    cancelled(taskId, attempt) {
      return tasks.some((t) => t.taskId === taskId && t.attempt === attempt && t.state === "cancelled");
    },
    paused: () => paused,
  };
  return {
    queue, tasks, calls,
    task: (taskId: string) => tasks.find((t) => t.taskId === taskId),
    cancel(taskId: string) {
      const t = tasks.find((x) => x.taskId === taskId);
      if (t && (t.state === "running" || t.state === "queued")) t.state = "cancelled";
    },
    setPaused(v: boolean) { paused = v; },
  };
}
