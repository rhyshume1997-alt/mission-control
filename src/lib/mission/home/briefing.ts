import type { NormalizedTelemetry } from "../host/telemetry.ts";
import type { CharacterStatus, OfficeSnapshot } from "../characters/office-state.ts";

/**
 * Home page logic, kept pure so it can be tested. Every sentence is built from a record that was passed in.
 * When there is nothing recorded, the functions say so instead of filling the gap.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
export const STALE_MS = 10 * 60 * 1000;

// ---------- Machines: plain words first, measurements underneath ----------

export type Mood = "comfortable" | "busy" | "struggling" | "stale" | "no_data";
export type MachineInput = { name: string; collectedAt: number | null; payload: NormalizedTelemetry | null; revoked?: boolean };
export type MachineHealth = { name: string; mood: Mood; headline: string; reasons: string[]; facts: { label: string; value: string }[]; observedAt: number | null };

const pct = (used: number | null | undefined, total: number | null | undefined) => (used != null && total ? (used / total) * 100 : null);
const gib = (b: number | null | undefined) => (b == null ? null : `${(b / 1024 ** 3).toFixed(1)} GB`);

/** Thresholds are deliberately simple and written down, so "busy" and "struggling" always mean the same thing. */
export const moodThresholds = {
  cpu: { busy: 60, struggling: 90 },
  ram: { busy: 80, struggling: 92 },
  vram: { busy: 85, struggling: 97 },
  gpu: { busy: 60 },
  cpuTempC: { struggling: 90 },
  gpuTempC: { struggling: 85 },
  disk: { busy: 85, struggling: 95 },
} as const;

export function machineHealth(m: MachineInput, now: number): MachineHealth {
  const p = m.payload;
  if (!p || m.collectedAt == null) {
    return { name: m.name, mood: "no_data", headline: "No readings yet", reasons: ["Nothing has reported from this machine."], facts: [], observedAt: null };
  }
  const facts: MachineHealth["facts"] = [];
  const busy: string[] = [];
  const struggling: string[] = [];
  const cpu = p.cpu.percent;
  if (cpu != null) {
    facts.push({ label: "Processor", value: `${Math.round(cpu)}%` });
    if (cpu >= moodThresholds.cpu.struggling) struggling.push(`the processor is at ${Math.round(cpu)}%`);
    else if (cpu >= moodThresholds.cpu.busy) busy.push(`the processor is at ${Math.round(cpu)}%`);
  }
  const ram = pct(p.memory.usedBytes, p.memory.totalBytes);
  if (ram != null) {
    facts.push({ label: "Memory", value: `${gib(p.memory.usedBytes)} of ${gib(p.memory.totalBytes)}` });
    if (ram >= moodThresholds.ram.struggling) struggling.push(`memory is ${Math.round(ram)}% full`);
    else if (ram >= moodThresholds.ram.busy) busy.push(`memory is ${Math.round(ram)}% full`);
  }
  if (p.gpu) {
    if (p.gpu.utilPercent != null) {
      facts.push({ label: "Graphics", value: `${Math.round(p.gpu.utilPercent)}%` });
      if (p.gpu.utilPercent >= moodThresholds.gpu.busy) busy.push(`the graphics card is at ${Math.round(p.gpu.utilPercent)}%`);
    }
    const vram = pct(p.gpu.vramUsedBytes, p.gpu.vramTotalBytes);
    if (vram != null) {
      facts.push({ label: "Graphics memory", value: `${gib(p.gpu.vramUsedBytes)} of ${gib(p.gpu.vramTotalBytes)}` });
      if (vram >= moodThresholds.vram.struggling) struggling.push(`graphics memory is ${Math.round(vram)}% full`);
      else if (vram >= moodThresholds.vram.busy) busy.push(`graphics memory is ${Math.round(vram)}% full`);
    }
    if (p.gpu.tempC != null) {
      facts.push({ label: "Graphics temperature", value: `${Math.round(p.gpu.tempC)}°C` });
      if (p.gpu.tempC >= moodThresholds.gpuTempC.struggling) struggling.push(`the graphics card is ${Math.round(p.gpu.tempC)}°C`);
    }
  }
  if (p.cpu.tempC != null) {
    facts.push({ label: "Processor temperature", value: `${Math.round(p.cpu.tempC)}°C` });
    if (p.cpu.tempC >= moodThresholds.cpuTempC.struggling) struggling.push(`the processor is ${Math.round(p.cpu.tempC)}°C`);
  }
  for (const d of p.storage ?? []) {
    const used = pct(d.usedBytes, d.totalBytes);
    if (used == null) continue;
    if (used >= moodThresholds.disk.struggling) struggling.push(`${d.mount} is ${Math.round(used)}% full`);
    else if (used >= moodThresholds.disk.busy) busy.push(`${d.mount} is ${Math.round(used)}% full`);
  }
  if (now - m.collectedAt > STALE_MS) {
    const mins = Math.round((now - m.collectedAt) / 60_000);
    return { name: m.name, mood: "stale", headline: "Out of touch", reasons: [`The last reading is ${mins >= 120 ? `${Math.round(mins / 60)} hours` : `${mins} minutes`} old, so these figures may be wrong.`], facts, observedAt: m.collectedAt };
  }
  if (struggling.length) return { name: m.name, mood: "struggling", headline: "Struggling", reasons: struggling.map(capital), facts, observedAt: m.collectedAt };
  if (busy.length) return { name: m.name, mood: "busy", headline: "Busy", reasons: busy.map(capital), facts, observedAt: m.collectedAt };
  return { name: m.name, mood: "comfortable", headline: "Comfortable", reasons: facts.length ? ["Everything measured is within normal limits."] : ["It is reporting, but sent no measurements."], facts, observedAt: m.collectedAt };
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1) + ".";

