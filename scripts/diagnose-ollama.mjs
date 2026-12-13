/**
 * Read-only check for the desktop Ollama that Ozo's 4B model uses.
 *
 * It reads the process list, the Ollama service state, the listening TCP ports, and GET /api/tags.
 * It does not start Ollama, download a model, or send a generation. It does not open the worker config.
 *
 * Run later, on the desktop: node scripts/diagnose-ollama.mjs
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const DEFAULT_BASE = "http://127.0.0.1:11434";
/** The model Ozo asks for by name. Other Qwen builds do not stand in for it. */
export const OZO_MODEL = "qwen3.5:4b-q4_K_M";
/** The same budget Ozo uses when it lists installed models. */
export const TAGS_TIMEOUT_MS = 8_000;
export const PORT = 11434;

/** A Qwen build whose name says 4B. "14b" and "qwen4" (the larger local model) do not count. */
export function isQwen4b(name) {
  return typeof name === "string" && /qwen/i.test(name) && /(?:^|[^0-9])4b(?:[^a-z0-9]|$)/i.test(name);
}

/** Ozo's loopback client accepts only http on 127.0.0.1, localhost or [::1], port 11434, with no path or user. */
export function parseBase(base) {
  let url;
  try { url = new URL(base); } catch { return { ok: false, reason: "not a URL" }; }
  const host = url.hostname;
  const loopback = url.protocol === "http:" && (host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1");
  const port = url.port === "" ? (url.protocol === "http:" ? 80 : 443) : Number(url.port);
  if (!loopback) return { ok: false, reason: "Ozo only calls http on 127.0.0.1, localhost or [::1]" };
  if (port !== PORT) return { ok: false, reason: `port is ${port}; Ozo and the desktop worker default to ${PORT}` };
  if (url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== "/")) return { ok: false, reason: "the address must be only the origin" };
  return { ok: true, origin: `${url.protocol}//${url.host}` };
}

/** Null when the address is one this check must not contact. */
export function tagsRequest(base) {
  const parsed = parseBase(base);
  if (!parsed.ok) return null;
  return { url: `${parsed.origin}/api/tags`, method: "GET", redirect: "error", timeoutMs: TAGS_TIMEOUT_MS };
}

export function parseTagsBody(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.models)) return { ok: false, models: [], error: "the body is not an object with a models array" };
  const models = [];
  const seen = new Set();
  for (const raw of body.models.slice(0, 500)) {
    if (!raw || typeof raw !== "object") continue;
    const name = typeof raw.name === "string" && raw.name ? raw.name : (typeof raw.model === "string" ? raw.model : "");
    if (!name || seen.has(name)) continue;
    seen.add(name);
    models.push({ name, remote: Boolean(raw.remote_host) || Boolean(raw.remote_model) });
  }
  return { ok: true, models, error: null };
}

export function ollamaImages(tasklist) {
  return String(tasklist).split(/\r?\n/).map((l) => l.trim()).filter((l) => /ollama( app)?\.exe/i.test(l) && !/no tasks are running/i.test(l) && !/^INFO:/i.test(l));
}

/** "running", "stopped", "absent" (service not installed) or "unknown". */
export function serviceState(text) {
  const raw = String(text);
  if (/1060|does not exist as an installed service/i.test(raw)) return "absent";
  const match = /STATE\s*:\s*\d+\s+([A-Za-z_]+)/.exec(raw);
  if (!match) return "unknown";
  return match[1].toUpperCase() === "RUNNING" ? "running" : "stopped";
}

export function listeningOn(netstat, port) {
  const found = [];
  for (const line of String(netstat).split(/\r?\n/)) {
    if (!/LISTENING/i.test(line)) continue;
    const match = /TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING/i.exec(line);
    if (!match || Number(match[2]) !== port) continue;
    found.push(match[1]);
  }
  return found;
}

export function servesLoopback(addresses) {
  return addresses.some((a) => ["127.0.0.1", "0.0.0.0", "[::1]", "[::]", "*", "::", "::1"].includes(a));
}

/**
 * Turn already-collected facts into pass/fail lines. No I/O.
 * `tags.answered` means HTTP success. `tags.ms` is the round trip, or null when the request was not sent.
 */
