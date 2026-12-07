import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { applyMigrations } from "./db.ts";
import { createMissionHost } from "./router.ts";
import { createOpsStore, OpsError, type SysInvestigationSource } from "./ops-store.ts";
import { createTaskRequest, opIds, readOnlyOps } from "../ops/protocol.ts";

/**
 * Qwen Ops "ops" tasks: the allowlist, the scoped credential, the lease and start check, grading, and the Sys relay.
 * The worker side is played by direct calls and plain HTTP; no model or OpenCode runs.
 */
const T0 = Date.UTC(2026, 11, 7, 12);
const freshDb = () => { const db = new DatabaseSync(":memory:"); db.exec("pragma foreign_keys = ON"); applyMigrations(db); return db; };

function setup(options: Parameters<typeof createOpsStore>[1] = {}) {
  const clock = { t: T0 };
  const db = freshDb();
  const audits: string[] = [];
  const store = createOpsStore(db, { clock: () => clock.t, audit: (_a, action, detail) => audits.push(`${action}: ${detail}`), ...options });
  const { token } = store.createEnrolment("owner@example.test");
  const { workerId, secret } = store.enrol(token, "Desktop Qwen");
  const worker = store.authenticate(`Bearer ${workerId}.${secret}`)!;
  return { clock, db, store, worker, audits };
}
const lease = (c: { leaseId: string; leaseToken: string }) => ({ leaseId: c.leaseId, leaseToken: c.leaseToken });

describe("the ops allowlist matches the tool's", () => {
  it("has the same operations and the same read-only set as tools/qwen-ops/lib/allowlist.mjs", async () => {
    const url = pathToFileURL(join(import.meta.dirname, "..", "..", "..", "..", "tools", "qwen-ops", "lib", "allowlist.mjs")).href;
    const tool = (await import(url)) as { OP_IDS: string[]; READ_ONLY_OPS: string[]; validateOp: (op: string, p: unknown) => { ok: boolean } };
    assert.deepEqual([...opIds].sort(), [...tool.OP_IDS].sort());
    assert.deepEqual([...readOnlyOps].sort(), [...tool.READ_ONLY_OPS].sort());
    const samples: [string, unknown][] = [
      ["windows.event_counts", { hours: 24 }], ["windows.event_counts", { hours: "24" }], ["windows.event_counts", { hours: 500 }], ["windows.disk", { x: 1 }],
      ["workspace.read", { path: "../x" }], ["workspace.read", { path: "notes/a.md" }], ["workspace.write", { path: "a.md", text: "hi" }],
      ["repo.npm_test", { repo: "mission-control", script: "test:mission" }], ["repo.npm_test", { repo: "mc", script: "build" }], ["shell.exec", {}],
    ];
    for (const [op, params] of samples) {
      assert.equal(createTaskRequest.safeParse({ title: "t", steps: [{ op, params }] }).success, tool.validateOp(op, params).ok, `${op} ${JSON.stringify(params)}`);
    }
  });
});