// ---------- Attention: only things that are really waiting on the owner ----------

export type AttentionItem = { id: string; priority: 1 | 2 | 3; title: string; detail: string; to: string; kind: "approval" | "failure" | "review" | "machine" | "worker" };

export function attentionItems(s: OfficeSnapshot | null, machines: MachineHealth[], now: number): AttentionItem[] {
  const items: AttentionItem[] = [];
  if (s) {
    const titleOf = (taskId: string) => s.tasks.find((t) => t.id === taskId)?.title ?? "a task";
    for (const a of s.approvals.filter((x) => x.state === "pending")) {
      items.push({ id: `approval:${a.id}`, priority: 1, kind: "approval", title: `Approve or refuse: ${titleOf(a.taskId)}`, detail: "An agent is waiting for your decision before it can continue.", to: "/agents" });
    }
    for (const r of s.reviews.filter((x) => x.state === "awaiting_owner")) {
      items.push({ id: `review:${r.id}`, priority: 1, kind: "review", title: `Review needs your call: ${titleOf(r.rootTaskId)}`, detail: "The reviewers could not settle it, or a step failed. You decide.", to: "/agents" });
    }
    for (const t of s.tasks.filter((x) => (x.state === "failed" || x.state === "timed_out") && x.finishedAt != null && now - x.finishedAt < DAY_MS)) {
      items.push({ id: `failed:${t.id}`, priority: 2, kind: "failure", title: `Failed: ${t.title}`, detail: t.state === "timed_out" ? "It ran out of time." : "It stopped with an error. The run record says why.", to: "/agents" });
    }
    const waitingOnWorker = s.tasks.some((t) => t.state === "queued" && t.providerId.startsWith("worker-"));
    for (const w of s.workers.filter((x) => !x.online)) {
      if (waitingOnWorker) items.push({ id: `worker:${w.id}`, priority: 2, kind: "worker", title: `${w.name} is offline`, detail: "Desktop work is queued and cannot start until it reconnects.", to: "/agents" });
    }
  }
  for (const m of machines) {
    if (m.mood === "struggling") items.push({ id: `machine:${m.name}`, priority: 2, kind: "machine", title: `${m.name} is struggling`, detail: m.reasons.join(" "), to: "/systems" });
    if (m.mood === "stale") items.push({ id: `machine:${m.name}`, priority: 3, kind: "machine", title: `${m.name} has gone quiet`, detail: m.reasons.join(" "), to: "/systems" });
  }
  return items.sort((a, b) => a.priority - b.priority);
}

// ---------- The briefing Ozo presents ----------

export type Briefing = { greeting: string; lines: string[]; calm: boolean };

export function greetingFor(hour: number, name: string): string {
  const part = hour < 5 ? "Still up" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return name ? `${part}, ${name}` : part;
}

