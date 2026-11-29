import {
  metrics,
  type HardwareDevice,
  type HistorySeries,
  type Observation,
  type Reading,
  type hardwareQuestions,
} from "./hardware.ts";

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

/** Freshness is judged at question time from the reported cadence, not only when the snapshot was fetched. */
export function currentObservation(device: HardwareDevice, now: number): Observation | null {
  const latest = device.latest;
  if (device.state !== "current" || !latest) return null;
  const cadence = (latest.sample.cadenceSec ?? 60) * 1000;
  return now - latest.at <= Math.max(180_000, cadence * 3) ? latest : null;
}

const percent = (value: number) => `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;

/**
 * Sustained CPU evidence over one comparable window. The window ends at the newest observation and
 * walks back while every sample shares the boot, collector run and source, utilisation stays at or
 * above the threshold, and no gap exceeds 2.5 reporting intervals. Coverage is reports received over
 * the span, so missed reports lower it. A reboot, restart or gap resets the window.
 */
export function sustainedCpu(device: HardwareDevice, latest: Observation, threshold = 85) {
  const cadence = (latest.sample.cadenceSec ?? 60) * 1000;
  const first = latest.sample.readings.find(
    (row) => row.metric === "cpuUtil" && row.resource === "cpu" && typeof row.value === "number",
  );
  const run: Citation[] = [];
  let spanStart = latest.at;
  let newer = latest;
  let reason: string | null = null;
  if (!first || !latest.sample.boot) reason = "boot identity or utilisation is unavailable";
  else
    for (const sample of device.recent) {
      const row = sample.sample.readings.find(
        (entry) => entry.metric === "cpuUtil" && entry.resource === "cpu" && typeof entry.value === "number",
      );
      if (sample.at > newer.at) continue;
      if (sample.sample.boot !== latest.sample.boot) reason = "the device restarted inside the window";
      else if (sample.sample.run !== undefined && latest.sample.run !== undefined && sample.sample.run !== latest.sample.run)
        reason = "the collector restarted inside the window";
      else if (newer.at - sample.at > 2.5 * cadence) reason = "a reporting gap interrupts the window";
      else if (!row || row.source !== first.source) reason = "utilisation is missing or from another source";
      else if (Number(row.value) < threshold) reason = `utilisation fell below ${threshold}%`;
      if (reason) break;
      run.push({ at: sample.at, label: `cpu · cpuUtil · ${percent(Number(row!.value))} · ${row!.source}` });
      spanStart = sample.at;
      newer = sample;
    }
  const span = latest.at - spanStart;
  const coverage = run.length ? Math.min(1, (run.length * cadence) / (span + cadence)) : 0;
  const sustained = !reason && span >= 600_000 && coverage >= 0.8;
  return { sustained, span, coverage, samples: run.length, reason, run };
}

/**
 * Slot-based identities cannot detect replacement by identical hardware. Any answer that leans on such a
 * resource says so, and none claims verified continuity.
 */
export function slotCaveat(observation: Observation, resources: Iterable<string>) {
  const slot = new Set(
    (observation.sample.identities ?? []).filter((row) => row.basis === "slot").map((row) => row.resource),
  );
  const named = [...new Set(resources)].filter((resource) => slot.has(resource));
  return named.length
    ? ` Identity of ${named.join(", ")} is slot-based, so replacement by identical hardware cannot be detected and its history is not verified as one device.`
    : "";
}

/** Memory readings keep their source semantics. They are never merged into one "memory usage" number. */
function memoryContext(rows: Reading[]) {
  const number = (metric: Reading["metric"], resource = "system") =>
    rows.find((row) => row.metric === metric && row.resource === resource && typeof row.value === "number");
  const parts: string[] = [];
  const available = number("ramAvailable");
  const total = number("ramTotal");
  if (available)
    parts.push(
      `physical RAM available is ${displayReading(available)}${total ? ` of ${displayReading(total)}` : ""}`,
    );
  const pressure = number("memoryPressure");
  if (pressure?.source === "windows_counters")
    parts.push(
      `Windows committed memory in use is ${percent(Number(pressure.value))} of the commit limit, which is a commit charge and not physical RAM utilisation`,
    );
  else if (pressure?.source === "procfs")
    parts.push(
      `Linux memory pressure (PSI) shows tasks stalled on memory for ${percent(Number(pressure.value))} of the last 10 seconds, which is stall time and not RAM utilisation`,
    );
  const paging = number("paging");
  if (paging)
    parts.push(
      `paging is ${displayReading(paging)}${paging.source === "windows_counters" ? " (Windows hard paging can include file-backed reads)" : " (Linux swap-in and swap-out pages)"}`,
    );
  return { parts, rows: [available, total, pressure, paging].filter((row): row is Reading => !!row) };
}

export function explainHardware(
  device: HardwareDevice,
  question: Question,
  workload?: Workload,
  candidates: HardwareDevice[] = [],
  now: number = Date.now(),
) {
  const fresh = currentObservation(device, now);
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
      const latest = currentObservation(candidate, now);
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
            .join(" ") +
            " Free dedicated VRAM alone does not establish that a model will run: weights, context, runtime overhead and other workloads also need memory." +
            slotCaveat(fresh, pairs.map(({ total }) => total.resource)),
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
    const peaks: HistorySeries[] = (device.history?.series ?? []).filter(
      (row) => used && row.metric === "ramUsed" && row.source === used.source && row.boot === fresh.sample.boot,
    );
    // Only the newest identity epoch is comparable with the current sample.
    const comparable = peaks.filter((row) => row.epoch === Math.max(...peaks.map((entry) => entry.epoch)));
    const peak = comparable
      .flatMap((row) => row.points.map((point) => ({ ...point, source: row.source })))
      .reduce<{ t: number; max: number; n: number; source: string } | undefined>(
        (max, row) => (!max || row.max > max.max ? row : max),
        undefined,
      );
    if (peak) {
      const coverage = device.history?.coverage.ratio;
      warnings.push(
        `Historical sampled RAM peak in retained comparable buckets was ${(peak.max / gib).toFixed(2)} GiB` +
          (coverage === null || coverage === undefined ? "." : ` (${percent(coverage * 100)} of the ${device.history!.range} window was covered).`),
      );
      history.push({
        at: peak.t,
        label: `Hourly RAM peak · ${(peak.max / gib).toFixed(2)} GiB · ${peak.n} samples · ${peak.source}`,
      });
    }
    const context = memoryContext(readings);
    if (context.parts.length) warnings.push(`In the current sample ${context.parts.join("; ")}.`);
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
      `Current memory and volume capacity are recorded separately. ${warnings.join(" ")} A time-to-full forecast requires comparable changes over a longer window.${slotCaveat(
        fresh,
        rows.map((row) => row.resource),
      )}`,
      [...rows.map((row) => cite(row)), ...history],
    );
  }
  const cpu = get("cpuUtil", "cpu");
  const episode = sustainedCpu(device, fresh);
  const context = memoryContext(readings);
  const gpu = readings.filter(
    (row) => row.metric === "gpuUtil" && typeof row.value === "number",
  );
  const io = readings.filter(
    (row) => ["diskRead", "diskWrite"].includes(row.metric) && typeof row.value === "number",
  );
  const cores = readings.filter(
    (row) => row.metric === "cpuUtil" && /^cpu-\d+$/.test(row.resource) && typeof row.value === "number",
  );
  const saturated = cores.filter((row) => Number(row.value) >= 85);
  const gaps = [
    !gpu.length && "GPU activity",
    !io.length && "storage activity",
    !context.parts.length && "memory pressure",
    !cores.length && "per-processor utilisation",
  ].filter(Boolean);
  const siblings = [
    cores.length ? `${saturated.length} of ${cores.length} logical processors were at or above 85% in the latest sample` : null,
    gpu.length ? `GPU utilisation was ${gpu.map((row) => percent(Number(row.value))).join(", ")}` : null,
    io.length ? `storage activity was recorded on ${new Set(io.map((row) => row.resource)).size} drive(s)` : null,
    ...context.parts,
  ].filter(Boolean);
  const evidence = [
    ...(cpu ? [cite(cpu)] : []),
    ...[...gpu, ...io.slice(0, 4), ...context.rows].map((row) => cite(row)),
  ];
  const span = `${Math.round(episode.span / 60_000)} minutes with ${percent(episode.coverage * 100)} report coverage`;
  if (question === "upgrade") {
    if (!episode.sustained)
      return answer(
        "There is insufficient comparable evidence to recommend a hardware purchase. A single busy moment, or a window interrupted by a restart or gap, does not establish a bottleneck.",
        cpu ? [cite(cpu)] : [],
      );
    // Repeatability: several well covered hourly buckets at high mean utilisation on at least two days.
    const buckets = (device.history?.series ?? [])
      .filter((row) => row.metric === "cpuUtil" && row.resource === "cpu" && row.source === cpu?.source)
      .flatMap((row) => row.points)
      .filter((point) => point.mean >= 85 && point.n >= 30);
    const days = new Set(buckets.map((point) => Math.floor(point.t / 86_400_000)));
    if (buckets.length < 3 || days.size < 2)
      return answer(
        `Processor load was sustained for ${span}, but retained history does not show it repeating (${buckets.length} well covered hours at or above 85% on ${days.size} day(s) in the retained window). One episode is not evidence for a purchase. Record whether it recurs with the same workload.`,
        [run0(episode), run1(episode)].filter((entry): entry is Citation => !!entry),
      );
    return answer(
      `Processor load was sustained for ${span} and recurred in ${buckets.length} retained hours across ${days.size} days. Processor capacity is a candidate resource class only if the same workload is the cause, which these readings cannot confirm. ${
        gaps.length ? `Evidence is missing for ${gaps.join(", ")}, so those alternatives are not rejected. ` : ""
      }Storage latency and the workload's own scaling are not collected. Compatibility of any replacement (socket, cooling, firmware, power) must be checked before any purchase decision.`,
      [run0(episode), run1(episode)].filter((entry): entry is Citation => !!entry),
    );
  }
  return episode.sustained
    ? answer(
        `CPU utilisation was sustained at or above 85% for ${span}, measured at the reported cadence in one boot and collector run. ${
          siblings.length ? `In the same sample: ${siblings.join("; ")}. ` : ""
        }${gaps.length ? `Not measured or unavailable: ${gaps.join(", ")}. ` : ""}`,
        [run0(episode), run1(episode), ...evidence].filter((entry): entry is Citation => !!entry),
        "CPU contention is a possible cause. A busy resource alone does not establish why an application is slow; compare the affected workload with memory pressure, paging and storage activity.",
      )
    : answer(
        `The available readings do not establish a sustained bottleneck${
          episode.reason ? ` (${episode.reason})` : ""
        }. ${siblings.length ? `Latest sample: ${siblings.join("; ")}. ` : ""}${
          gaps.length ? `Not measured or unavailable: ${gaps.join(", ")}.` : ""
        }`,
        evidence,
      );
}

const run0 = (episode: ReturnType<typeof sustainedCpu>) => episode.run[0];
const run1 = (episode: ReturnType<typeof sustainedCpu>) => (episode.run.length > 1 ? episode.run.at(-1) : undefined);
