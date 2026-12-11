import assert from "node:assert/strict";
import { it } from "node:test";
import { envFor } from "./env.ts";
import { evaluateAll, signoffPhrase, steps, stepById, type Facts } from "./steps.ts";

const NOW = 1e12;
const base = (): Facts => ({
  now: NOW,
  install: { migrationsApplied: 14, migrationsExpected: 14, configCritical: [], dbIntegrityOk: true, dataDirPrivate: true, freeRatio: 0.5, productionMode: true },
  connectivity: { origin: "https://lenovo.example.ts.net", originHttps: true, requestMatchesOrigin: true, secureCookie: true, preview: false },
  collectors: [{ id: "a", name: "lenovo", platform: "ubuntu", lastHeartbeatAt: NOW - 60_000, revoked: false }, { id: "b", name: "desktop", platform: "windows", lastHeartbeatAt: NOW - 30_000, revoked: false }],
  ollama: { runtimes: [{ id: "desktop", endpoint: "http://100.64.0.2:11434", enabled: true, status: "reachable", snapshotAt: NOW - 60_000, models: 3 }], inspectGate: true, runtimeLive: true },
  hardware: { grantedCollectors: 1, memory: { vramTotal: 16e9, vramUsed: 2e9, ramAvailable: 30e9, at: NOW - 20_000 }, ambiguous: false },
  inference: { actionsLive: true, inferenceGate: true, perfRecords: 2, lastTokensPerSecond: 42, lastAt: NOW },
  agentTask: { localRuns: 1, localAccepted: 1 },
  backup: { total: 2, encrypted: 2, deepVerified: 1, rehearsed: 1 },
  devices: { iphoneSessions: 1, tabletSessions: 1 },
  measurements: { count: 2, lastAt: NOW, hadHardware: true },
  stopDrill: { passedAt: NOW - 1000 },
  signoffs: {},
});

it("the sequence covers the eleven required steps in a safe order, each with owner actions and no automatic device change", () => {
  assert.deepEqual(steps.map((s) => s.id), ["install", "connectivity", "collectors", "ollama", "hardware", "inference", "agent_task", "backup", "devices", "measurements", "stop_drill"]);
  for (const s of steps) { assert.ok(s.actions.length >= 3, s.id); assert.ok(s.purpose.length > 30, s.id); }
  assert.equal(steps.find((s) => s.id === "hardware")!.machine, "desktop");
  assert.ok(steps.every((s) => !/Mission Control (will|automatically) (install|change|configure)/i.test(s.actions.join(" "))));
  assert.ok(steps.find((s) => s.id === "ollama")!.actions.join(" ").includes("you make that change; Mission Control does not"));
});

it("a fully commissioned system verifies every step, and steps that need an attestation say so", () => {
  const all = evaluateAll(base());
  assert.deepEqual(all.steps.map((s) => s.evaluation.status), ["verified", "attest", "verified", "verified", "attest", "verified", "verified", "attest", "attest", "verified", "verified"]);
  assert.ok(all.steps.every((s) => s.canSignOff));
  assert.equal(all.complete, false);
  const signed = evaluateAll({ ...base(), signoffs: Object.fromEntries(steps.map((s) => [s.id, { by: "owner", at: NOW, note: "" }])) });
  assert.equal(signed.complete, true);
  assert.ok(signed.steps.every((s) => !s.canSignOff && s.signedOff));
  assert.equal(signoffPhrase("install"), "SIGN OFF install");
});

it("unreadable permissions require attestation and known unsafe permissions prevent sign-off", () => {
  const check = (dataDirPrivate: boolean | null) => {
    const f = base();
    f.install.dataDirPrivate = dataDirPrivate;
    return evaluateAll(f).steps.find((step) => step.id === "install")!;
  };
  const unreadable = check(null);
  assert.equal(unreadable.evaluation.status, "attest");
  assert.match(unreadable.attestation ?? "", /restricted to the service account/);
  assert.equal(unreadable.canSignOff, true);
  assert.equal(check(false).canSignOff, false);
  assert.equal(check(true).evaluation.status, "verified");
});

it("a fresh installation is waiting or failing, never verified by default", () => {
  const f: Facts = { ...base(), connectivity: { origin: null, originHttps: false, requestMatchesOrigin: false, secureCookie: false, preview: true }, collectors: [], ollama: { runtimes: [], inspectGate: false, runtimeLive: false }, hardware: { grantedCollectors: 0, memory: null, ambiguous: false }, inference: { actionsLive: false, inferenceGate: false, perfRecords: 0, lastTokensPerSecond: null, lastAt: null }, agentTask: { localRuns: 0, localAccepted: 0 }, backup: { total: 0, encrypted: 0, deepVerified: 0, rehearsed: 0 }, devices: { iphoneSessions: 0, tabletSessions: 0 }, measurements: { count: 0, lastAt: null, hadHardware: false }, stopDrill: { passedAt: null } };
  const all = evaluateAll(f);
  const by = Object.fromEntries(all.steps.map((s) => [s.id, s.evaluation.status]));
  assert.deepEqual(by, { install: "verified", connectivity: "failing", collectors: "waiting", ollama: "waiting", hardware: "waiting", inference: "waiting", agent_task: "waiting", backup: "waiting", devices: "waiting", measurements: "waiting", stop_drill: "waiting" });
  assert.ok(all.steps.filter((s) => s.id !== "install").every((s) => !s.canSignOff), "nothing unverified can be signed off");
});

