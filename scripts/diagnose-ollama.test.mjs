/**
 * Fixture tests for the Ollama diagnostic. Nothing here opens a socket or starts a process.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { OZO_MODEL, assess, formatReport, isQwen4b, listeningOn, ollamaImages, parseBase, parseTagsBody, serviceState, servesLoopback, tagsRequest } from "./diagnose-ollama.mjs";

const tasklist = `"ollama.exe","4321","Console","1","80,000 K"\r\n`;
const serviceStopped = "SERVICE_NAME: Ollama\r\n        STATE              : 1  STOPPED\r\n";
const serviceRunning = "SERVICE_NAME: Ollama\r\n        STATE              : 4  RUNNING\r\n";
const netstat = [
  "  TCP    127.0.0.1:11434        0.0.0.0:0              LISTENING       4321",
  "  TCP    127.0.0.1:80           0.0.0.0:0              LISTENING       4",
  "  TCP    192.168.1.20:445       0.0.0.0:0              LISTENING       4",
].join("\r\n");
const installed = { models: [{ name: OZO_MODEL, digest: "abc" }, { name: "qwen2.5-coder:14b" }, { name: "qwen4:latest" }] };

function facts(over = {}) {
  return { base: "http://127.0.0.1:11434", tasklist, service: serviceStopped, netstat, tags: { answered: true, status: 200, ms: 37, body: installed, error: null }, ...over };
}

describe("diagnose-ollama parsing", () => {
  it("recognises a Qwen 4B name and refuses the larger local models", () => {
    for (const name of [OZO_MODEL, "qwen2.5:4b", "QWEN3:4B", "qwen3.5:4b-q4_K_M"]) assert.equal(isQwen4b(name), true, name);
    for (const name of ["qwen2.5-coder:14b", "qwen4:latest", "qwen:40b", "llama3:8b", "", null]) assert.equal(isQwen4b(name), false, String(name));
  });

  it("reads model names from a tags body and marks a remote alias", () => {
    const parsed = parseTagsBody({ models: [{ name: "a" }, { model: "b" }, { name: "a" }, { name: "cloud", remote_host: "example" }, { remote_model: "x", name: "alias" }, "nope", null] });
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.models, [
      { name: "a", remote: false },
      { name: "b", remote: false },
      { name: "cloud", remote: true },
      { name: "alias", remote: true },
    ]);
    assert.equal(parseTagsBody(null).ok, false);
    assert.equal(parseTagsBody({ models: "nope" }).ok, false);
    assert.deepEqual(parseTagsBody({ models: [] }).models, []);
  });

  it("reads a process list, a service query and a netstat table", () => {
    assert.equal(ollamaImages(tasklist).length, 1);
    assert.equal(ollamaImages('INFO: No tasks are running which match the specified criteria.').length, 0);
    assert.equal(ollamaImages('"Ollama App.exe","9","Console","1","1 K"').length, 1);
    assert.equal(serviceState(serviceRunning), "running");
    assert.equal(serviceState(serviceStopped), "stopped");
    assert.equal(serviceState("[SC] OpenService FAILED 1060:\r\nThe specified service does not exist as an installed service."), "absent");
    assert.equal(serviceState(""), "unknown");
    assert.deepEqual(listeningOn(netstat, 11434), ["127.0.0.1"]);
    assert.deepEqual(listeningOn("  TCP    [::1]:11434        [::]:0                 LISTENING       1", 11434), ["[::1]"]);
    assert.equal(servesLoopback(["100.64.0.2"]), false);
    assert.equal(servesLoopback(["0.0.0.0"]), true);
  });

  it("allows only the loopback origin Ozo uses, and will not ask anywhere else", () => {
    assert.equal(parseBase("http://127.0.0.1:11434").ok, true);
    assert.equal(parseBase("http://localhost:11434").ok, true);
    assert.equal(parseBase("http://[::1]:11434").ok, true);
    for (const bad of ["http://100.64.0.2:11434", "https://127.0.0.1:11434", "http://127.0.0.1:11435", "http://127.0.0.1:11434/api", "http://user:pw@127.0.0.1:11434", "not a url"]) {
      assert.equal(parseBase(bad).ok, false, bad);
      assert.equal(tagsRequest(bad), null, bad);
    }
    assert.deepEqual(tagsRequest("http://127.0.0.1:11434"), { url: "http://127.0.0.1:11434/api/tags", method: "GET", redirect: "error", timeoutMs: 8_000 });
  });
});

describe("diagnose-ollama decisions", () => {
  it("passes when the process, the loopback port, the tags call and the exact model are all present", () => {
    const result = assess(facts());
    assert.equal(result.ok, true);
    assert.match(formatReport(result), /PASS process: ollama\.exe is running/);
    assert.match(formatReport(result), /PASS port: listening on 127\.0\.0\.1:11434/);
    assert.match(formatReport(result), /PASS tags: GET \/api\/tags answered HTTP 200/);
    assert.match(formatReport(result), /PASS round-trip: 37 ms/);
    assert.match(formatReport(result), new RegExp(`PASS model: ${OZO_MODEL} is installed`));
    assert.match(formatReport(result), /RESULT pass/);
  });

  it("passes on a running service even when the image filter is empty", () => {
    const result = assess(facts({ tasklist: "INFO: No tasks are running which match the specified criteria.", service: serviceRunning }));
    assert.equal(result.lines.find((l) => l.text.startsWith("PASS process") || l.text.startsWith("FAIL process")).ok, true);
  });

  it("fails a missing process, a closed port, a timed-out tags call and a missing model, and does not treat 14B or qwen4 as the 4B", () => {
    const down = assess(facts({
      tasklist: "INFO: No tasks are running which match the specified criteria.",
      service: "[SC] OpenService FAILED 1060:\r\nThe specified service does not exist as an installed service.",
      netstat: "  TCP    127.0.0.1:80           0.0.0.0:0              LISTENING       4",
      tags: { answered: false, status: null, ms: 8000, body: null, error: "timed out after 8000 ms" },
    }));
    assert.equal(down.ok, false);
    assert.ok(down.lines.some((l) => l.text.startsWith("FAIL process:")));
    assert.ok(down.lines.some((l) => l.text.startsWith("FAIL port: nothing is listening on 11434")));
    assert.ok(down.lines.some((l) => l.text.startsWith("FAIL tags:") && l.text.includes("timed out after 8000 ms")));
    assert.ok(down.lines.some((l) => l.text.startsWith("FAIL round-trip: no answer after 8000 ms")));
    assert.ok(down.lines.some((l) => l.text.startsWith("FAIL model:") && l.text.includes("was not checked")));

    const wrongModel = assess(facts({ tags: { answered: true, status: 200, ms: 12, body: { models: [{ name: "qwen2.5-coder:14b" }, { name: "qwen4:latest" }, { name: "qwen2.5:4b" }] }, error: null } }));
    const modelLine = wrongModel.lines.find((l) => l.text.includes(" model:")).text;
    assert.match(modelLine, /^FAIL model:/);
    assert.match(modelLine, /qwen2\.5-coder:14b/);
    assert.match(modelLine, /qwen4:latest/);
    assert.match(modelLine, /Other Qwen 4B names: qwen2\.5:4b/);
    assert.doesNotMatch(modelLine, /is installed$/);

    const remote = assess(facts({ tags: { answered: true, status: 200, ms: 4, body: { models: [{ name: OZO_MODEL, remote_host: "cloud.example" }] }, error: null } }));
    assert.match(remote.lines.find((l) => l.text.includes(" model:")).text, /remote_host or remote_model/);
    assert.equal(remote.ok, false);
  });

  it("does not hide a local failure behind a bad address, and does not call that address", () => {
    const result = assess(facts({ base: "http://100.64.0.2:11434" }));
    assert.match(result.lines[0].text, /^FAIL base:/);
    assert.ok(result.lines.some((l) => l.text.startsWith("PASS process:")));
    assert.equal(tagsRequest("http://100.64.0.2:11434"), null);
  });

  it("never pulls, chats, or reads the worker file", () => {
    const src = readFileSync(new URL("./diagnose-ollama.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    assert.equal(/\/api\/(pull|chat|generate|delete|show)\b|ollama pull|Start-Service|net start|worker\.json/i.test(src), false);
    assert.match(src, /\/api\/tags/);
    assert.match(src, /method: "GET"/);
    assert.match(src, /redirect: "error"/);
  });
});
