import { metrics, type HardwareDevice, type Reading, type hardwareQuestions } from "./hardware.ts";

type Question = keyof typeof hardwareQuestions;
export type Workload = {
  os: "windows" | "ubuntu";
  ram: number;
  vram?: number;
  weights?: number;
  runtime?: number;
  context?: number;
};
type Citation = { at: number; label: string };
const gib = 1024 ** 3;
export const displayReading = (row: Reading) =>
  typeof row.value === "number"
    ? metrics[row.metric] === "bytes"
      ? `${(row.value / gib).toFixed(2)} GiB`
      : metrics[row.metric] === "flag"
        ? row.value
          ? "Reported active"
          : "Reported inactive"
        : `${row.value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${metrics[row.metric]}`
    : (row.value ?? row.state.replaceAll("_", " "));

export function explainHardware(
  device: HardwareDevice,
  question: Question,
  workload?: Workload,
  candidates: HardwareDevice[] = [],
) {
  const fresh = device.state === "current" ? device.latest : null;
  const readings = fresh?.sample.readings ?? [];
  const answer = (
    observation: string,
    citations: Citation[] = [],
    hypothesis: string | null = null,
  ) => ({
    observation,
    citations,
    hypothesis,
    confidence: citations.length ? "moderate" : "low",
  });
  const cite = (row: Reading, at = fresh?.at ?? 0): Citation => ({
    at,
    label: `${row.resource} · ${row.metric} · ${displayReading(row)} · ${row.source}`,
  });
  const get = (metric: Reading["metric"], resource = "system", rows = readings) =>
    rows.find(
      (row) => row.metric === metric && row.resource === resource && typeof row.value === "number",
    );
  if (question === "compare") {
    if (
      !workload ||
      !["windows", "ubuntu"].includes(workload.os) ||
      !Number.isFinite(workload.ram) ||
      workload.ram <= 0 ||
      [workload.vram, workload.weights, workload.runtime, workload.context].some(
        (n) => n !== undefined && (!Number.isFinite(n) || n < 0),
      )
    ) {
      return answer(
        "Enter the required operating system and RAM. Add dedicated VRAM or a complete model memory estimate when relevant.",
      );
    }
    const parts = [workload.weights, workload.runtime, workload.context];
    if (parts.some((value) => value !== undefined) && parts.some((value) => value === undefined))
      return answer(
        "A model memory estimate needs weights, runtime overhead and context memory. Enter all three values.",
      );
    const estimated = parts.every((value) => value !== undefined)
      ? parts.reduce<number>((total, v) => total + (v ?? 0), 0)
      : null;
    const vram = Math.max(workload.vram ?? 0, estimated ?? 0);
    const notes: string[] = [],
      evidence: Citation[] = [];
    for (const candidate of candidates) {
      const latest = candidate.state === "current" ? candidate.latest : null;
      if (!latest) continue;
      const rows = latest.sample.readings;
      const ram = get("ramAvailable", "system", rows);
      if (!ram) continue;
      const os = ram.source.startsWith("windows")
        ? "windows"
        : ram.source === "procfs"
          ? "ubuntu"
          : null;
      if (os !== workload.os) continue;
      evidence.push({
        ...cite(ram, latest.at),
        label: `${candidate.label} · ${cite(ram, latest.at).label}`,
      });
      const gpus = rows.filter(
        (row) => row.metric === "vramTotal" && typeof row.value === "number",
      );
      const free = gpus.flatMap((total) => {
        const used = get("vramUsed", total.resource, rows);
        if (!used || used.source !== total.source || Number(used.value) > Number(total.value))
          return [];
        evidence.push(
          ...[total, used].map((row) => ({
            ...cite(row, latest.at),
            label: `${candidate.label} · ${cite(row, latest.at).label}`,
          })),
        );
        return [Number(total.value) - Number(used.value)];
      });
      notes.push(
        `${candidate.label} has ${displayReading(ram)} RAM available. ${
          vram > 0
            ? free.length
              ? `Best observed dedicated GPU headroom is ${(Math.max(...free) / gib).toFixed(2)} GiB.`
              : "Dedicated GPU headroom is unverified."
            : ""
        } ${
          Number(ram.value) >= workload.ram && (!vram || free.some((amount) => amount >= vram))
            ? "Meets the supplied memory thresholds in this snapshot."
            : "The supplied memory thresholds are unmet or unverified."
        }`,
      );
    }
    if (!notes.length)
      return answer(
        "No current authorised observations establish a machine for the requested operating system.",
      );
    return answer(
      `${notes.join(" ")} ${
        estimated !== null
          ? `Estimated model allocation is ${(estimated / gib).toFixed(2)} GiB using supplied weights, runtime and context. Current VRAM usage already includes other observed allocations. `
          : ""
      }Compatibility and future headroom require workload and runtime validation.`,
      evidence,
    );
  }
  if (!fresh)
    return answer(
      device.state === "disabled"
        ? "Hardware monitoring is stopped for this device. Retained observations are historical."
        : "No current authorised hardware sample is available.",
    );
  if (question === "vram") {
    const pairs = readings
      .filter((row) => row.metric === "vramTotal" && typeof row.value === "number")
      .flatMap((total) => {
        const used = get("vramUsed", total.resource);
        return used && used.source === total.source && Number(used.value) <= Number(total.value)
          ? [{ total, used }]
          : [];
      });
    return pairs.length
      ? answer(
          pairs
            .map(
              ({ total, used }) =>
                `${total.resource} has ${((Number(total.value) - Number(used.value)) / gib).toFixed(2)} GiB free dedicated VRAM, derived from the same sample.`,
            )
            .join(" "),
          pairs.flatMap(({ total, used }) => [cite(total), cite(used)]),
        )
      : answer("Dedicated VRAM capacity or usage is unavailable.");
  }
  if (question === "thermal") {
    const findings = readings.filter(
      (row) =>
        ["gpuTemp", "gpuThermalLimit", "gpuPowerLimit"].includes(row.metric) &&
        typeof row.value === "number",
    );
    const limited = findings.some((row) => row.metric === "gpuThermalLimit" && row.value === 1);
    return findings.length
      ? answer(
          limited
            ? "The driver reported an active GPU thermal limit in this sample."
            : "The measurements do not establish GPU overheating. Verify thermal limits for the specific board and compare sustained evidence.",
          findings.map((row) => cite(row)),
        )
      : answer("GPU temperature and thermal limiting evidence are unavailable.");
  }
  if (question === "gaming") {
    const evidence = readings.filter(
      (row) =>
        (row.metric === "gpuUtil" && typeof row.value === "number") ||
        (row.metric === "workload" && row.value === "ai and game"),
    );
    const concurrent = evidence.some((row) => row.metric === "workload");
    return answer(
      concurrent
        ? "Locally classified AI and game GPU work were observed in the same Windows sample. Comparable frame-time evidence is required to assess gaming impact."
        : "The current evidence cannot attribute frame-time changes to AI. Comparable game measurements and reliable local workload attribution are required.",
      evidence.map((row) => cite(row)),
    );
  }
  if (question === "limits") {
    const rows = readings.filter(
      (row) =>
        (["ramAvailable", "ramTotal", "ramUsed"].includes(row.metric) ||
          (row.resource.startsWith("volume-") && ["diskFree", "diskTotal"].includes(row.metric))) &&
        typeof row.value === "number",
    );
    if (!rows.length) return answer("Memory and storage headroom are unavailable.");
    const history: Citation[] = [];
    const warnings = [];
    const available = get("ramAvailable"),
      total = get("ramTotal");
    if (
      available &&
      total &&
      Number(total.value) > 0 &&
      Number(available.value) / Number(total.value) <= 0.1
    ) {
      warnings.push("Observed available physical RAM is at or below 10% of capacity.");
    }
    const used = get("ramUsed");
    const peaks = device.history.filter(
      (row) =>
        used &&
        row.metric === "ramUsed" &&
        row.source === used.source &&
        row.boot === fresh.sample.boot,
    );
    const peak = peaks.reduce<(typeof peaks)[number] | undefined>(
      (max, row) => (!max || row.max > max.max ? row : max),
      undefined,
    );
    if (peak) {
      warnings.push(
        `Historical sampled RAM peak in retained comparable buckets was ${(peak.max / gib).toFixed(2)} GiB.`,
      );
      history.push({
        at: peak.hour,
        label: `Hourly RAM peak · ${(peak.max / gib).toFixed(2)} GiB · ${peak.n} samples · ${peak.source}`,
      });
    }
    for (const free of rows.filter((row) => row.metric === "diskFree")) {
      const capacity = get("diskTotal", free.resource);
      if (
        capacity &&
        capacity.source === free.source &&
        Number(capacity.value) > 0 &&
        Number(free.value) / Number(capacity.value) <= 0.1
      )
        warnings.push(`${free.resource} reported at most 10% free capacity.`);
    }
    return answer(
      `Current memory and volume capacity are recorded separately. ${warnings.join(" ")} A time-to-full forecast requires comparable changes over a longer window.`,
      [...rows.map((row) => cite(row)), ...history],
    );
  }
  const cpu = get("cpuUtil", "cpu");
  const run = [];
  let newer = fresh.at;
  for (const sample of device.recent) {
    if (
      !cpu ||
      !fresh.sample.boot ||
      sample.sample.boot !== fresh.sample.boot ||
      newer - sample.at > 90_000
    )
      break;
    const row = get("cpuUtil", "cpu", sample.sample.readings);
    if (!row || row.source !== cpu.source || Number(row.value) < 85) break;
    run.push(cite(row, sample.at));
    newer = sample.at;
  }
  const sustained = run.length >= 9 && fresh.at - newer >= 600_000;
  if (question === "upgrade")
    return sustained
      ? answer(
          "The comparable samples show sustained CPU load. Confirm that it repeats with the specific workload and investigate other resources before considering an upgrade.",
          [run[0]!, run.at(-1)!],
        )
      : answer(
          "There is insufficient comparable evidence to recommend a hardware purchase.",
          cpu ? [cite(cpu)] : [],
        );
  return sustained
    ? answer(
        "CPU utilisation was sustained at or above 85% in the sampled window.",
        [run[0]!, run.at(-1)!],
        "CPU contention is a possible cause. Compare the affected workload with memory pressure, paging and storage activity.",
      )
    : answer(
        "The available readings do not establish a sustained bottleneck.",
        cpu ? [cite(cpu)] : [],
      );
}
