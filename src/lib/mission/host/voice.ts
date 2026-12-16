import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { freemem } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ozoLocalPolicy, type ModeId } from "../agents/modes.ts";
import { pressureLimits } from "../ozo/pressure.ts";
import { maxSamples, missing, voices, type Voice, type VoiceService } from "../characters/voices.ts";
import type { InferenceLease } from "./inference-lease.ts";
import { heavyAppIn, listProcesses, renderingIn } from "./ozo-local.ts";

export interface SpeechEngine {
  installed(): boolean;
  speak(text: string, voice: Voice, signal?: AbortSignal): Promise<Buffer>;
  listen(pcm: Buffer, signal?: AbortSignal): Promise<string>;
}

export function voiceService(
  engine: SpeechEngine,
  gate: {
    mode(): ModeId;
    heavy(): Promise<boolean>;
    pressure(): boolean;
    lease: InferenceLease;
  },
): VoiceService {
  const paused = { error: "Voice paused. Check the mode, open apps and free memory." };
  return async (request, signal) => {
    if (!engine.installed()) return { error: missing };
    if (!ozoLocalPolicy(gate.mode()).allowed) return paused;
    const id = "character-voice";
    if (!gate.lease.tryAcquireAgent(id)) return { error: "The local model is busy. Try again shortly." };
    try {
      if ((await gate.heavy()) || gate.pressure() || !ozoLocalPolicy(gate.mode()).allowed) return paused;
      if (!engine.installed()) return { error: missing };
      if (signal?.aborted || gate.lease.holders().some(holder => holder.id !== id)) return paused;
      if (request.action === "check") return { ready: true };
      if (
        request.action === "speak" &&
        typeof request.character === "string" &&
        Object.hasOwn(voices, request.character) &&
        typeof request.text === "string" &&
        request.text.trim() &&
        request.text.length <= 2000
      ) {
        const wav = await engine.speak(request.text, voices[request.character], signal);
        return { wav: wav.toString("base64") };
      }
      if (request.action === "listen" && typeof request.pcm === "string") {
        const pcm = Buffer.from(request.pcm, "base64");
        if (pcm.length && pcm.length <= 2 * maxSamples && pcm.length % 2 === 0) {
          const heard = (await engine.listen(pcm, signal)).trim();
          return heard ? { heard } : { error: "No speech recognised." };
        }
      }
      return { error: "Invalid voice request." };
    } catch {
      return { error: "Voice failed. Check the local installation." };
    } finally {
      gate.lease.release(id);
    }
  };
}

// Require the browser in front. This also covers games with unknown executable names.
// A service in a different Windows session cannot verify focus, so stays paused.
const foreground = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Focus {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
}
'@
[uint32]$front = 0
[void][Focus]::GetWindowThreadProcessId([Focus]::GetForegroundWindow(), [ref]$front)
(Get-Process -Id $front).ProcessName
`;

export async function desktopBusy() {
  const rows = await listProcesses(true);
  if (
    !rows.length ||
    heavyAppIn(rows, (process.env.MC_OZO_HEAVY_APPS ?? "").split(",")) ||
    renderingIn(rows) ||
    rows.some((r) => /^(ffmpeg|blender|aerender)(\.exe)?$/i.test(r.name))
  )
    return true;
  const { stdout } = await promisify(execFile)(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", foreground],
    { windowsHide: true, timeout: 8000 },
  );
  return !/^(chrome|msedge|firefox|brave)$/i.test(stdout.trim());
}

export const lowRam = () => freemem() < pressureLimits.ramAvailableBytes;

function run(file: string, args: string[], input: Buffer, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { signal, encoding: "buffer", windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 ** 2 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin?.on("error", () => child.kill());
    child.stdin?.end(input);
  });
}

export function wave(pcm: Buffer, sampleRate = 16000) {
  const header = Buffer.from(
    "524946460000000057415645666d74201000000001000100803e0000007d0000020010006461746100000000",
    "hex",
  );
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// The operator explicitly selects a backend. Missing Piper assets never trigger
// another executable. Only fixed character IDs supply model filenames.
export function windowsSpeech(dir: string, backend = "piper", execute = run, characters: Partial<typeof voices> = voices): SpeechEngine {
  const piper = join(dir, "piper.exe");
  const models = new Map(Object.entries(characters).map(([id, voice]) => [voice.id, join(dir, id + ".onnx")]));
  const piperFiles = [piper, ...Array.from(models.values()).flatMap(path => [path, path + ".json"])];
  const synthesiser = join(dir, "espeak-ng.exe");
  const recogniser = join(dir, "whisper-cli.exe");
  const model = join(dir, "ggml-tiny.en.bin");
  const espeakFiles = [
    synthesiser,
    ...[
      "phontab",
      "phondata",
      "phonindex",
      "en_dict",
      "lang/gmw/en",
      ...Object.values(characters).map((v) => "voices/!v/" + v.id.split("+")[1]),
    ].map((f) => join(dir, "espeak-ng-data", f)),
  ];
  const files = [recogniser, model, ...(backend === "piper" ? piperFiles : espeakFiles)];
  return {
    installed() {
      try {
        return (
          !!dir && (backend === "piper" || backend === "espeak") &&
          files.every((file) => {
            const s = statSync(file);
            return s.isFile() && s.size > 0;
          })
        );
      } catch {
        return false;
      }
    },
    async speak(text, voice, signal) {
      if (backend === "piper") {
        const path = models.get(voice.id);
        if (!path) throw new Error(missing);
        // Piper 1.3 may play or write a file by default. Raw PCM avoids
        // both that path and the temporary WAV used by its file output.
        const rate = JSON.parse(readFileSync(path + ".json", "utf8"))?.audio?.sample_rate;
        if (!Number.isInteger(rate) || rate < 8000 || rate > 96000) throw new Error("Invalid sample rate");
        const pcm = await execute(piper, ["-m", path, "--output-raw"],
          Buffer.from(text.replace(/[\r\n]+/g, " ") + "\n"), signal);
        if (!pcm.length || pcm.length % 2) throw new Error("Invalid Piper audio");
        return wave(pcm, rate);
      }
      if (backend !== "espeak") throw new Error(missing);
      const wav = await execute(
        synthesiser,
        [
          "--path=" + dir,
          "--stdin",
          "--stdout",
          "-b",
          "1",
          "-v",
          voice.id,
          "-s",
          String(voice.rate),
          "-p",
          String(voice.pitch),
        ],
        Buffer.from(text), signal,
      );
      if (wav.length <= 44 || wav.toString("ascii", 0, 4) !== "RIFF") throw new Error("No sound");
      // eSpeak cannot seek back on stdout to finalise its streaming WAV header.
      wav.writeUInt32LE(wav.length - 8, 4);
      wav.writeUInt32LE(wav.length - 44, 40);
      return wav;
    },
    async listen(pcm, signal) {
      return (await execute(recogniser, ["-m", model, "-ng", "-t", "2", "-nt", "-np", "-f", "-"], wave(pcm), signal)).toString(
        "utf8",
      );
    },
  };
}