export function briefing(s: OfficeSnapshot | null, statuses: CharacterStatus[], machines: MachineHealth[], attention: AttentionItem[], now: number, hour: number, name: string): Briefing {
  const lines: string[] = [];
  if (!s) {
    lines.push("I cannot reach Mission Control's records right now, so I will not guess what happened.");
    return { greeting: greetingFor(hour, name), lines, calm: false };
  }
  const recent = s.runs.filter((r) => now - r.finishedAt < DAY_MS);
  const ok = recent.filter((r) => r.outcome === "succeeded").length;
  const bad = recent.length - ok;
  if (recent.length === 0) lines.push("No agent work ran in the last 24 hours.");
  else lines.push(`In the last 24 hours, ${plural(ok, "task")} finished${bad ? ` and ${plural(bad, "run")} did not succeed` : ""}.`);

  const working = statuses.filter((c) => c.presence === "live" && c.state !== "wait");
  const ready = statuses.filter((c) => c.presence === "available");
  const notConnected = statuses.filter((c) => c.presence === "not_connected").length;
  if (working.length) lines.push(`${list(working.map((c) => cap(c.id)))} ${working.length === 1 ? "is" : "are"} working now.`);
  else lines.push(ready.length ? `Nobody is working right now. ${list(ready.map((c) => cap(c.id)))} ${ready.length === 1 ? "is" : "are"} ready.` : "Nobody is working right now.");
  if (notConnected) lines.push(`${plural(notConnected, "teammate")} ${notConnected === 1 ? "is" : "are"} not connected yet.`);

  const queued = s.tasks.filter((t) => t.state === "queued").length;
  if (queued) lines.push(`${plural(queued, "task")} ${queued === 1 ? "is" : "are"} queued.`);

  const decisions = attention.filter((a) => a.kind === "approval" || a.kind === "review").length;
  if (decisions) lines.push(`${plural(decisions, "decision")} ${decisions === 1 ? "is" : "are"} waiting for you.`);

  const known = machines.filter((m) => m.mood !== "no_data");
  if (known.length) {
    const worst = known.find((m) => m.mood === "struggling") ?? known.find((m) => m.mood === "stale") ?? known.find((m) => m.mood === "busy");
    lines.push(worst ? `${worst.name} is ${worst.mood === "stale" ? "out of touch" : worst.mood}.` : `Your machines are comfortable.`);
  } else lines.push("No machine has reported readings yet.");

  return { greeting: greetingFor(hour, name), lines, calm: attention.length === 0 };
}

// ---------- Recent activity, newest first, each line pointing at its record ----------

export type Happening = { id: string; at: number; text: string; tone: "ok" | "bad" | "info"; to: string };

export function recentActivity(s: OfficeSnapshot | null, limit = 8): Happening[] {
  if (!s) return [];
  const titleOf = (taskId: string) => s.tasks.find((t) => t.id === taskId)?.title ?? "A task";
  const out: Happening[] = [];
  for (const r of s.runs) out.push({ id: `run:${r.id}`, at: r.finishedAt, tone: r.outcome === "succeeded" ? "ok" : "bad", text: `${titleOf(r.taskId)} ${r.outcome === "succeeded" ? "finished" : r.outcome.replaceAll("_", " ")}`, to: "/agents" });
  for (const t of s.tasks) if (t.startedAt != null && t.state === "running") out.push({ id: `start:${t.id}`, at: t.startedAt, tone: "info", text: `${t.title} started`, to: "/agents" });
  for (const v of s.reviews) out.push({ id: `review:${v.id}:${v.updatedAt}`, at: v.updatedAt, tone: v.state === "accepted" || v.state === "owner_accepted" ? "ok" : v.state === "owner_rejected" ? "bad" : "info", text: `Review of ${titleOf(v.rootTaskId)}: ${reviewWords[v.state] ?? v.state.replaceAll("_", " ")}`, to: "/agents" });
  return out.sort((a, b) => b.at - a.at).slice(0, limit);
}
const reviewWords: Record<string, string> = { in_progress: "in progress", accepted: "accepted by the reviewer", awaiting_owner: "waiting for you", owner_accepted: "you accepted it", owner_rejected: "you rejected it" };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const cap = (id: string) => ({ ozo: "Ozo", claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini", qwen: "Qwen", meta: "Meta", grok: "Grok" })[id] ?? id;
function list(xs: string[]): string {
  if (xs.length <= 1) return xs.join("");
  return `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
}
