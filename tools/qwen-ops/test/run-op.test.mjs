import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { encodeParams } from "../lib/allowlist.mjs";
import { runOp, summariseTailscale } from "../ops/run-op.mjs";

const NONCE = "n-00000000000000aa";
const dir = mkdtempSync(join(tmpdir(), "qwen-ops-test-"));
const workspace = join(dir, "workspace");
mkdirSync(workspace);
after(() => rmSync(dir, { recursive: true, force: true }));
const config = { root: dir, workspace, repos: { "mission-control": join(dir, "repo") }, heavyScript: join(dir, "heavy.sh") };

/** A fake process runner that records what would have run. Nothing real is started in these tests. */
function recorder(reply = { code: 0, stdout: "{}", stderr: "", timedOut: false }) {
  const calls = [];
  const exec = async (file, args, opts) => { calls.push({ file, args, opts }); return typeof reply === "function" ? reply(file, args) : reply; };
  return { calls, exec };
}

describe("run-op: the only way an operation runs", () => {
  it("refuses an operation outside the allowlist without starting anything", async () => {
    const r = recorder();
    const e = await runOp("shell.exec", encodeParams({ command: "whoami" }), NONCE, { config, exec: r.exec });
    assert.equal(e.ok, false);
    assert.equal(e.refused, true);
    assert.match(e.error, /not on the allowlist/);
    assert.equal(r.calls.length, 0);
  });

  it("refuses bad parameters and a missing nonce without starting anything", async () => {
    const r = recorder();
    assert.equal((await runOp("windows.event_counts", encodeParams({ hours: "1; whoami" }), NONCE, { config, exec: r.exec })).refused, true);
    assert.equal((await runOp("windows.disk", "e30", "nonce", { config, exec: r.exec })).refused, true);
    assert.equal((await runOp("windows.disk", "%%%", NONCE, { config, exec: r.exec })).refused, true);
    assert.equal(r.calls.length, 0);
  });

  it("runs a named script through PowerShell with no profile, and only typed numbers in its arguments", async () => {
    const r = recorder({ code: 0, stdout: JSON.stringify({ hours: 6, logs: [] }), stderr: "", timedOut: false });
    const e = await runOp("windows.event_counts", encodeParams({ hours: 6 }), NONCE, { config, exec: r.exec });
    assert.equal(e.ok, true);
    assert.equal(e.qwenOpsEvidence, 1);
    assert.equal(e.nonce, NONCE);
    assert.match(e.paramsSha256, /^[a-f0-9]{64}$/);
    assert.equal(r.calls.length, 1);
    assert.equal(r.calls[0].file, "powershell");
    assert.deepEqual(r.calls[0].args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
    const script = Buffer.from(r.calls[0].args[3], "base64").toString("utf16le");
    assert.match(script, /Get-WinEvent/);
    assert.match(script, /\} -Hours 6$/);
  });

  it("reports a failing script as a failure, not a success", async () => {
    const r = recorder({ code: 1, stdout: "", stderr: "Access is denied.", timedOut: false });
    const e = await runOp("windows.defender_status", "e30", NONCE, { config, exec: r.exec });
    assert.equal(e.ok, false);
    assert.equal(e.refused, undefined);
    assert.doesNotMatch(JSON.stringify(e), /Access is denied/, "raw error text is not passed on");
  });

  it("summarises Tailscale without addresses or keys", () => {
    const s = summariseTailscale({ BackendState: "Running", Self: { HostName: "desktop", OS: "windows", Online: true, TailscaleIPs: ["100.64.0.1"], PublicKey: "nodekey:abc" }, Peer: { "nodekey:def": { HostName: "lenovo", OS: "linux", Online: true, TailscaleIPs: ["100.64.0.2"], LastSeen: "2026-12-07T10:00:00Z" } } });
    assert.equal(s.peerCount, 1);
    assert.deepEqual(s.peers[0], { name: "lenovo", os: "linux", online: true, lastSeen: "2026-12-07T10:00:00Z" });
    assert.doesNotMatch(JSON.stringify(s), /100\.64|nodekey/);
  });

  it("writes, reads and lists only inside the workspace", async () => {
    const w = await runOp("workspace.write", encodeParams({ path: "notes/today.md", text: "hello" }), NONCE, { config });
    assert.equal(w.ok, true);
    assert.equal(readFileSync(join(workspace, "notes", "today.md"), "utf8"), "hello");
    const r = await runOp("workspace.read", encodeParams({ path: "notes/today.md" }), NONCE, { config });
    assert.equal(r.result.text, "hello");
    const l = await runOp("workspace.list", encodeParams({ path: "notes" }), NONCE, { config });
    assert.deepEqual(l.result.entries, [{ name: "today.md", folder: false }]);
    assert.equal((await runOp("workspace.read", encodeParams({ path: "../escape.txt" }), NONCE, { config })).refused, true);
  });

  it("does not follow a link out of the workspace", async (t) => {
    const outside = join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "not for Qwen");
    try { symlinkSync(outside, join(workspace, "link"), "junction"); } catch { t.skip("cannot create a link here"); return; }
    const r = await runOp("workspace.read", encodeParams({ path: "link/secret.txt" }), NONCE, { config });
    assert.equal(r.ok, false);
    assert.match(r.error, /outside the workspace/);
    const w = await runOp("workspace.write", encodeParams({ path: "link/new.txt", text: "x" }), NONCE, { config });
    assert.equal(w.ok, false);
  });

  it("runs npm tests only in a listed repository, through the heavy-step gate", async () => {
    const r = recorder({ code: 0, stdout: "tests 10\npass 10\n", stderr: "", timedOut: false });
    const e = await runOp("repo.npm_test", encodeParams({ repo: "mission-control", script: "test:mission" }), NONCE, { config, exec: r.exec });
    assert.equal(e.ok, true);
    assert.equal(r.calls[0].file, "bash");
    assert.deepEqual(r.calls[0].args, [config.heavyScript, "qwen-ops-mission-control", "npm", "run", "test:mission"]);
    assert.equal(r.calls[0].opts.cwd, config.repos["mission-control"]);
    const unlisted = await runOp("repo.npm_test", encodeParams({ repo: "someone-else" }), NONCE, { config, exec: r.exec });
    assert.equal(unlisted.ok, false);
    assert.match(unlisted.error, /not on the owner's list/);
    const gate = recorder({ code: 75, stdout: "", stderr: "", timedOut: false });
    const busy = await runOp("repo.npm_test", encodeParams({ repo: "mission-control" }), NONCE, { config, exec: gate.exec });
    assert.match(busy.error, /^not run/);
  });
});
