import { execFile } from "node:child_process";
import { ozoLocalPolicy, type ModeId } from "../agents/modes.ts";
import { ozoLocalOptions, ozoModel, type ChatMessage, type Why } from "../workspace/ozo-route.ts";
import type { OzoProvider } from "./ozo-provider.ts";

/**
 * Ozo's small local brain (Qwen 3.5 4B) on the desktop's own Ollama. It reuses the existing pieces: the operating mode
 * (agents/modes.ts), the loopback Ollama provider, the shared inference lease and the host's memory-pressure reading.
 * Nothing here runs while idle: no timer exists until the model has been used, and the timer ends when it has unloaded.
 *
 * - The model loads only for a request, with a 4,096 token window, thinking off, temperature 0 and keep_alive 30s.
 * - In Creative, Gaming and Low resource mode, or while a heavy app (DaVinci Resolve, Remotion, Whisper) or memory pressure
 *   is present, it does not load at all, and Ozo says so plainly.
 * - If one of those appears while it is loaded, it is unloaded (keep_alive 0) once the current request has finished. A running
 *   request is never cut short, except when the owner cancels.
 * - There is no fallback to any paid service. If the model cannot be used, the caller uses deterministic paths and asks the owner.
 */
export type OzoLocalDeps = {
  provider: () => OzoProvider | undefined;
  mode: () => ModeId;
  /** The name of a heavy app that is running, or null. May be asynchronous. */
  heavyApp: () => Promise<string | null> | string | null;
  /** A reason memory is short right now, or null (the host's existing pressure reading). */
  pressure: () => string | null;
  lease: { acquire: (id: string) => boolean; release: (id: string) => void };
  clock?: () => number;
  model?: string;
  /** How often a loaded model is checked for a heavy app. Runs only while the model is loaded. */
  watchMs?: number;
  audit?: (action: string, detail: string) => void;
};
export type Gate = { ok: true } | { ok: false; why: Why };
export type LocalResult = { ok: true; text: string } | { ok: false; why: Why };