describe("ops tasks", () => {
  it("refuses a task with an operation outside the allowlist or badly typed parameters", () => {
    const { store } = setup();
    for (const steps of [[{ op: "shell.exec", params: { command: "whoami" } }], [{ op: "windows.event_counts", params: { hours: "24" } }], [{ op: "windows.disk", params: { drive: "C" } }], []]) {
      assert.throws(() => store.createTask("owner", "owner@example.test", { title: "x", steps }), (e: unknown) => e instanceof OpsError && e.code === "invalid_task");
    }
  });

  it("runs an owner's task: claim, a start check before each step, graded completion", () => {
    const { store, worker } = setup();
    const t = store.createTask("owner", "owner@example.test", { title: "Disk and memory", steps: [{ op: "windows.disk" }, { op: "windows.memory", params: {} }] });
    assert.equal(t.state, "queued", "the owner's own task is approved by creating it");
    const c = store.claim(worker, {}).task!;
    assert.equal(c.taskId, t.id);
    assert.equal(store.claim(worker, {}).task, null, "one task at a time per worker");
    assert.equal(store.start(worker, { ...lease(c), step: 0 }).ok, true);
    assert.equal(store.start(worker, { ...lease(c), step: 1 }).ok, true);
    const done = store.complete(worker, { ...lease(c), steps: [{ op: "windows.disk", status: "verified", evidence: "{\"ok\":true}" }, { op: "windows.memory", status: "verified", evidence: "{\"ok\":true}" }] });
    assert.equal(done.state, "done");
    assert.equal(store.task(t.id)!.result!.length, 2);
  });

  it("grades from the worker's evidence: an unverified step leaves the task unverified, a failed one fails it", () => {
    const { store, worker } = setup();
    store.createTask("owner", "o", { title: "a", steps: [{ op: "windows.disk" }, { op: "windows.memory" }] });
    let c = store.claim(worker, {}).task!;
    assert.equal(store.complete(worker, { ...lease(c), steps: [{ op: "windows.disk", status: "verified", evidence: "x" }, { op: "windows.memory", status: "unverified", evidence: "no matching tool call was recorded in this step" }] }).state, "unverified");
    store.createTask("owner", "o", { title: "b", steps: [{ op: "windows.disk" }, { op: "windows.memory" }] });
    c = store.claim(worker, {}).task!;
    assert.equal(store.complete(worker, { ...lease(c), steps: [{ op: "windows.disk", status: "verified", evidence: "x" }] }).state, "unverified", "a step not reported is not verified");
    store.createTask("owner", "o", { title: "c", steps: [{ op: "windows.disk" }] });
    c = store.claim(worker, {}).task!;
    assert.equal(store.complete(worker, { ...lease(c), steps: [{ op: "windows.disk", status: "failed", evidence: "timed out" }] }).state, "failed");
  });

  it("refuses results for operations the task did not ask for", () => {
    const { store, worker } = setup();
    store.createTask("owner", "o", { title: "a", steps: [{ op: "windows.disk" }] });
    const c = store.claim(worker, {}).task!;
    assert.throws(() => store.complete(worker, { ...lease(c), steps: [{ op: "windows.memory", status: "verified", evidence: "x" }] }), (e: unknown) => e instanceof OpsError && e.code === "steps_mismatch");
  });

  it("stops at the start check after a cancel or under the global stop", () => {
    let stopped = false;
    const { store, worker } = setup({ paused: () => stopped });
    const t = store.createTask("owner", "o", { title: "a", steps: [{ op: "windows.disk" }, { op: "windows.memory" }] });
    let c = store.claim(worker, {}).task!;
    store.start(worker, { ...lease(c), step: 0 });
    store.cancel("o", t.id);
    assert.throws(() => store.start(worker, { ...lease(c), step: 1 }), (e: unknown) => e instanceof OpsError && e.status === 409);
    assert.equal(store.task(t.id)!.state, "cancelled");

    const u = store.createTask("owner", "o", { title: "b", steps: [{ op: "windows.disk" }] });
    c = store.claim(worker, {}).task!;
    stopped = true;
    assert.throws(() => store.start(worker, { ...lease(c), step: 0 }), (e: unknown) => e instanceof OpsError && e.code === "paused");
    assert.equal(store.task(u.id)!.state, "failed");
    store.createTask("owner", "o", { title: "c", steps: [{ op: "windows.disk" }] });
    assert.equal(store.claim(worker, {}).task, null, "nothing is handed out under the global stop");
  });

  it("fails an interrupted task when its lease runs out, and never hands it out again", () => {
    const { store, worker, clock } = setup();
    const t = store.createTask("owner", "o", { title: "a", steps: [{ op: "windows.disk" }] });
    const c = store.claim(worker, {}).task!;
    clock.t += 11 * 60_000;
    assert.throws(() => store.start(worker, { ...lease(c), step: 0 }), (e: unknown) => e instanceof OpsError && e.code === "lease_lost");
    assert.equal(store.task(t.id)!.state, "failed");
    assert.match(store.task(t.id)!.reason!, /not rerun/);
    assert.equal(store.claim(worker, {}).task, null);
  });

  it("stops a revoked worker at once", () => {
    const { store, worker } = setup();
    const t = store.createTask("owner", "o", { title: "a", steps: [{ op: "windows.disk" }] });
    const c = store.claim(worker, {}).task!;
    assert.equal(store.revoke("o", worker.id), true);
    assert.throws(() => store.start(worker, { ...lease(c), step: 0 }), (e: unknown) => e instanceof OpsError && e.status === 401);
    assert.equal(store.task(t.id)!.state, "failed");
  });
});