export function assess(facts) {
  const lines = [];
  const push = (ok, text) => lines.push({ ok, text: `${ok ? "PASS" : "FAIL"} ${text}` });
  const base = parseBase(facts.base);
  push(base.ok, `base: ${facts.base}${base.ok ? "" : ` (${base.reason})`}`);

  const images = ollamaImages(facts.tasklist);
  const service = serviceState(facts.service);
  const processUp = images.length > 0 || service === "running";
  const processBits = [
    images.length ? "ollama.exe is running" : "no ollama.exe in the process list",
    service === "running" ? "the Ollama service is running" : service === "stopped" ? "the Ollama service is stopped" : service === "absent" ? "no Ollama service is installed" : "the service query was not readable",
  ];
  push(processUp, `process: ${processBits.join("; ")}`);

  const addresses = listeningOn(facts.netstat, PORT);
  const loop = addresses.length > 0 && servesLoopback(addresses);
  const where = addresses.length ? `listening on ${addresses.join(", ")}:${PORT}` : `nothing is listening on ${PORT}`;
  push(loop, `port: ${where}${addresses.length && !loop ? " (not on loopback, so 127.0.0.1 will not connect)" : ""}`);

  const tags = facts.tags ?? {};
  if (tags.answered) {
    push(true, `tags: GET /api/tags answered HTTP ${tags.status}`);
    push(true, `round-trip: ${tags.ms} ms`);
  } else {
    push(false, `tags: GET /api/tags did not answer (${tags.error ?? "no response"})${tags.ms != null ? ` after ${tags.ms} ms` : ""}`);
    push(false, `round-trip: no answer${tags.ms != null ? ` after ${tags.ms} ms` : ""}`);
  }

  if (!tags.answered) push(false, `model: ${OZO_MODEL} was not checked because /api/tags did not answer`);
  else {
    const parsed = parseTagsBody(tags.body);
    if (!parsed.ok) push(false, `model: ${parsed.error}`);
    else {
      const exact = parsed.models.find((m) => m.name === OZO_MODEL);
      const names = parsed.models.map((m) => m.name);
      const others = names.filter((n) => n !== OZO_MODEL && isQwen4b(n));
      if (exact && !exact.remote) push(true, `model: ${OZO_MODEL} is installed`);
      else if (exact?.remote) push(false, `model: ${OZO_MODEL} is listed with remote_host or remote_model, so Ozo will not use it`);
      else push(false, `model: ${OZO_MODEL} is not installed. Installed: ${names.length ? names.join(", ") : "(none)"}${others.length ? `. Other Qwen 4B names: ${others.join(", ")}` : ""}`);
    }
  }

  return { ok: lines.every((l) => l.ok), lines };
}

export function formatReport(result) {
  return [...result.lines.map((l) => l.text), `RESULT ${result.ok ? "pass" : "fail"}`].join("\n");
}

function capture(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true, timeout: 8_000 });
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}\n${result.error ? result.error.message : ""}`;
}

async function collect(base) {
  const tasklist = [capture("tasklist", ["/FI", "IMAGENAME eq ollama.exe", "/FO", "CSV", "/NH"]), capture("tasklist", ["/FI", "IMAGENAME eq ollama app.exe", "/FO", "CSV", "/NH"])].join("\n");
  const service = capture("sc", ["query", "Ollama"]);
  const netstat = capture("netstat", ["-ano", "-p", "tcp"]);
  const request = tagsRequest(base);
  let tags;
  if (!request) tags = { answered: false, status: null, ms: null, body: null, error: "not asked, because the address is not http://127.0.0.1:11434" };
  else {
    const started = Date.now();
    try {
      const response = await fetch(request.url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(request.timeoutMs) });
      const body = await response.json().catch(() => null);
      tags = { answered: response.ok, status: response.status, ms: Date.now() - started, body, error: response.ok ? null : `HTTP ${response.status}` };
    } catch (error) {
      const timedOut = error && (error.name === "TimeoutError" || error.name === "AbortError");
      tags = { answered: false, status: null, ms: Date.now() - started, body: null, error: timedOut ? `timed out after ${request.timeoutMs} ms` : (error && error.message ? error.message : "request failed") };
    }
  }
  return assess({ base, tasklist, service, netstat, tags });
}

function runningAsScript() {
  const arg = process.argv[1];
  if (!arg) return false;
  return fileURLToPath(import.meta.url).toLowerCase() === arg.toLowerCase();
}

if (runningAsScript()) {
  const base = process.argv[2] || DEFAULT_BASE;
  const result = await collect(base);
  process.stdout.write(`${formatReport(result)}\n`);
  process.exit(result.ok ? 0 : 1);
}
