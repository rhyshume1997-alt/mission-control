import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_AUTOMATION, INVESTIGATION_OPS, PLAYBOOK, worthNotifying } from "./automation.ts";
import { RULES } from "./rules.ts";

it("only genuine incidents at medium or above, or confirmed threats, notify by default", () => {
  const s = DEFAULT_AUTOMATION;
  assert.equal(worthNotifying({ severity: "medium", classification: "unusual_activity" }, s), true);
  assert.equal(worthNotifying({ severity: "low", classification: "unusual_activity" }, s), false);
  assert.equal(worthNotifying({ severity: "info", classification: "confirmed_threat" }, s), true);
  assert.equal(worthNotifying({ severity: "critical", classification: "monitoring_unavailable" }, s), false, "could not check");
  assert.equal(worthNotifying({ severity: "critical", classification: "monitoring_unavailable" }, { ...s, notifyUnavailable: true }), true);
  assert.equal(worthNotifying({ severity: "low", classification: "unusual_activity" }, { ...s, notifyLow: true }), true);
});

it("the playbook names only real rules and only operations from the closed list, all read-only reads of the desktop", () => {
  const ids = new Set(RULES.map((r) => r.id));
  for (const [rule, ops] of Object.entries(PLAYBOOK)) {
    assert.ok(ids.has(rule as never), rule);
    for (const op of ops!) assert.ok((INVESTIGATION_OPS as readonly string[]).includes(op), op);
  }
  for (const op of INVESTIGATION_OPS) assert.match(op, /^(windows|tailscale)\.[a-z_]+$/);
  for (const rule of ["ports.new_listening_port", "kuma.service_down", "auth.repeated_failed_logins", "backups.stale"]) assert.equal(PLAYBOOK[rule as never], undefined, rule);
});