describe("the Sys to Qwen relay", () => {
  /** A stand-in for Sys's store. Like the real one, it opens its own transaction when an investigation is claimed. */
  function fakeSys(investigations: { id: string; ruleId: string; operations: string[] }[], db?: () => DatabaseSync) {
    const completed: { id: string; steps: { op: string; status: string; evidence: string }[] }[] = [];
    const source: SysInvestigationSource = {
      claimInvestigation: () => {
        const d = db?.();
        if (d) { d.exec("begin immediate"); d.exec("commit"); }
        return investigations.shift() ?? null;
      },
      completeInvestigation: (id, steps) => { completed.push({ id, steps }); },
    };
    return { source, completed };
  }

  it("runs a read-only investigation on the owner's standing authority and attaches the graded steps to the incident", () => {
    let shared: DatabaseSync | undefined;
    const sys = fakeSys([{ id: "sq-0123456789ab", ruleId: "defender.protection_off", operations: ["windows.defender_status", "windows.security_center"] }], () => shared!);
    const { store, worker, db } = setup({ sys: sys.source });
    shared = db;
    const c = store.claim(worker, {}).task!;
    assert.deepEqual(c.steps.map((s) => s.op), ["windows.defender_status", "windows.security_center"]);
    const t = store.task(c.taskId)!;
    assert.equal(t.source, "sys");
    assert.equal(t.approvedBy, "standing authority: read-only investigation");
    store.complete(worker, { ...lease(c), steps: [{ op: "windows.defender_status", status: "verified", evidence: "{\"ok\":true}" }, { op: "windows.security_center", status: "unverified", evidence: "no matching tool call was recorded in this step" }] });
    assert.deepEqual(sys.completed, [{ id: "sq-0123456789ab", steps: [{ op: "windows.defender_status", status: "verified", evidence: "{\"ok\":true}" }, { op: "windows.security_center", status: "unverified", evidence: "no matching tool call was recorded in this step" }] }]);
  });

  it("waits for the owner's approval when standing authority is off, and hands nothing out before it", () => {
    const sys = fakeSys([{ id: "sq-0123456789ab", ruleId: "tailnet.unfamiliar_device", operations: ["tailscale.status"] }]);
    const { store, worker } = setup({ sys: sys.source, sysStandingAuthority: false });
    assert.equal(store.claim(worker, {}).task, null);
    const pending = store.tasks().find((t) => t.source === "sys")!;
    assert.equal(pending.state, "awaiting_approval");
    store.approve("owner@example.test", pending.id);
    assert.equal(store.claim(worker, {}).task!.taskId, pending.id);
  });

  it("never lets Sys start a task that can change anything without approval", () => {
    const { store, worker } = setup();
    const t = store.createTask("sys", "sys", { title: "Write a note", steps: [{ op: "windows.disk" }, { op: "workspace.write", params: { path: "note.md", text: "x" } }] });
    assert.equal(t.readOnly, false);
    assert.equal(t.state, "awaiting_approval");
    assert.equal(store.claim(worker, {}).task, null);
    const ozo = store.createTask("ozo", "ozo", { title: "Disk", steps: [{ op: "windows.disk" }] });
    assert.equal(ozo.state, "awaiting_approval", "standing authority is Sys's, for read-only work only");
  });

  it("reports an operation Qwen Ops does not offer back to Sys as refused", () => {
    const sys = fakeSys([{ id: "sq-0123456789ab", ruleId: "x", operations: ["windows.registry_dump"] }]);
    const { store, worker } = setup({ sys: sys.source });
    assert.equal(store.claim(worker, {}).task, null);
    assert.deepEqual(sys.completed[0]!.steps, [{ op: "windows.registry_dump", status: "refused", evidence: "Qwen Ops does not offer this operation" }]);
  });

  it("tells Sys when its investigation is cancelled", () => {
    const sys = fakeSys([{ id: "sq-0123456789ab", ruleId: "x", operations: ["windows.disk"] }]);
    const { store, worker } = setup({ sys: sys.source, sysStandingAuthority: false });
    store.claim(worker, {});
    const t = store.tasks()[0]!;
    store.cancel("owner@example.test", t.id);
    assert.equal(sys.completed[0]!.steps[0]!.status, "unverified");
  });
});

