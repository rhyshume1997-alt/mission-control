import assert from "node:assert/strict";
import { it } from "node:test";
import { CryptoError, decryptBackup, encryptBackup, isEncrypted, sha256Hex } from "./backup-crypto.ts";
import { planBackups, type InventoryItem } from "./backup-plan.ts";
import { validateConfig, type ConfigFacts } from "./config-check.ts";
import { canMove } from "./incidents.ts";
import { procedures, rotationStatus } from "./rotation.ts";
import { dependencyFindings } from "./dependencies.ts";
import { planWake } from "./wake.ts";

const H = 3_600_000;
const NOW = 1e12;
const item = (id: string, ageH: number, over: Partial<InventoryItem> = {}): InventoryItem => ({ id, at: NOW - ageH * H, bytes: 1000, encrypted: false, verifiedAt: null, verifyOk: null, rehearsedAt: null, rehearsalOk: null, ...over });

it("encryption round-trips, binds to the passphrase, and detects tampering and truncation", () => {
  const plain = Buffer.from("SQLite format 3\0 payload ".repeat(100));
  const blob = encryptBackup(plain, "correct horse battery");
  assert.equal(isEncrypted(blob), true);
  assert.equal(blob.includes(Buffer.from("SQLite format 3")), false, "plaintext is not present");
  assert.deepEqual(decryptBackup(blob, "correct horse battery"), plain);
  assert.notDeepEqual(encryptBackup(plain, "correct horse battery"), blob, "fresh salt and iv every time");
  assert.throws(() => decryptBackup(blob, "wrong passphrase!!"), CryptoError);
  const flipped = Buffer.from(blob); flipped[flipped.length - 1]! ^= 1;
  assert.throws(() => decryptBackup(flipped, "correct horse battery"), CryptoError);
  const header = Buffer.from(blob); header[10]! ^= 1;
  assert.throws(() => decryptBackup(header, "correct horse battery"), CryptoError, "tampered salt");
  assert.throws(() => decryptBackup(blob.subarray(0, 40), "correct horse battery"), CryptoError);
  assert.throws(() => decryptBackup(Buffer.from("plain"), "correct horse battery"), CryptoError);
  assert.throws(() => encryptBackup(plain, "short"), CryptoError);
  assert.equal(sha256Hex(Buffer.from("a")).length, 64);
});

it("backup planning reports each risk honestly and prunes only by retention", () => {
  assert.deepEqual(planBackups([], NOW).findings.map((f) => f.id), ["none"]);
  assert.equal(planBackups([], NOW).findings[0]!.severity, "critical");
  const fresh = planBackups([item("a", 1)], NOW).findings.map((f) => f.id);
  assert.deepEqual(fresh, ["unverified", "no-rehearsal", "unencrypted"]);
  const healthy = planBackups([item("a", 1, { encrypted: true, verifiedAt: NOW, verifyOk: true, rehearsedAt: NOW, rehearsalOk: true })], NOW);
  assert.deepEqual(healthy.findings.map((f) => f.id), ["healthy"]);
  assert.ok(planBackups([item("a", 100)], NOW).findings.some((f) => f.id === "stale"));
  assert.ok(planBackups([item("a", 1, { verifyOk: false })], NOW).findings.some((f) => f.id === "failed" && f.severity === "critical"));
  const many = Array.from({ length: 14 }, (_, i) => item(`b${i}`, i + 1));
  assert.equal(planBackups(many, NOW).prune.length, 4);
  const oldGood = [...many.slice(0, 13), item("old-good", 500, { verifyOk: true, verifiedAt: NOW })];
  assert.equal(planBackups(oldGood, NOW).prune.includes("old-good"), false, "the newest verified backup is never pruned");
  assert.ok(planBackups([item("a", 1)], NOW, { keep: 10, maxAgeMs: 1e12, verifyWithinMs: 1e12, rehearseWithinMs: 1e12, requireEncryption: true, maxBytes: 1 }).findings.some((f) => f.id === "unencrypted" && f.severity === "attention"));
});

const facts = (over: Partial<ConfigFacts> = {}): ConfigFacts => ({ production: true, previewSession: false, simulation: false, publicOrigin: "https://mc.example.test", passwordConfigured: false, sessionHours: 12, liveFlags: [], dataDirMode: 0o700, ...over });
it("configuration validation flags dangerous combinations and stays quiet when clean", () => {
  assert.deepEqual(validateConfig(facts()).map((f) => f.id), ["bootstrap"]);
  const bad = validateConfig(facts({ previewSession: true, simulation: true, publicOrigin: "http://x", sessionHours: 100, dataDirMode: 0o755, liveFlags: [{ name: "MC_AGENTS_LIVE", on: true }, { name: "MC_AI_RUNTIME_LIVE", on: false }] }));
  assert.deepEqual(bad.filter((f) => f.severity === "critical").map((f) => f.id).sort(), ["datadir-perms", "origin-http", "preview-prod", "simulation-prod"]);
  assert.ok(bad.some((f) => f.id === "live-MC_AGENTS_LIVE") && !bad.some((f) => f.id === "live-MC_AI_RUNTIME_LIVE"));
  assert.ok(validateConfig(facts({ publicOrigin: null })).some((f) => f.id === "origin-missing"));
  assert.deepEqual(validateConfig(facts({ production: false, previewSession: true, passwordConfigured: true, publicOrigin: null })).map((f) => f.id), ["clean"]);
});

it("incident transitions, rotation status, dependency findings and the wake plan behave", () => {
  assert.equal(canMove("open", "acknowledged"), true);
  assert.equal(canMove("resolved", "open"), true, "reopen");
  assert.equal(canMove("resolved", "acknowledged"), false);
  assert.equal(canMove("open", "open"), false);
  const s = rotationStatus([{ kind: "operator_password", at: NOW - 200 * 86_400_000 }, { kind: "collector_tokens", at: NOW - 10 * 86_400_000 }, { kind: "viewer_passwords", at: NOW - 170 * 86_400_000 }], NOW);
  const by = Object.fromEntries(s.map((r) => [r.kind, r.status]));
  assert.deepEqual([by.operator_password, by.collector_tokens, by.viewer_passwords, by.backup_passphrase], ["overdue", "ok", "due", "never_recorded"]);
  assert.ok(procedures.every((p) => p.steps.length >= 3 && p.steps.at(-1)!.startsWith("Record")));
  assert.equal(JSON.stringify(procedures).match(/password\s*[:=]/i), null);
  const d = dependencyFindings({ dependencies: { a: "^1.2.3", b: "*", c: "latest", d: "github:x/y", e: ">=2", f: "owner/repo", g: "1.0.0" }, devDependencies: { h: "file:../x" } });
  assert.equal(d.total, 8);
  assert.deepEqual(d.findings.map((f) => f.name).sort(), ["b", "c", "d", "e", "f", "h"]);
  const closed = planWake("workstation", false);
  assert.deepEqual([closed.sent, closed.startsWork], [false, false]);
  assert.match(closed.requires[0]!, /gate must be opened/);
  assert.match(closed.statement, /No packet was built or sent/);
});
