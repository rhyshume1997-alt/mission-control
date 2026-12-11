import type { NormalizedTelemetry } from "../host/telemetry.ts";
import type { ReadingGroup } from "./reading.ts";
import type { SourceId } from "./registry.ts";

/**
 * The readings a collector already sends in its original fields (CPU, memory, disks, network, GPU, uptime, containers),
 * expressed in the shared reading model so nothing is measured or posted twice. Pure.
 *
 * A field the collector left null becomes a reading that says "unavailable"; nothing is estimated. The measured time is
 * the collector's own `collectedAt`, which the host has already capped at its receive time.
 */
const pct = (used: number | null, total: number | null): number | null => (used !== null && total !== null && total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : null);

/** A disk's mount point as a key suffix: "C:" is "c", "/" is "root", "/mnt/data" is "mnt_data". */
export function diskSuffix(mount: string): string {
  const s = mount.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24);
  return s || "root";
}

export function legacyGroups(payload: NormalizedTelemetry, collectedAt: number, platform: string): ReadingGroup[] {
  const source: SourceId = platform === "windows" ? "windows_cim" : "linux_proc";
  const values: Record<string, number | null> = {};
  const missing: ReadingGroup["missing"] = {};
  const labels: Record<string, string> = {};
  const put = (key: string, value: number | null) => { values[key] = value; if (value === null) missing[key] = "unavailable"; };

  put("cpu.util", payload.cpu.percent);
  if (platform !== "windows") put("cpu.temp", payload.cpu.tempC);
  put("mem.used", payload.memory.usedBytes);
  put("mem.total", payload.memory.totalBytes);
  put("mem.util", pct(payload.memory.usedBytes, payload.memory.totalBytes));
  put("net.rx", payload.network.rxBytesPerSec);
  put("net.tx", payload.network.txBytesPerSec);
  put("sys.uptime", payload.uptimeSec);
  for (const disk of payload.storage ?? []) {
    const key = `disk.used.${diskSuffix(disk.mount)}`;
    values[key] = pct(disk.usedBytes, disk.totalBytes);
    if (values[key] === null) missing[key] = "unavailable";
    labels[key] = disk.mount;
  }
  if (payload.docker) {
    values["docker.total"] = payload.docker.length;
    values["docker.running"] = payload.docker.filter((c) => /^up\b|running/i.test(c.status)).length;
    values["docker.unhealthy"] = payload.docker.filter((c) => c.health !== null && /unhealthy/i.test(c.health)).length;
  } else if (platform !== "windows") {
    for (const key of ["docker.total", "docker.running", "docker.unhealthy"]) { values[key] = null; missing[key] = "unavailable"; }
  }
  const groups: ReadingGroup[] = [{ source, at: collectedAt, state: "live", values, ...(Object.keys(missing).length ? { missing } : {}), ...(Object.keys(labels).length ? { labels } : {}) }];

  const g = payload.gpu;
  if (g) {
    const gv: Record<string, number | null> = {
      "gpu.util": g.utilPercent, "gpu.temp": g.tempC, "gpu.power": g.powerW, "gpu.vram_used": g.vramUsedBytes, "gpu.vram_total": g.vramTotalBytes,
      "gpu.vram_util": pct(g.vramUsedBytes, g.vramTotalBytes),
    };
    const gm: NonNullable<ReadingGroup["missing"]> = {};
    for (const [k, v] of Object.entries(gv)) if (v === null) gm[k] = "unavailable";
    groups.push({ source: "nvidia_smi", at: collectedAt, state: "live", values: gv, ...(Object.keys(gm).length ? { missing: gm } : {}) });
  }
  return groups;
}
