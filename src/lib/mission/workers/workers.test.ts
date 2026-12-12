import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { admit, executorNeeds, modeHeadroomBytes } from "./admission.ts";
import { artefactSchema, checkpointRequest, executorLogPhrase, executorOfficeWords, executorUnverifiedNote, jobSchema, plainExecutorReason, safeArtefactPath, type Resources } from "./protocol.ts";

const GiB = 1024 ** 3;
const now = 10_000_000;
const res = (o: Partial<Resources> = {}): Resources => ({ ramFreeBytes: 20 * GiB, ramTotalBytes: 32 * GiB, vramFreeBytes: 14 * GiB, vramTotalBytes: 16 * GiB, gpuUtil: 3, mode: "Dev", at: now, ...o });

it("refuses traversal, absolute, drive, hidden and device artefact paths", () => {
  for (const bad of ["../x", "a/../b", "/etc/passwd", "C:/x", "C:x", "a\\b", ".env", "a/.git/config", "", "a//b", "nul.txt", "COM1", "a/\0b", "x".repeat(201)])
    assert.equal(safeArtefactPath(bad), null, bad);
  assert.equal(safeArtefactPath("out/site/hero image.png"), "out/site/hero image.png");
  assert.equal(artefactSchema.safeParse({ path: "../../x", sha256: "a".repeat(64), bytes: 1, mime: "text/plain" }).success, false);
});

it("bounds checkpoints and validates jobs strictly", () => {
  const lease = { leaseId: "ls-abcdef12", leaseToken: "t".repeat(43) };
  assert.equal(checkpointRequest.safeParse({ ...lease, payload: { sessionId: "abc" } }).success, true);
  assert.equal(checkpointRequest.safeParse({ ...lease, payload: { blob: "x".repeat(5000) } }).success, false);
  const job = {
    taskId: "t-abc123", attempt: 1, ...lease, leaseExpiresAt: now, executor: "claude_code", model: null, title: "Fix", prompt: "Fix the bug", messages: [],
    workspace: { project: "build-ai-here", repo: "site", baseBranch: "main" }, limits: { timeoutMs: 60_000, maxOutputChars: 10_000, maxLogBytes: 100_000 }, ownerInitiated: true, resume: null,
  };
  assert.equal(jobSchema.safeParse(job).success, true);
  assert.equal(jobSchema.safeParse({ ...job, workspace: { ...job.workspace, baseBranch: "../main" } }).success, false);
  assert.equal(jobSchema.safeParse({ ...job, workspace: { ...job.workspace, repo: "C:/Users" } }).success, false);
  assert.equal(jobSchema.safeParse({ ...job, extra: 1 }).success, false);
});

it("never runs subscription executors on unattended jobs, whatever the resources", () => {
  const v = admit({ executor: "claude_code", model: null, ownerInitiated: false, resources: res({ ramFreeBytes: 30 * GiB }), running: [], now });
  assert.deepEqual(v, { ok: false, reason: "subscription executors only run jobs the owner started", defer: false });
  assert.equal(admit({ executor: "grok", model: null, ownerInitiated: true, resources: res(), running: [], now }).ok, false, "a restricted tool is never admitted (security hotfix)");
  assert.equal(admit({ executor: "claude_code", model: null, ownerInitiated: true, resources: res(), running: [], now }).ok, true);
});

it("keeps each mode's RAM headroom and has no force override", () => {
  const need = executorNeeds("ollama", "qwen4:latest").ramBytes;
  const just = need + modeHeadroomBytes.Dev;
  assert.equal(admit({ executor: "ollama", model: "qwen4:latest", ownerInitiated: false, resources: res({ ramFreeBytes: just }), running: [], now }).ok, true);
  const gaming = admit({ executor: "ollama", model: "qwen4:latest", ownerInitiated: false, resources: res({ ramFreeBytes: just, mode: "Gaming" }), running: [], now });
  assert.equal(gaming.ok, false);
  assert.equal(!gaming.ok && gaming.defer, true);
  assert.match(!gaming.ok ? gaming.reason : "", /Gaming mode keeps 8\.0 GB free/);
  // Typical idle desktop (16.9 GB free): Qwen 4 is deferred in Dev mode, Qwen 2.5 Coder runs.
  assert.equal(admit({ executor: "ollama", model: "qwen4:latest", ownerInitiated: false, resources: res({ ramFreeBytes: 16.9 * GiB }), running: [], now }).ok, false);
  assert.equal(admit({ executor: "ollama", model: "qwen2.5-coder:14b", ownerInitiated: false, resources: res({ ramFreeBytes: 16.9 * GiB }), running: [], now }).ok, true);
});

