import { STALE_AFTER_MS } from "../model.ts";
import { normalizeGroups, type ReadingGroup } from "../telemetry/reading.ts";

export type LinkState = "online" | "disconnected" | "never";

export type NormalizedTelemetry = {
  hostname: string | null;
  cpu: { percent: number | null; tempC: number | null };
  memory: { usedBytes: number | null; totalBytes: number | null };
  storage: { mount: string; usedBytes: number | null; totalBytes: number | null }[] | null;
  network: { rxBytesPerSec: number | null; txBytesPerSec: number | null };
  gpu: {
    name: string | null;
    utilPercent: number | null;
    tempC: number | null;
    powerW: number | null;
    vramUsedBytes: number | null;
    vramTotalBytes: number | null;
    source: string | null;
  } | null;
  uptimeSec: number | null;
  temperatures: { label: string; celsius: number }[] | null;
  docker: { name: string; status: string; health: string | null }[] | null;
  errors: string[];
  /** Readings in the shared model (see telemetry/reading.ts). Absent on samples stored before the model existed. */
  readings?: ReadingGroup[] | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function takeNumber(
  value: unknown,
  min: number,
  max: number,
  label: string,
  errors: string[],
): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    errors.push(`${label} rejected`);
    return null;
  }
  return value;
}

function takeText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, max);
  return trimmed.length ? trimmed : null;
}

/** Keep only readings that are present and physically plausible. Never substitute a number. */
export function normalizeTelemetry(input: unknown, receivedAt: number = Date.now()): NormalizedTelemetry | null {
  if (!isRecord(input)) return null;
  const errors: string[] = [];
  if (Array.isArray(input.errors)) {
    for (const item of input.errors.slice(0, 20)) {
      if (typeof item === "string" && item.trim()) errors.push(item.trim().slice(0, 200));
    }
  }
  const cpuIn = isRecord(input.cpu) ? input.cpu : {};
  const memoryIn = isRecord(input.memory) ? input.memory : {};
  const networkIn = isRecord(input.network) ? input.network : {};
  let storage: NormalizedTelemetry["storage"] = null;
  if (Array.isArray(input.storage)) {
    storage = [];
    for (const item of input.storage.slice(0, 32)) {
      if (!isRecord(item)) continue;
      const mount = takeText(item.mount, 120);
      if (!mount) continue;
      storage.push({
        mount,
        usedBytes: takeNumber(item.usedBytes, 0, 1e16, `storage ${mount} used`, errors),
        totalBytes: takeNumber(item.totalBytes, 0, 1e16, `storage ${mount} total`, errors),
      });
    }
  }
  let gpu: NormalizedTelemetry["gpu"] = null;
  if (input.gpu === null) gpu = null;
  else if (isRecord(input.gpu)) {
    gpu = {
      name: takeText(input.gpu.name, 80),
      utilPercent: takeNumber(input.gpu.utilPercent, 0, 100, "gpu.utilPercent", errors),
      tempC: takeNumber(input.gpu.tempC, -40, 125, "gpu.tempC", errors),
      powerW: takeNumber(input.gpu.powerW, 0, 900, "gpu.powerW", errors),
      vramUsedBytes: takeNumber(input.gpu.vramUsedBytes, 0, 1e12, "gpu.vramUsedBytes", errors),
      vramTotalBytes: takeNumber(input.gpu.vramTotalBytes, 0, 1e12, "gpu.vramTotalBytes", errors),
      source: takeText(input.gpu.source, 40),
    };
    if (
      gpu.vramUsedBytes != null &&
      gpu.vramTotalBytes != null &&
      gpu.vramUsedBytes > gpu.vramTotalBytes
    ) {
      errors.push("gpu.vramUsedBytes rejected");
      gpu.vramUsedBytes = null;
    }
  }
  let temperatures: NormalizedTelemetry["temperatures"] = null;
  if (Array.isArray(input.temperatures)) {
    temperatures = [];
    for (const item of input.temperatures.slice(0, 16)) {
      if (!isRecord(item)) continue;
      const label = takeText(item.label, 40);
      const celsius = takeNumber(item.celsius, -40, 125, `temperature ${label ?? "sensor"}`, errors);
      if (!label || celsius == null) continue;
      temperatures.push({ label, celsius });
    }
  }
  let docker: NormalizedTelemetry["docker"] = null;
  if (input.docker === null) docker = null;
  else if (Array.isArray(input.docker)) {
    docker = [];
    for (const item of input.docker.slice(0, 64)) {
      if (!isRecord(item)) continue;
      const name = takeText(item.name, 80);
      const status = takeText(item.status, 40);
      if (!name || !status) continue;
      docker.push({ name, status, health: takeText(item.health, 40) });
    }
  }
  return {
    hostname: takeText(input.hostname, 80),
    cpu: {
      percent: takeNumber(cpuIn.percent, 0, 100, "cpu.percent", errors),
      tempC: takeNumber(cpuIn.tempC, -40, 125, "cpu.tempC", errors),
    },
    memory: {
      usedBytes: takeNumber(memoryIn.usedBytes, 0, 1e16, "memory.usedBytes", errors),
      totalBytes: takeNumber(memoryIn.totalBytes, 0, 1e16, "memory.totalBytes", errors),
    },
    storage,
    network: {
      rxBytesPerSec: takeNumber(networkIn.rxBytesPerSec, 0, 1e10, "network.rxBytesPerSec", errors),
      txBytesPerSec: takeNumber(networkIn.txBytesPerSec, 0, 1e10, "network.txBytesPerSec", errors),
    },
    gpu,
    uptimeSec: takeNumber(input.uptimeSec, 0, 1e10, "uptimeSec", errors),
    temperatures,
    docker,
    errors,
    readings: normalizeGroups(input.readings, receivedAt),
  };
}

export function parseCollectedAt(input: unknown, receivedAt: number): number {
  if (!isRecord(input) || input.collectedAt == null) return receivedAt;
  if (typeof input.collectedAt === "number" && Number.isFinite(input.collectedAt)) {
    return Math.min(input.collectedAt, receivedAt);
  }
  if (typeof input.collectedAt === "string") {
    const parsed = Date.parse(input.collectedAt);
    if (Number.isFinite(parsed)) return Math.min(parsed, receivedAt);
  }
  return receivedAt;
}

export function linkState(
  lastHeartbeatAt: number | null,
  now: number,
  offlineAfterMs: number,
): LinkState {
  if (lastHeartbeatAt == null) return "never";
  if (now - lastHeartbeatAt > offlineAfterMs) return "disconnected";
  return "online";
}

export function readingFreshness(
  collectedAt: number | null,
  now: number,
): "current" | "stale" | "none" {
  if (collectedAt == null) return "none";
  if (now - collectedAt > STALE_AFTER_MS) return "stale";
  return "current";
}