describe("ops routes on the host", () => {
  it("scopes credentials both ways: an ops credential is refused on the desktop worker routes and a desktop credential on the ops routes", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "ops-routes-"));
    const password = ["ops", "route", randomBytes(6).toString("hex")].join("-");
    const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, now: () => T0, agentsLive: true, agentsWorkerLive: true });
    try {
      const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) =>
        host.handle(new Request("http://localhost/api/v1/" + path, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }));
      const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password })).headers.get("set-cookie")!.split(";")[0]!;
      const owner = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie }, body);

      const opsToken = (await (await owner("ops/enrolment", "POST", {})).json()) as { token: string };
      const ops = (await (await raw("ops/worker/enrol", "POST", {}, { token: opsToken.token, name: "Qwen" })).json()) as { workerId: string; secret: string };
      assert.match(ops.workerId, /^ow-/);
      const deskToken = (await (await owner("workers/enrolment", "POST", {})).json()) as { token: string };
      const desk = (await (await raw("workers/enrol", "POST", {}, { token: deskToken.token, name: "Desk" })).json()) as { workerId: string; secret: string };
      assert.match(desk.workerId, /^wk-/);

      assert.equal((await raw("ops/worker/claim", "POST", { authorization: `Bearer ${desk.workerId}.${desk.secret}` }, {})).status, 401, "desktop credential on the ops routes");
      assert.equal((await raw("workers/claim", "POST", { authorization: `Bearer ${ops.workerId}.${ops.secret}` }, { resources: { ramFreeBytes: 1, ramTotalBytes: 1, vramFreeBytes: null, vramTotalBytes: null, gpuUtil: null, mode: null, at: T0 }, admissible: [] })).status, 401, "ops credential on the desktop routes");
      assert.equal((await raw("ops/worker/claim", "POST", { authorization: `Bearer ${ops.workerId}.${ops.secret}` }, {})).status, 200);
      assert.equal((await raw("ops/worker/tasks/start", "POST", {}, {})).status, 401, "no credential");

      assert.equal((await owner("ops/tasks", "POST", { title: "Shell", steps: [{ op: "shell.exec", params: { command: "whoami" } }] })).status, 400);
      const created = (await (await owner("ops/tasks", "POST", { title: "Disk", steps: [{ op: "windows.disk", params: {} }] })).json()) as { id: string; state: string };
      assert.equal(created.state, "queued");
      const claimed = (await (await raw("ops/worker/claim", "POST", { authorization: `Bearer ${ops.workerId}.${ops.secret}` }, {})).json()) as { task: { taskId: string } };
      assert.equal(claimed.task.taskId, created.id);
      const listed = (await (await owner("ops")).json()) as { tasks: { id: string; state: string }[] };
      assert.equal(listed.tasks[0]!.state, "running");
      assert.equal((await raw("ops", "GET")).status, 404, "the owner's view needs a session");
    } finally {
      host.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