export function createOzoLocal(deps: OzoLocalDeps) {
  const now = deps.clock ?? Date.now;
  const model = deps.model ?? ozoModel;
  const watchMs = deps.watchMs ?? 10_000;
  let inflight: AbortController | null = null;
  let loadedUntil = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let closed = false;
  let leaseSeq = 0;

  const modeName = () => ozoLocalPolicy(deps.mode()).name;
  /** Mode, then heavy app, then memory pressure. The first thing that forbids the model is the reason given. */
  async function gate(): Promise<Gate> {
    const mode = deps.mode();
    if (!ozoLocalPolicy(mode).allowed) return { ok: false, why: { kind: "mode", detail: modeName() } };
    const heavy = await deps.heavyApp();
    if (heavy) return { ok: false, why: { kind: "heavy", detail: heavy } };
    const pressure = deps.pressure();
    if (pressure) return { ok: false, why: { kind: "pressure", detail: pressure } };
    return { ok: true };
  }

  async function unload(reason: string) {
    const p = deps.provider();
    loadedUntil = 0;
    stopTimer();
    if (!p?.unload) return;
    try {
      await p.unload(model, AbortSignal.timeout(10_000));
      deps.audit?.("Ozo local model unloaded", `${model}: ${reason}`.slice(0, 200));
    } catch {
      deps.audit?.("Ozo local model unload failed", `${model}: ${reason}`.slice(0, 200));
    }
  }

  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }
  /** The only timer: alive while the model is loaded (30 s keep-alive plus a margin), gone when it has unloaded. */
  function startTimer() {
    if (timer || closed) return;
    timer = setInterval(() => { void tick(); }, watchMs);
    timer.unref?.();
  }
  async function tick() {
    if (now() > loadedUntil + 5_000) { loadedUntil = 0; stopTimer(); return; }
    if (inflight) return;
    const g = await gate();
    if (!g.ok) await unload(`${g.why.kind}: ${g.why.detail}`);
  }

  return {
    gate,
    modeName,
    mode: () => deps.mode(),
    /** Is the model loaded now (as far as this process knows)? Never contacts the runtime. */
    loaded: () => now() < loadedUntil,
    async run(messages: ChatMessage[], o: { format?: object } = {}): Promise<LocalResult> {
      const g = await gate();
      if (!g.ok) {
        // A model still warm from before is unloaded now rather than left to expire.
        if (loadedUntil > now() && !inflight) await unload(`${g.why.kind}: ${g.why.detail}`);
        return g;
      }
      const p = deps.provider();
      if (!p?.complete) return { ok: false, why: { kind: "offline", detail: "no local runtime" } };
      if (inflight) return { ok: false, why: { kind: "busy", detail: "another Ozo request" } };
      const lease = `ozo-local-${++leaseSeq}`;
      if (!deps.lease.acquire(lease)) return { ok: false, why: { kind: "busy", detail: "a local job" } };
      const controller = new AbortController();
      inflight = controller;
      try {
        try {
          const installed = await p.models(AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]));
          if (!installed.some((m) => m.name === model)) return { ok: false, why: { kind: "missing", detail: model } };
        } catch {
          return { ok: false, why: { kind: "offline", detail: "" } };
        }
        try {
          const text = await p.complete(model, messages, { numCtx: ozoLocalOptions.numCtx, numPredict: ozoLocalOptions.numPredict, temperature: ozoLocalOptions.temperature, keepAlive: ozoLocalOptions.keepAlive, think: false, ...(o.format ? { format: o.format } : {}) }, AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]));
          loadedUntil = now() + 30_000;
          startTimer();
          return { ok: true, text };
        } catch {
          return { ok: false, why: { kind: controller.signal.aborted ? "failed" : "offline", detail: "" } };
        }
      } finally {
        inflight = null;
        deps.lease.release(lease);
        // Something heavy appeared while this request was running: unload now that it has finished.
        if (!closed && loadedUntil > now()) {
          const after = await gate();
          if (!after.ok) await unload(`${after.why.kind}: ${after.why.detail}`);
        }
      }
    },
    /** The owner cancelled: the one case where a running request is stopped. */
    cancel() { inflight?.abort(); },
    busy: () => inflight !== null,
    close() { closed = true; stopTimer(); inflight?.abort(); },
  };
}
export type OzoLocal = ReturnType<typeof createOzoLocal>;

