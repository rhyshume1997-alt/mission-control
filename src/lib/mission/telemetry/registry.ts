/**
 * The sensors Mission Control knows how to name. A reading's label and unit come from here, never from the collector,
 * so a collector cannot relabel a number (a coolant temperature can never turn up as a CPU temperature) and an unknown
 * key is dropped instead of shown. Pure: no HTTP, database or browser code.
 */
export type Unit = "%" | "°C" | "W" | "MHz" | "B" | "B/s" | "RPM" | "s" | "count" | "flag";
export type SensorGroup = "cpu" | "gpu" | "memory" | "storage" | "network" | "cooling" | "system";
export type SensorDef = { label: string; unit: Unit; group: SensorGroup };

/** Where a reading came from. Only these sources exist; a collector cannot invent another. */
export const SOURCES = {
  nvidia_smi: "nvidia-smi",
  windows_cim: "Windows (CIM)",
  windows_counters: "Windows counters",
  hwinfo: "HWiNFO shared memory",
  linux_proc: "Linux (/proc and df)",
  docker: "Docker",
  windows_processes: "Windows process list",
  host_clock: "Mission Control",
} as const;
export type SourceId = keyof typeof SOURCES;
export const isSourceId = (value: unknown): value is SourceId => typeof value === "string" && Object.hasOwn(SOURCES, value);

export const SENSORS: Record<string, SensorDef> = {
  "cpu.util": { label: "CPU use", unit: "%", group: "cpu" },
  "cpu.temp": { label: "CPU temperature", unit: "°C", group: "cpu" },
  "cpu.power": { label: "CPU package power", unit: "W", group: "cpu" },
  "cpu.clock": { label: "CPU clock", unit: "MHz", group: "cpu" },
  "mem.used": { label: "Memory in use", unit: "B", group: "memory" },
  "mem.total": { label: "Memory installed", unit: "B", group: "memory" },
  "mem.util": { label: "Memory use", unit: "%", group: "memory" },
  "net.rx": { label: "Network in", unit: "B/s", group: "network" },
  "net.tx": { label: "Network out", unit: "B/s", group: "network" },
  "gpu.util": { label: "GPU use", unit: "%", group: "gpu" },
  "gpu.temp": { label: "GPU temperature", unit: "°C", group: "gpu" },
  "gpu.hotspot": { label: "GPU hotspot", unit: "°C", group: "gpu" },
  "gpu.tlimit": { label: "GPU margin to its thermal limit", unit: "°C", group: "gpu" },
  "gpu.power": { label: "GPU power", unit: "W", group: "gpu" },
  "gpu.vram_used": { label: "GPU memory in use", unit: "B", group: "gpu" },
  "gpu.vram_total": { label: "GPU memory installed", unit: "B", group: "gpu" },
  "gpu.vram_util": { label: "GPU memory use", unit: "%", group: "gpu" },
  "gpu.clock": { label: "GPU core clock", unit: "MHz", group: "gpu" },
  "gpu.clock_mem": { label: "GPU memory clock", unit: "MHz", group: "gpu" },
  "gpu.fan": { label: "GPU fan", unit: "%", group: "gpu" },
  "pump.rpm": { label: "Pump speed", unit: "RPM", group: "cooling" },
  "coolant.temp": { label: "Coolant temperature", unit: "°C", group: "cooling" },
  "sys.uptime": { label: "Uptime", unit: "s", group: "system" },
  "docker.running": { label: "Containers running", unit: "count", group: "system" },
  "docker.total": { label: "Containers listed", unit: "count", group: "system" },
  "app.resolve": { label: "DaVinci Resolve running", unit: "flag", group: "system" },
  "app.game": { label: "A game is running", unit: "flag", group: "system" },
  "docker.unhealthy": { label: "Containers unhealthy", unit: "count", group: "system" },
};

/** Keys with a suffix chosen by the machine: one per disk, drive or fan. */
const FAMILIES: { prefix: string; unit: Unit; group: SensorGroup; label: string }[] = [
  { prefix: "disk.used.", unit: "%", group: "storage", label: "Disk used" },
  { prefix: "drive.temp.", unit: "°C", group: "storage", label: "Drive temperature" },
  { prefix: "fan.", unit: "RPM", group: "cooling", label: "Fan" },
];

const KEY = /^[a-z][a-z0-9_]{0,15}(\.[a-z0-9_]{1,24}){1,2}$/;
const SUFFIX = /^[a-z0-9_]{1,24}$/;

/** The definition for a key, or null when it is not one Mission Control names. `labels` may only name a family member. */
export function sensorDef(key: string, labels?: Record<string, string>): SensorDef | null {
  if (!KEY.test(key)) return null;
  const fixed = SENSORS[key];
  if (fixed) return fixed;
  for (const family of FAMILIES) {
    if (!key.startsWith(family.prefix)) continue;
    const suffix = key.slice(family.prefix.length);
    if (!SUFFIX.test(suffix)) return null;
    const own = labels?.[key];
    const named = typeof own === "string" ? own.replace(/[^\p{L}\p{N} ._()#:/-]/gu, "").trim().slice(0, 40) : "";
    return { label: named ? `${family.label} (${named})` : `${family.label} ${suffix}`, unit: family.unit, group: family.group };
  }
  return null;
}

/** The threshold rule key for a reading key: a family member shares its family's rule ("drive.temp.*"). */
export function ruleKey(key: string): string {
  for (const family of FAMILIES) if (key.startsWith(family.prefix)) return `${family.prefix}*`;
  return key;
}
