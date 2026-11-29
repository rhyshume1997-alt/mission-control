import { currentObservation } from "../hardware-explain.ts";
import type { HardwareDevice } from "../hardware.ts";
import { catalogue, matchCatalogue } from "./catalogue.ts";
import { taskKinds, tokensPerSecond, type ModelInfo, type PerfRecord, type RuntimeSnapshot, type TaskKind } from "./contracts.ts";
import { describe, estimate, type Estimate, type MemoryEvidence } from "./estimator.ts";
import { recommend, type Task } from "./routing.ts";

const gib = 1024 ** 3;
/** Runtimes are read on demand, not polled, so a snapshot is current for five minutes. */
export const runtimeFreshMs = 300_000;

export type Line = { text: string; at?: number };
export type AiAnswer = {
  question: string;
  headline: string;
  /** Recorded facts, as reported by a runtime or sensor. */
  facts: Line[];
  /** Values computed from recorded facts. */
  derived: Line[];
  /** Estimates, always with assumptions. */
  estimates: Line[];
  hypotheses: Line[];
  recommendations: Line[];
  /** Evidence that would be needed and is absent. */
  missing: string[];
  citations: { at: number; label: string }[];
  confidence: "low" | "moderate";
};
export type RuntimeView = { snapshot: RuntimeSnapshot; enabled: boolean };
export type AiContext = { runtimes: RuntimeView[]; hardware: HardwareDevice | null; perf: PerfRecord[]; now: number };
export type Question =
  | { kind: "status" }
  | { kind: "fit"; model: string; contextTokens: number }
  | { kind: "route"; task: Task }
  | { kind: "contention" }
  | { kind: "compare"; a: string; b: string; contextTokens: number };

const empty = (question: string, headline: string): AiAnswer => ({
  question, headline, facts: [], derived: [], estimates: [], hypotheses: [], recommendations: [], missing: [], citations: [], confidence: "low",
});
const iso = (at: number) => new Date(at).toISOString();
const size = (bytes: number) => `${(bytes / gib).toFixed(2)} GiB`;

/** A runtime is current only if enabled, reachable and read recently. Otherwise it is history. */
export function currentRuntime(view: RuntimeView, now: number): RuntimeSnapshot | null {
  const s = view.snapshot;
  return view.enabled && s.status === "reachable" && now - s.at <= runtimeFreshMs && s.at <= now + 60_000 ? s : null;
}

/** Same-sample dedicated VRAM and available RAM from a current, authorised hardware observation. */
export function memoryEvidence(hardware: HardwareDevice | null, now: number): MemoryEvidence | null {
  const current = hardware ? currentObservation(hardware, now) : null;
  if (!current) return null;
  const rows = current.sample.readings;
  const number = (metric: string, resource: string) => {
    const row = rows.find((r) => r.metric === metric && r.resource === resource && typeof r.value === "number");
    return row ? { value: Number(row.value), source: row.source } : null;
  };
  let best: { total: number; used: number; resource: string; source: string } | null = null;
  for (const total of rows.filter((r) => r.metric === "vramTotal" && typeof r.value === "number")) {
    const used = number("vramUsed", total.resource);
    if (used && used.source === total.source && used.value <= Number(total.value) && (!best || Number(total.value) > best.total))
      best = { total: Number(total.value), used: used.value, resource: total.resource, source: total.source };
  }
  const ram = number("ramAvailable", "system");
  return {
    vramTotal: best?.total ?? null,
    vramUsed: best?.used ?? null,
    ramAvailable: ram?.value ?? null,
    at: current.at,
    source: best ? `${best.resource} · ${best.source}` : "system",
  };
}

function installed(context: AiContext) {
  const out: { runtime: string; model: ModelInfo }[] = [];
  for (const view of context.runtimes) {
    const snap = currentRuntime(view, context.now);
    if (snap) for (const model of snap.models) out.push({ runtime: snap.runtime, model });
  }
  return out;
}

function measuredSpeeds(context: AiContext) {
  return context.perf
    .filter((p) => context.now - p.at <= 30 * 86_400_000)
    .map((p) => ({ model: p.model, tokensPerSecond: tokensPerSecond(p), at: p.at }));
}

const stateLine = (view: RuntimeView, now: number): Line => {
  const s = view.snapshot;
  const current = currentRuntime(view, now);
  const label = !view.enabled ? "disabled" : s.status !== "reachable" ? s.status : current ? "current" : "stale";
  return { text: `Runtime ${s.runtime} (${s.kind}${s.version ? ` ${s.version}` : ""}) is ${label}; last read ${iso(s.at)}${s.source === "fixture" ? " (fixture data)" : ""}.`, at: s.at };
};

