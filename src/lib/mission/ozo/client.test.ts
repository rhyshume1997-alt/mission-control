import assert from "node:assert/strict";
import { it } from "node:test";
import { ozoReadiness } from "./client.ts";

it("the Ozo card opens showing the server's real state, and anything short of ready is offline", () => {
  assert.equal(ozoReadiness({ inferenceConfigured: true, admission: null, generation: "idle" }), "idle");
  assert.equal(ozoReadiness({ inferenceConfigured: true, admission: null, generation: "busy" }), "idle");
  assert.equal(ozoReadiness({ inferenceConfigured: false, admission: null, generation: "idle" }), "offline");
  assert.equal(ozoReadiness({ inferenceConfigured: true, admission: "gaming", generation: "idle" }), "offline");
  assert.equal(ozoReadiness({ inferenceConfigured: true, admission: null, generation: "quarantined" }), "offline");
});
