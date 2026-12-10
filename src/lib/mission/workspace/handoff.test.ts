import { test } from "node:test";
import assert from "node:assert/strict";
import { briefFrom, handoffBrief, handoffMessage, handoffModel } from "./handoff.ts";
import { characterFor } from "../host/workspace-router.ts";

test("a Muse handoff gives a brief that copies cleanly and asks for sources", () => {
  const msg = handoffMessage("muse", "Five video ideas about local AI");
  assert.match(msg, /cannot send this for you/);
  assert.match(msg, /https:\/\/muse\.ai\//);
  assert.equal(briefFrom(msg), handoffBrief("Five video ideas about local AI"));
  assert.match(briefFrom(msg)!, /full web address/);
  // A fence in the objective cannot break out of the copyable block.
  assert.equal(briefFrom(handoffMessage("muse", "a ```b``` c"))?.includes("```"), false);
  assert.equal(briefFrom("no brief here"), null);
});

test("handoff replies are shown as Meta's character and never as a model Mission Control ran", () => {
  assert.equal(characterFor("handoff", handoffModel.brief("muse")), "meta");
  assert.equal(characterFor("handoff", handoffModel.pasted("muse")), "meta");
  assert.match(handoffModel.pasted("muse"), /pasted by you/);
});
