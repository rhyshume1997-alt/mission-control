import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { OPS, OP_IDS, READ_ONLY_OPS, checkRelPath, decodeParams, encodeParams, validateOp } from "../lib/allowlist.mjs";
import { ROOT } from "../lib/config.mjs";

describe("the operation allowlist", () => {
  it("refuses anything not on the list, however it is spelt", () => {
    for (const id of ["shell", "powershell", "windows.defender_status; whoami", "Windows.disk", "windows.disk ", "../windows.disk", "probe.health && calc", "", null, 42, "constructor", "__proto__", "toString"]) {
      const v = validateOp(id, {});
      assert.equal(v.ok, false, String(id));
      assert.equal(v.reason, "not on the allowlist");
    }
  });

  it("accepts every listed operation with its defaults", () => {
    for (const id of OP_IDS) {
      const required = Object.entries(OPS[id].params).filter(([, s]) => s.required);
      if (required.length) continue;
      const v = validateOp(id, undefined);
      assert.equal(v.ok, true, id);
    }
    assert.deepEqual(validateOp("windows.event_counts", {}), { ok: true, op: "windows.event_counts", params: { hours: 24 } });
    assert.deepEqual(validateOp("repo.npm_test", { repo: "mission-control" }).params, { repo: "mission-control", script: "test" });
  });

  it("types parameters strictly: unknown names, wrong types and out-of-range values are refused", () => {
    const cases = [
      ["windows.event_counts", { hours: "24" }, /whole number/],
      ["windows.event_counts", { hours: 24.5 }, /whole number/],
      ["windows.event_counts", { hours: 0 }, /whole number from 1 to 168/],
      ["windows.event_counts", { hours: 169 }, /whole number/],
      ["windows.event_counts", { hours: 24, command: "whoami" }, /unknown parameter: command/],
      ["windows.disk", { drive: "C" }, /unknown parameter/],
      ["windows.disk", [], /must be an object/],
      ["workspace.read", {}, /missing parameter: path/],
      ["workspace.write", { path: "a.txt" }, /missing parameter: text/],
      ["workspace.write", { path: "a.txt", text: 5 }, /text of at most/],
      ["workspace.write", { path: "a.txt", text: "x".repeat(100_001) }, /text of at most/],
      ["workspace.write", { path: "a.txt", text: "bell\u0007" }, /text of at most/],
      ["repo.npm_test", { repo: "Mission Control" }, /short lower-case id/],
      ["repo.npm_test", { repo: "mc", script: "build" }, /one of test/],
      ["repo.npm_test", { repo: "mc", script: "test; rm -rf ." }, /one of test/],
    ];
    for (const [id, params, reason] of cases) {
      const v = validateOp(id, params);
      assert.equal(v.ok, false, `${id} ${JSON.stringify(params).slice(0, 60)}`);
      assert.match(v.reason, reason);
      assert.ok(!v.reason.includes("whoami") && !v.reason.includes("rm -rf"), "the rejected value is never echoed");
    }
  });

  it("keeps workspace paths inside the workspace", () => {
    for (const bad of ["../x", "..\\x", "/etc/passwd", "C:/Windows/win.ini", "C:\\x", "a/../../b", ".ssh/id", "a//b", "", "con", "nul.txt", "a/b.", "a:b", "\\\\server\\share", "a/./b"]) assert.equal(checkRelPath(bad), null, bad);
    assert.equal(checkRelPath("reports/ops-report.md"), "reports/ops-report.md");
    assert.equal(checkRelPath("reports\\today.txt"), "reports/today.txt");
  });

  it("marks only operations that cannot change anything as read-only", () => {
    assert.ok(!READ_ONLY_OPS.includes("workspace.write"));
    assert.ok(!READ_ONLY_OPS.includes("repo.npm_test"));
    for (const id of READ_ONLY_OPS) assert.ok(["probe", "powershell", "tailscale", "workspace"].includes(OPS[id].kind), id);
  });

  it("covers every investigation Sys can ask for", () => {
    for (const id of ["windows.defender_status", "windows.security_center", "windows.firewall_profiles", "windows.event_counts", "windows.services", "windows.update_status", "windows.disk", "windows.memory", "tailscale.status"]) {
      assert.ok(READ_ONLY_OPS.includes(id), id);
    }
  });

  it("ships a read-only script for every PowerShell operation, with no command that changes state", () => {
    const changing = /\b(Set-|New-|Remove-|Add-MpPreference|Stop-|Start-|Restart-|Disable-|Enable-|Invoke-Expression|iex\b|Invoke-WebRequest|Start-Process|Out-File|Set-Content|reg\s+add|netsh|sc\.exe)/i;
    for (const [id, def] of Object.entries(OPS)) {
      if (def.kind !== "powershell") continue;
      const file = join(ROOT, "ops", "scripts", def.script);
      assert.ok(existsSync(file), `${id}: ${def.script}`);
      const body = readFileSync(file, "utf8").split(/\r?\n/).filter((l) => !l.trim().startsWith("#")).join("\n");
      assert.doesNotMatch(body, changing, id);
      assert.match(body, /ConvertTo-Json/, id);
    }
  });

  it("carries parameters as base64url JSON, and refuses anything else", () => {
    const p = { hours: 12 };
    assert.deepEqual(decodeParams(encodeParams(p)), p);
    assert.equal(decodeParams("e30 && whoami"), null);
    assert.equal(decodeParams("not+base64/"), null);
    assert.equal(decodeParams(Buffer.from("{oops").toString("base64url")), null);
  });
});