// ---- Heavy apps ----
/** Image names that mean a heavy creative job is running. DaVinci Resolve, and Whisper in any of its usual builds. */
const imageHeavy = [/^resolve(\.exe)?$/i, /^davinci ?resolve/i, /whisper/i, /^remotion/i];
/** Command lines of generic runtimes that mean a Remotion render or studio, or a Whisper run. */
const cmdHeavy: [RegExp, string][] = [[/@remotion\/(?:cli|renderer|bundler)|\bremotion(?:\.cmd|\.js)?["' ]+(?:render|studio|still|benchmark|lambda)/i, "Remotion"], [/faster[-_]whisper|whisper[-_.]cpp|openai[-_]whisper|\bwhisper\b.*\.(?:wav|mp3|mp4|m4a)/i, "Whisper"]];
export type ProcessRow = { name: string; command?: string };

/** The heavy app in a process list, or null. `extra` are further image names the owner added (MC_OZO_HEAVY_APPS). */
export function heavyAppIn(rows: ProcessRow[], extra: string[] = []): string | null {
  const own = extra.map((e) => e.trim().toLowerCase()).filter(Boolean);
  for (const r of rows) {
    if (own.includes(r.name.toLowerCase())) return r.name;
    if (/^resolve(\.exe)?$|^davinci ?resolve/i.test(r.name)) return "DaVinci Resolve";
    if (imageHeavy.slice(2).some((re) => re.test(r.name))) return /whisper/i.test(r.name) ? "Whisper" : "Remotion";
    if (r.command && /^(node|python|python3|pythonw|ffmpeg|bun|npx)(\.exe)?$/i.test(r.name)) for (const [re, label] of cmdHeavy) if (re.test(r.command)) return label;
  }
  return null;
}

const psScript = "Get-CimInstance Win32_Process | Where-Object { $_.Name -notmatch '^(powershell|pwsh|conhost|cmd)' } | ForEach-Object { $_.Name + [char]9 + $_.CommandLine }";
/** One process listing. Only called while the model is loaded or about to be used, never on a timer of its own. */
export function listProcesses(excludeOwnSpeech = false): Promise<ProcessRow[]> {
  return new Promise((resolve) => {
    const done = (out: string) => resolve(out.split(/\r?\n/).filter(Boolean).map((l) => { const [name = "", ...rest] = l.split("\t"); return { name: name.trim(), command: rest.join("\t") }; }));
    const cb = (err: Error | null, out: string) => done(err ? "" : out);
    if (process.platform === "win32") execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", excludeOwnSpeech ? psScript.replace("Where-Object {", `Where-Object { !($_.ParentProcessId -eq ${process.pid} -and $_.Name -eq 'whisper-cli.exe') -and`) : psScript], { timeout: 8_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, cb);
    else execFile("ps", ["-A", "-o", "comm=,args="], { timeout: 8_000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => done(err ? "" : out.split(/\r?\n/).map((l) => l.trim().replace(/\s+/, "\t")).join("\n")));
  });
}

/** A cached detector: at most one listing every `ttlMs`. A failed listing is not a heavy app (the mode switch still works). */
export function createHeavyDetector(o: { list?: () => Promise<ProcessRow[]>; extra?: string[]; ttlMs?: number; clock?: () => number } = {}): () => Promise<string | null> {
  const list = o.list ?? listProcesses;
  const ttl = o.ttlMs ?? 15_000;
  const now = o.clock ?? Date.now;
  let cached: { at: number; value: string | null } | null = null;
  return async () => {
    if (cached && now() - cached.at < ttl) return cached.value;
    let value: string | null = null;
    try { value = heavyAppIn(await list(), o.extra); } catch { value = null; }
    cached = { at: now(), value };
    return value;
  };
}

// ---- Renders ----
/**
 * A render in a process list: a Remotion render, still or benchmark, or an ffmpeg run started from Remotion. DaVinci Resolve is
 * deliberately NOT here: it shows as one process whether it is idle or rendering, and Mission Control does not drive Resolve to
 * ask. So "Resolve is open" is known (it keeps the local model off) and "Resolve is rendering" is not.
 */
const renderCmd = /@remotion[\\/]renderer|\bremotion(?:[-.]cli)?(?:\.cmd|\.js)?["' ]+(?:render|still|benchmark|lambda)\b/i;
export function renderingIn(rows: ProcessRow[]): string | null {
  for (const r of rows) {
    if (!r.command) continue;
    if (/^(node|npx|bun|python|python3)(\.exe)?$/i.test(r.name) && renderCmd.test(r.command)) return "a Remotion render";
    if (/^ffmpeg(\.exe)?$/i.test(r.name) && /remotion/i.test(r.command)) return "a Remotion render";
  }
  return null;
}

/** A cached render check: at most one process listing every `ttlMs`. A failed listing is "no render seen", which the card says plainly it cannot rule out. */
export function createRenderDetector(o: { list?: () => Promise<ProcessRow[]>; ttlMs?: number; clock?: () => number } = {}): () => Promise<string | null> {
  const list = o.list ?? listProcesses;
  const ttl = o.ttlMs ?? 5_000;
  const now = o.clock ?? Date.now;
  let cached: { at: number; value: string | null } | null = null;
  return async () => {
    if (cached && now() - cached.at < ttl) return cached.value;
    let value: string | null = null;
    try { value = renderingIn(await list()); } catch { value = null; }
    cached = { at: now(), value };
    return value;
  };
}