it("defers on unknown or busy GPU, a second GPU job, stale readings and full concurrency", () => {
  const base = { executor: "ollama" as const, model: "qwen2.5-coder:14b", ownerInitiated: false, running: [], now };
  const deferred = (v: ReturnType<typeof admit>) => !v.ok && v.defer;
  assert.ok(deferred(admit({ ...base, resources: res({ vramFreeBytes: null, vramTotalBytes: null }) })));
  assert.ok(deferred(admit({ ...base, resources: res({ gpuUtil: 85 }) })));
  assert.ok(deferred(admit({ ...base, resources: res({ vramFreeBytes: 4 * GiB }) })));
  assert.ok(deferred(admit({ ...base, resources: res({ at: now - 120_000 }) })));
  assert.ok(deferred(admit({ ...base, resources: res(), running: [{ executor: "opencode" }] })));
  assert.ok(deferred(admit({ executor: "claude_code", model: null, ownerInitiated: true, resources: res(), running: [{ executor: "ollama" }, { executor: "opencode" }], now })));
  // A CLI job does not need the GPU, so a busy GPU does not stop it.
  assert.equal(admit({ executor: "claude_code", model: null, ownerInitiated: true, resources: res({ gpuUtil: 95 }), running: [{ executor: "ollama" }], now }).ok, true);
  assert.deepEqual(admit({ executor: "ollama", model: null, ownerInitiated: false, resources: res(), running: [], now }), { ok: false, reason: "a local model job must name its model", defer: false });
});

it("an unverified executor shows its stored reason, and a verified one does not", () => {
  const reason = "needs sign-in (OpenAI is not connected in OpenCode yet)";
  const broken = { id: "chatgpt", version: "opencode v2.4.5", verified: false, reason: `${reason}\nsecond` };
  assert.equal(executorLogPhrase(broken), `chatgpt not available: ${reason} second`);
  assert.equal(executorUnverifiedNote(broken), ` (not verified: ${reason} second)`);
  assert.equal(executorOfficeWords(broken), `not verified: ${reason} second`);
  const quiet = { id: "claude_code", version: null, verified: false as const };
  assert.equal(executorLogPhrase(quiet), "claude_code not available");
  assert.equal(executorUnverifiedNote(quiet), " (not verified)");
  assert.equal(executorOfficeWords(quiet), "not verified");
  const ok = { id: "claude_code", version: "2.1.337 (Claude Code)", verified: true, reason: "ignored" };
  assert.equal(executorLogPhrase(ok), "claude_code 2.1.337 (Claude Code)");
  assert.equal(executorUnverifiedNote(ok), "");
  assert.equal(executorOfficeWords(ok), "installed, version checked");
  assert.equal(plainExecutorReason("  \n\t"), null);
  assert.equal(executorLogPhrase({ id: "chatgpt", version: null, verified: false, reason: "x".repeat(200) }).endsWith("x".repeat(120)), true);
  const panel = readFileSync(new URL("../../../components/mission/workers-panel.tsx", import.meta.url), "utf8");
  const sheet = readFileSync(new URL("../../../components/mission/characters/office-profile.tsx", import.meta.url), "utf8");
  const log = readFileSync(new URL("../../../../workers/desktop/worker.ts", import.meta.url), "utf8");
  assert.match(panel, /executorUnverifiedNote\(e\)/);
  assert.match(sheet, /executorOfficeWords\(e\)/);
  assert.match(log, /executorLogPhrase\(i\)/);
});
