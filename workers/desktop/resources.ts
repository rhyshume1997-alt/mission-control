import { freemem, totalmem } from "node:os";
import type { Resources, WorkerMode } from "../../src/lib/mission/workers/protocol.ts";
import { runQuick } from "./process.ts";

const MiB = 1024 * 1024;

/** Parses `nvidia-smi --query-gpu=memory.free,memory.total,utilization.gpu --format=csv,noheader,nounits` (first GPU). */
export function parseNvidiaSmi(text: string | null): { vramFreeBytes: number; vramTotalBytes: number; gpuUtil: number } | null {
  const line = text?.split(/\r?\n/).find((l) => l.trim());
  if (!line) return null;
  const parts = line.split(",").map((p) => Number(p.trim()));
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const [free, total, util] = parts as [number, number, number];
  if (total <= 0 || free > total || util > 100) return null;
  return { vramFreeBytes: Math.round(free * MiB), vramTotalBytes: Math.round(total * MiB), gpuUtil: util };
}

export type Probe = () => Promise<Resources>;

/**
 * Reads free memory and the GPU. If nvidia-smi cannot be read the graphics fields are null, and admission treats unknown
 * graphics memory as unavailable, never as free.
 */
export function createProbe(mode: () => WorkerMode, env: Record<string, string>, cwd: string): Probe {
  return async () => {
    const smi = await runQuick("nvidia-smi", ["--query-gpu=memory.free,memory.total,utilization.gpu", "--format=csv,noheader,nounits"], cwd, env, 5_000);
    const gpu = parseNvidiaSmi(smi);
    return {
      ramFreeBytes: freemem(), ramTotalBytes: totalmem(),
      vramFreeBytes: gpu?.vramFreeBytes ?? null, vramTotalBytes: gpu?.vramTotalBytes ?? null, gpuUtil: gpu?.gpuUtil ?? null,
      mode: mode(), at: Date.now(),
    };
  };
}
