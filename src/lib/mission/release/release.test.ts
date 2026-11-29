import assert from "node:assert/strict";
import { it } from "node:test";
import { capabilities, effectiveState, states } from "./capabilities.ts";
import { approvalGate, confirmationFor } from "./commissioning.ts";
import { readiness } from "./readiness.ts";

it("the register is complete, uniquely identified, and never claims what is not built", () => {
  assert.ok(capabilities.length >= 20);
  assert.equal(new Set(capabilities.map((c) => c.id)).size, capabilities.length);
  for (const c of capabilities) {
    assert.ok(c.summary && c.enable && c.evidence && c.since, c.id);
    assert.ok(["unavailable", "simulated", "implemented"].includes(c.base), c.id);
    if (c.commissionable) assert.equal(c.base, "implemented", `${c.id}: only real capabilities are commissionable`);
    if (c.commissionable) assert.ok(c.prerequisites.length >= 2, `${c.id} needs prerequisites`);
    if (!c.commissionable) assert.deepEqual(c.prerequisites, [], c.id);
  }
  for (const id of ["agent-live", "business-live", "tailscale", "wake", "nas"]) assert.equal(capabilities.find((c) => c.id === id)!.base, "unavailable", id);
  for (const id of ["agent-fixture", "business-fixture"]) assert.equal(capabilities.find((c) => c.id === id)!.base, "simulated", id);
  assert.deepEqual([...states], ["unavailable", "simulated", "implemented", "configured", "commissioned"]);
});

it("state rises only through owner actions and never past a capability's baseline", () => {
  const get = (id: string) => capabilities.find((c) => c.id === id)!;
  assert.equal(effectiveState(get("hardware"), { on: [], approved: [] }), "implemented");
  assert.equal(effectiveState(get("hardware"), { on: ["hardware"], approved: [] }), "configured");
  assert.equal(effectiveState(get("hardware"), { on: ["hardware"], approved: ["hardware"] }), "commissioned");
  assert.equal(effectiveState(get("hardware"), { on: [], approved: ["hardware"] }), "implemented", "approval without being switched on is not commissioned");
  for (const id of ["agent-live", "business-live", "wake", "tailscale", "nas"]) assert.equal(effectiveState(get(id), { on: [id], approved: [id] }), "unavailable", id);
  assert.equal(effectiveState(get("agent-fixture"), { on: ["agent-fixture"], approved: ["agent-fixture"] }), "simulated");
  assert.equal(effectiveState(get("tablet"), { on: ["tablet"], approved: ["tablet"] }), "configured", "non-commissionable never reaches commissioned");
});

it("commissioning approval needs every prerequisite, the capability switched on by the owner, and is recorded once", () => {
  const hw = capabilities.find((c) => c.id === "hardware")!;
  const none = approvalGate(hw, { capability: "hardware", acknowledged: [], approved: false }, { on: false });
  assert.equal(none.canApprove, false);
  assert.equal(none.reasons.length, hw.prerequisites.length + 1);
  const partial = approvalGate(hw, { capability: "hardware", acknowledged: [0, 1], approved: false }, { on: true });
  assert.equal(partial.canApprove, false);
  const full = approvalGate(hw, { capability: "hardware", acknowledged: hw.prerequisites.map((_, i) => i), approved: false }, { on: true });
  assert.deepEqual(full, { canApprove: true, reasons: [] });
  assert.equal(approvalGate(hw, { capability: "hardware", acknowledged: [0, 1, 2], approved: true }, { on: true }).canApprove, false);
  const live = capabilities.find((c) => c.id === "agent-live")!;
  assert.match(approvalGate(live, { capability: "agent-live", acknowledged: [], approved: false }, { on: true }).reasons[0]!, /cannot be commissioned/);
  assert.equal(confirmationFor("hardware"), "COMMISSION hardware");
});

it("readiness reports what an installation still needs without inventing progress", () => {
  const fresh = readiness({ collectors: 0, backups: 0, rehearsalOk: false, configCritical: 0, gatesOpen: [], commissioned: 0, incidentsOpen: 0, stopEngaged: false });
  assert.deepEqual(fresh.filter((s) => !s.done).map((s) => s.id), ["collector", "backup", "rehearsal"]);
  const open = readiness({ collectors: 1, backups: 1, rehearsalOk: true, configCritical: 2, gatesOpen: ["execute"], commissioned: 0, incidentsOpen: 1, stopEngaged: true });
  assert.deepEqual(open.filter((s) => !s.done).map((s) => s.id), ["config", "gates", "incidents", "stop"]);
  assert.ok(readiness({ collectors: 1, backups: 1, rehearsalOk: true, configCritical: 0, gatesOpen: ["execute"], commissioned: 1, incidentsOpen: 0, stopEngaged: false }).every((s) => s.done));
});