export function explainLocalAi(q: Question, context: AiContext): AiAnswer {
  const { now } = context;
  const memory = memoryEvidence(context.hardware, now);
  const a = empty(q.kind, "");
  const cite = (at: number, label: string) => a.citations.push({ at, label });
  const hardwareNote = () => {
    if (!memory) a.missing.push("A current, authorised hardware observation with dedicated VRAM total and used from the same sample.");
    else cite(memory.at, `Hardware · ${memory.source} · VRAM ${size(memory.vramUsed ?? 0)} of ${size(memory.vramTotal ?? 0)} used`);
  };

  if (q.kind === "status") {
    a.headline = "Local AI runtime status";
    if (!context.runtimes.length) {
      a.headline = "No runtime is configured.";
      a.missing.push("A configured private runtime endpoint and an explicit refresh.");
      return a;
    }
    for (const view of context.runtimes) {
      a.facts.push(stateLine(view, now));
      cite(view.snapshot.at, `Runtime ${view.snapshot.runtime} snapshot`);
      const snap = currentRuntime(view, now);
      if (!snap) {
        a.missing.push(`Runtime ${view.snapshot.runtime}: no current read. Retained history is not current state.`);
        continue;
      }
      a.facts.push({ text: `${snap.models.length} installed model(s) using ${size(snap.models.reduce((n, m) => n + m.sizeBytes, 0))} of runtime storage.`, at: snap.at });
      for (const m of snap.loaded) {
        const share = m.sizeBytes ? (m.vramBytes / m.sizeBytes) * 100 : 0;
        a.facts.push({ text: `Loaded: ${m.name}, ${size(m.sizeBytes)} total, ${size(m.vramBytes)} in dedicated VRAM.`, at: snap.at });
        a.derived.push({ text: `${m.name} is ${share.toFixed(0)}% on the GPU and ${(100 - share).toFixed(0)}% on the CPU and system RAM.`, at: snap.at });
      }
      for (const code of snap.errors) a.facts.push({ text: `Runtime reported error code: ${code}.`, at: snap.at });
    }
    a.confidence = "moderate";
    return a;
  }

  if (q.kind === "fit" || q.kind === "compare") {
    const names = q.kind === "fit" ? [q.model] : [q.a, q.b];
    a.headline = q.kind === "fit" ? `Can ${q.model} run?` : `Compare ${q.a} and ${q.b}`;
    hardwareNote();
    const pool = installed(context);
    const estimates: { name: string; est: Estimate; entry: ReturnType<typeof matchCatalogue>; info: ModelInfo | null }[] = [];
    for (const name of names) {
      const have = pool.find((p) => p.model.name === name)?.model ?? null;
      const entry = matchCatalogue(name);
      if (!have && !entry) {
        a.missing.push(`${name}: not installed in a current runtime and not in the catalogue, so nothing is known about it.`);
        continue;
      }
      const base: ModelInfo = have ?? { name, digest: null, sizeBytes: 0, family: entry!.family, paramsB: entry!.paramsB, quantization: "Q4_K_M", format: "gguf", contextLength: entry!.contextMax, layers: entry!.layers, kvHeads: entry!.kvHeads, headDim: entry!.headDim, modifiedAt: null };
      const model: ModelInfo = have && entry && !(have.layers && have.kvHeads && have.headDim)
        ? { ...have, layers: entry.layers, kvHeads: entry.kvHeads, headDim: entry.headDim, contextLength: have.contextLength ?? entry.contextMax }
        : base;
      const loaded = context.runtimes.flatMap((v) => currentRuntime(v, now)?.loaded ?? []);
      const est = estimate({ model, contextTokens: q.contextTokens, memory, loaded });
      estimates.push({ name, est, entry, info: have });
      a.facts.push(have ? { text: `${name} is installed: ${size(have.sizeBytes)} on disk${have.quantization ? `, ${have.quantization}` : ""}${have.paramsB ? `, ${have.paramsB}B parameters` : ""}.`, at: pool.length ? now : undefined } : { text: `${name} is not installed. Figures below use the catalogue and assume a 4-bit quantisation.` });
      a.estimates.push({ text: describe(name, est) });
      for (const w of est.warnings) a.hypotheses.push({ text: w });
      for (const m of est.missing) a.missing.push(`${name}: ${m}`);
      for (const assumption of est.assumptions) a.estimates.push({ text: `Assumption: ${assumption}` });
    }
    const speeds = measuredSpeeds(context);
    for (const e of estimates) {
      const s = speeds.filter((x) => x.model === e.name).sort((x, y) => y.at - x.at)[0];
      if (s) {
        a.facts.push({ text: `Measured ${s.tokensPerSecond.toFixed(1)} tokens per second for ${e.name}, runtime-reported timing.`, at: s.at });
        cite(s.at, `Measured throughput · ${e.name}`);
      } else a.missing.push(`${e.name}: no measured throughput. Any speed expectation would be a guess.`);
    }
    if (q.kind === "compare" && estimates.length === 2) {
      for (const task of taskKinds) {
        const [x, y] = estimates;
        const lx = x!.entry?.capabilities[task] ?? null;
        const ly = y!.entry?.capabilities[task] ?? null;
        if (lx !== null && ly !== null && lx !== ly)
          a.derived.push({ text: `For ${task}, catalogue guidance rates ${lx > ly ? x!.name : y!.name} higher (${Math.max(lx, ly)} against ${Math.min(lx, ly)} of 3). This is qualitative, not a benchmark.` });
      }
      for (const e of estimates) for (const limit of e.entry?.limitations ?? []) a.hypotheses.push({ text: `${e.name} limitation: ${limit}` });
    }
    const verdicts = estimates.map((e) => e.est.verdict);
    a.headline += verdicts.length ? `: ${estimates.map((e) => `${e.name} ${e.est.verdict.replaceAll("_", " ")}`).join("; ")}` : ": insufficient evidence";
    a.recommendations.push({ text: "Treat any fit verdict as guidance. Load the model with a small context first and watch the runtime's reported VRAM use before relying on it." });
    a.confidence = estimates.length && estimates.every((e) => e.est.confidence === "moderate") ? "moderate" : "low";
    return a;
  }

  if (q.kind === "route") {
    a.headline = `Which model for ${q.task.kind}?`;
    hardwareNote();
    const pool = installed(context);
    const route = recommend(q.task, {
      installed: [...new Map(pool.map((p) => [p.model.name, p.model])).values()],
      loaded: context.runtimes.flatMap((v) => currentRuntime(v, now)?.loaded ?? []),
      memory, measured: measuredSpeeds(context), includeCatalogue: true,
    });
    if (!pool.length) a.missing.push("An installed-model inventory from a current runtime. Without it only catalogue entries, which are not installed, can be named.");
    const best = route.ranked.find((r) => r.source === "installed") ?? route.ranked[0];
    for (const r of route.ranked.slice(0, 4)) {
      a.recommendations.push({ text: `${r.name}${r.source === "catalogue" ? " (not installed)" : ""}: score ${r.score}. ${r.reasons.join(" ")}` });
      a.estimates.push({ text: describe(r.name, r.estimate) });
    }
    for (const x of route.rejected.slice(0, 6)) a.hypotheses.push({ text: `Excluded ${x.name}: ${x.reason}` });
    a.missing.push(...route.missing);
    a.headline = best ? `For ${q.task.kind}, ${best.name} ranks first${best.source === "catalogue" ? " but is not installed" : ""}.` : `No suitable model found for ${q.task.kind}.`;
    a.recommendations.push({ text: "This is a recommendation only. Mission Control has not loaded, downloaded or run anything." });
    a.confidence = best && best.estimate.confidence === "moderate" && best.source === "installed" ? "moderate" : "low";
    return a;
  }

  // contention
  a.headline = "Resource contention";
  hardwareNote();
  const runtimes = context.runtimes.map((v) => ({ v, snap: currentRuntime(v, now) }));
  if (!runtimes.some((r) => r.snap)) a.missing.push("A current runtime snapshot.");
  const loaded = runtimes.flatMap((r) => (r.snap ? r.snap.loaded.map((m) => ({ ...m, runtime: r.snap!.runtime, at: r.snap!.at })) : []));
  const held = loaded.reduce((n, m) => n + m.vramBytes, 0);
  for (const m of loaded) {
    a.facts.push({ text: `${m.name} on ${m.runtime}: ${size(m.vramBytes)} of ${size(m.sizeBytes)} in dedicated VRAM.`, at: m.at });
    cite(m.at, `Runtime ${m.runtime} loaded model ${m.name}`);
    if (m.vramBytes < m.sizeBytes) a.derived.push({ text: `${m.name} is partly on the CPU (${size(m.sizeBytes - m.vramBytes)}), which lowers throughput.`, at: m.at });
  }
  const aligned = memory && loaded.length ? Math.max(...loaded.map((m) => Math.abs(m.at - memory.at))) : null;
  if (memory && memory.vramUsed !== null && loaded.length && aligned !== null) {
    if (aligned <= 120_000) {
      const other = memory.vramUsed - held;
      a.derived.push({ text: `Dedicated VRAM in use is ${size(memory.vramUsed)}; runtimes account for ${size(held)}, leaving ${other > 0 ? size(other) : "no"} unattributed${other > 0 ? " (other processes, or runtime overhead not in the reported size)" : ""}.`, at: memory.at });
      if (other > 1 * gib) a.hypotheses.push({ text: "Another GPU workload may be competing for dedicated memory. Mission Control cannot identify it without approved workload attribution." });
    } else a.missing.push(`The runtime and hardware readings are ${Math.round(aligned / 1000)} seconds apart, too far to compare memory use.`);
  }
  const workload = context.hardware ? currentObservation(context.hardware, now)?.sample.readings.find((r) => r.metric === "workload" && typeof r.value === "string") : null;
  if (workload) a.facts.push({ text: `Hardware workload classification: ${String(workload.value)}.` });
  if (workload && /game/.test(String(workload.value))) a.hypotheses.push({ text: "A game and AI work were observed together. Their effect on each other cannot be established without frame-time evidence." });
  a.recommendations.push({ text: loaded.length > 1 ? "Consider unloading idle models. Mission Control will not do this without the models gate and your confirmation." : "No action is suggested from the evidence available." });
  a.confidence = memory && loaded.length ? "moderate" : "low";
  return a;
}

export { taskKinds, catalogue };
export type { TaskKind };
