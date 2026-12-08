import assert from "node:assert/strict";
import { it } from "node:test";
import { creativeBrief, creativeBriefPrefix, creativeKeywords, creativeWorkNote, detectCreative } from "./creative.ts";

const inProject = { creativeProject: true };
const elsewhere = { creativeProject: false };

it("the owner's own examples are creative hand-offs in a creative project", () => {
  assert.deepEqual(detectCreative("Have Claude put those clips into a Resolve timeline", inProject)?.words, ["resolve", "timeline"]);
  assert.deepEqual(detectCreative("Get Claude to make a Remotion reel from this script", inProject)?.words, ["remotion", "reel", "script"]);
});

it("the words alone are not enough: outside a creative project the message must name the video studio", () => {
  assert.equal(detectCreative("Have Claude put those clips into a Resolve timeline", elsewhere), null);
  const named = detectCreative("In RDH Video Studio, have Claude put those clips into a Resolve timeline", elsewhere);
  assert.equal(named?.explicit, true);
  assert.equal(detectCreative("in rdh-video-studio make a reel", elsewhere)?.explicit, true);
  assert.equal(detectCreative("in the RDH Coaching site, edit the footer", elsewhere), null, "the studio's name is what counts, not the word edit");
});

it("in a creative project, ordinary messages with a creative word do not start a hand-off unless Claude is named", () => {
  assert.equal(detectCreative("Write me a reel script about protein", inProject), null);
  assert.equal(detectCreative("edit this caption to be shorter", inProject), null);
  assert.ok(detectCreative("Claude, write me a reel script about protein", inProject));
  assert.ok(detectCreative("Write me a reel script about protein in RDH Video Studio", inProject));
});

it("a creative project needs a creative word too, and whole words only", () => {
  assert.equal(detectCreative("Have Claude check the invoice totals", inProject), null);
  assert.equal(detectCreative("Have Claude tidy the editor settings", inProject), null, "editor is not edit");
  assert.equal(detectCreative("a scripted login flow", inProject), null);
  assert.ok(detectCreative("Claude: please EDIT the intro", inProject));
  for (const w of creativeKeywords) assert.ok(detectCreative(`Claude, do the ${w} now`, inProject), w);
});

it("a message that names a different tool is not creative: only Claude Code has the video setup", () => {
  assert.equal(detectCreative("Ask Codex to review the reel script", inProject), null);
  assert.equal(detectCreative("hand this to Grok: render notes", inProject), null);
  assert.ok(detectCreative("Ask Claude to review the reel script", inProject));
  assert.ok(detectCreative("hand this to Claude Code: build a carousel", inProject));
});

it("the brief is the fixed rules first, then the owner's words exactly", () => {
  const request = "Put the three clips in a Resolve timeline.";
  const brief = creativeBrief(`  ${request}  `);
  assert.ok(brief.startsWith(creativeBriefPrefix));
  assert.ok(brief.endsWith(`THE OWNER'S REQUEST:\n${request}`));
  for (const rule of [/dated subfolder/, /Never modify, move or delete original files/, /RDH Content Library are read-only/, /Never publish, upload or post/, /Never start or stop a render unless/, /needs a click in the DaVinci Resolve window/]) assert.match(creativeBriefPrefix, rule);
});

it("the fixed rules survive the agents host's text cleaning unchanged", async () => {
  const { untrustedText } = await import("../agents/policy.ts");
  assert.equal(untrustedText(creativeBriefPrefix), creativeBriefPrefix);
});

it("the worker's note names the subfolder and says what is blocked", () => {
  assert.match(creativeWorkNote("ozo-2026-12-08-t-1", "C:/p/ozo-2026-12-08-t-1", false), /blocked for this run/);
  assert.match(creativeWorkNote("ozo-2026-12-08-t-1", "C:/p/ozo-2026-12-08-t-1", true), /Stopping a render is not allowed/);
});
