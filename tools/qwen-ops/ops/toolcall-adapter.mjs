// Local adapter between OpenCode and Ollama for Qwen 2.5 Coder (loopback only, no credentials, no logging of content).
//
// Why: Qwen 2.5 Coder often answers a tool request with the call written as text, usually inside a ```json fence,
// instead of a structured tool call. Ollama then passes it through as plain text and OpenCode never runs the tool.
// This adapter asks Ollama for the whole reply, and if the reply is nothing but one or more JSON objects naming a tool
// that OpenCode offered in the same request, it returns them as proper tool calls. Anything else passes through unchanged.
// It never invents a call, never adds a tool OpenCode did not offer, and the permission rules in OpenCode still decide
// whether a call may run.
import { createServer } from "node:http";

const PORT = Number(process.env.QWEN_ADAPTER_PORT || 11435);
const OLLAMA = (process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");

/** Pulls JSON objects out of a reply that is nothing but (optionally fenced) JSON. Returns null if there is any other text. */
export function extractCalls(content, toolNames, schemas = new Map()) {
  if (typeof content !== "string" || !content.trim()) return null;
  let text = content.trim().replace(/```(?:json)?/gi, "").replace(/<\/?tool_call>/gi, "").trim();
  const objects = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (i >= text.length) break;
    if (text[i] !== "{") return null; // other text: not a pure tool call
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}") { depth--; if (depth === 0) { end = j; break; } }
    }
    if (end < 0) return null;
    try { objects.push(JSON.parse(text.slice(i, end + 1))); } catch { return null; }
    i = end + 1;
  }
  if (!objects.length) return null;
  const calls = [];
  for (const o of objects) {
    const name = o?.name ?? o?.function?.name;
    let args = o?.arguments ?? o?.parameters ?? o?.function?.arguments ?? {};
    if (typeof name !== "string" || !toolNames.has(name)) return null;
    if (typeof args === "string") { try { args = JSON.parse(args); } catch { return null; } }
    if (typeof args !== "object" || args === null || Array.isArray(args)) return null;
    // Only the argument names the tool declares: anything unexpected means the reply is not a clean call, so it is
    // left as text rather than guessed at. Missing required arguments are left to OpenCode, which refuses the call
    // with a message the model can correct.
    const declared = schemas.get(name)?.properties;
    if (declared && Object.keys(args).some((k) => !(k in declared))) return null;
    const keys = Object.keys(o).filter((k) => !["name", "arguments", "parameters", "function"].includes(k));
    if (keys.length) return null;
    calls.push({ name, args });
  }
  return calls;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function passThrough(req, res, body) {
  const r = await fetch(OLLAMA + req.url, { method: req.method, headers: { "content-type": req.headers["content-type"] || "application/json" }, body: ["GET", "HEAD"].includes(req.method) ? undefined : body });
  res.writeHead(r.status, { "content-type": r.headers.get("content-type") || "application/json" });
  if (r.body) for await (const chunk of r.body) res.write(chunk);
  res.end();
}

let seq = 0;
async function chat(req, res, raw) {
  const body = JSON.parse(raw.toString("utf8"));
  const tools = Array.isArray(body.tools) ? body.tools : [];
  if (!tools.length) return passThrough(req, res, raw);
  const wantStream = body.stream === true;
  const upstream = await fetch(`${OLLAMA}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, stream: false, stream_options: undefined }) });
  if (!upstream.ok) { res.writeHead(upstream.status, { "content-type": "application/json" }); res.end(await upstream.text()); return; }
  const data = await upstream.json();
  const choice = data.choices?.[0] ?? {};
  const message = { ...(choice.message ?? {}) };
  let finish = choice.finish_reason ?? "stop";
  if (!message.tool_calls?.length) {
    const names = new Set(tools.map((t) => t?.function?.name).filter(Boolean));
    const schemas = new Map(tools.map((t) => [t?.function?.name, t?.function?.parameters]));
    const calls = extractCalls(message.content, names, schemas);
    if (calls) {
      message.tool_calls = calls.map((c, index) => ({ index, id: `call_adapt_${Date.now().toString(36)}_${seq++}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }));
      message.content = "";
      finish = "tool_calls";
      console.log(`${new Date().toISOString()} converted ${calls.length} text tool call(s): ${calls.map((c) => c.name).join(", ")}`);
    }
  }
  if (!wantStream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...data, choices: [{ ...choice, message, finish_reason: finish }] }));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const base = { id: data.id, object: "chat.completion.chunk", created: data.created, model: data.model };
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
  const delta = { role: "assistant" };
  if (message.content) delta.content = message.content;
  if (message.tool_calls?.length) delta.tool_calls = message.tool_calls.map((t, index) => ({ index, id: t.id, type: "function", function: { name: t.function.name, arguments: t.function.arguments } }));
  send({ ...base, choices: [{ index: 0, delta, finish_reason: null }] });
  send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] });
  if (body.stream_options?.include_usage && data.usage) send({ ...base, choices: [], usage: data.usage });
  res.write("data: [DONE]\n\n");
  res.end();
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) {
  createServer(async (req, res) => {
    try {
      const raw = await readBody(req);
      if (req.method === "POST" && req.url.startsWith("/v1/chat/completions")) await chat(req, res, raw);
      else await passThrough(req, res, raw);
    } catch (e) {
      if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `adapter: ${e.message}` } }));
    }
  }).listen(PORT, "127.0.0.1", () => console.log(`${new Date().toISOString()} Qwen tool-call adapter on 127.0.0.1:${PORT} -> ${OLLAMA}`));
}