it("each verification rule fails for the specific reason it exists", () => {
  const ev = (id: Parameters<typeof stepById.get>[0], f: Facts) => stepById.get(id)!.evaluate(f);
  const failing = (e: ReturnType<typeof ev>) => e.checks.filter((c) => !c.ok).map((c) => c.label);
  assert.deepEqual(failing(ev("install", { ...base(), install: { ...base().install, migrationsApplied: 13, dbIntegrityOk: false, dataDirPrivate: false, productionMode: false, configCritical: ["x"], freeRatio: 0.05 } })), ["All migrations applied", "No critical configuration findings", "Database integrity check passes", "Data directory is private to the service user", "Production mode (no preview or simulation)", "Free disk space is not low"]);
  assert.deepEqual(failing(ev("collectors", { ...base(), collectors: [{ id: "a", name: "l", platform: "ubuntu", lastHeartbeatAt: NOW - 600_000, revoked: false }, { id: "b", name: "d", platform: "windows", lastHeartbeatAt: NOW, revoked: true }] })), ["An Ubuntu collector reported in the last 5 minutes", "A Windows collector reported in the last 5 minutes"], "a silent or revoked collector does not count");
  assert.deepEqual(failing(ev("ollama", { ...base(), ollama: { ...base().ollama, runtimes: [{ id: "d", endpoint: "x", enabled: true, status: "unreachable", snapshotAt: NOW - 3_600_000, models: 0 }] } })), ["A reachable snapshot is under 10 minutes old", "At least one installed model is reported"]);
  assert.deepEqual(failing(ev("hardware", { ...base(), hardware: { grantedCollectors: 1, memory: { vramTotal: 16e9, vramUsed: null, ramAvailable: null, at: NOW - 600_000 }, ambiguous: true } })), ["Current VRAM total and used from the same sample", "Free RAM is reported", "The device is unambiguous"], "stale or partial evidence is not accepted");
  assert.deepEqual(failing(ev("inference", { ...base(), inference: { ...base().inference, perfRecords: 0, lastTokensPerSecond: null } })), ["A generation with runtime-reported timings is on record", "Measured throughput is positive"]);
  assert.deepEqual(failing(ev("agent_task", { ...base(), agentTask: { localRuns: 1, localAccepted: 0 } })), ["You reviewed and accepted an output"]);
  assert.deepEqual(failing(ev("backup", { ...base(), backup: { total: 1, encrypted: 0, deepVerified: 0, rehearsed: 0 } })), ["An encrypted backup exists", "A backup passed deep verification", "A restore rehearsal passed"]);
  assert.deepEqual(failing(ev("connectivity", { ...base(), connectivity: { ...base().connectivity, origin: "http://x", originHttps: false, preview: true } })), ["A public origin is configured and is HTTPS", "Not a preview session"]);
});

it("the environment generator validates, explains every line, includes no secrets, and refuses unsafe combinations", () => {
  const id = "11111111-1111-1111-1111-111111111111";
  const ok = envFor({ switches: ["hardware", "ai_inspect", "ai_actions", "agents"], origin: "https://lenovo.example.ts.net", collectorIds: [id], hardwareDevice: id });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.match(ok.text, /^MC_PUBLIC_ORIGIN=https:\/\/lenovo\.example\.ts\.net\n/);
    for (const k of ["MC_HARDWARE_LIVE=1", `MC_HARDWARE_COLLECTORS=${id}`, `MC_AI_HARDWARE_DEVICE=${id}`, "MC_AI_RUNTIME_LIVE=1", "MC_AI_ACTIONS_LIVE=1", "MC_AGENTS_LIVE=1"]) assert.ok(ok.text.includes(k), k);
    assert.ok(ok.lines.every((l) => l.why.length > 20));
    assert.equal(/password|token|secret|key/i.test(ok.text), false);
    assert.ok(ok.warnings.some((w) => /does not commission anything/.test(w)));
  }
  const minimal = envFor({ switches: [], origin: "https://a.example.test", collectorIds: [] });
  assert.equal(minimal.ok && minimal.text, "MC_PUBLIC_ORIGIN=https://a.example.test\n");
  for (const bad of [
    { switches: ["hardware"], origin: "https://a.test", collectorIds: [] },
    { switches: ["agents"], origin: "https://a.test", collectorIds: [] },
    { switches: ["ai_actions"], origin: "https://a.test", collectorIds: [] },
    { switches: ["agents", "ai_inspect"], origin: "https://a.test", collectorIds: [] },
    { switches: [], origin: "http://a.test", collectorIds: [] },
    { switches: [], origin: "https://a.test/path", collectorIds: [] },
    { switches: [], origin: "https://a.test", collectorIds: ["../etc"] },
    { switches: ["nuke"], origin: "https://a.test", collectorIds: [] },
    { switches: ["hardware"], origin: "https://a.test", collectorIds: [id], hardwareDevice: "x\ny" },
  ] as never[]) assert.equal(envFor(bad).ok, false, JSON.stringify(bad));
  const injected = envFor({ switches: [], origin: "https://a.test\nMC_AGENTS_LIVE=1", collectorIds: [] });
  assert.equal(injected.ok, false, "a newline cannot smuggle an extra setting");
});
