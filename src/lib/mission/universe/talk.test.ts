import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickCharacter, talkTargetForCharacter, talkTargetForWorld } from "./talk.ts";

const drawn = new Set(["agent:ozo", "agent:claude", "agent:chatgpt", "moon:codex", "agent:gemini", "agent:grok", "agent:sys", "agent:qwen", "system:security"]);

describe("Click to talk: who answers", () => {
  it("each AI world or character opens a chat with that AI alone; Ozo opens ask-everyone", () => {
    assert.deepEqual(talkTargetForWorld("agent:claude", drawn), { kind: "ai", tool: "claude_code", name: "Claude", world: "agent:claude" });
    assert.equal((talkTargetForWorld("agent:gemini", drawn) as { tool: string }).tool, "gemini");
    assert.equal((talkTargetForCharacter("grok", drawn) as { tool: string }).tool, "grok");
    assert.equal((talkTargetForCharacter("codex", drawn) as { tool: string }).tool, "codex");
    assert.equal(talkTargetForWorld("moon:codex", drawn)?.kind, "ai");
    assert.equal(talkTargetForWorld("agent:ozo", drawn)?.kind, "ozo");
    assert.equal(talkTargetForCharacter("ozo", drawn)?.kind, "ozo");
  });

  it("characters with no answering AI say so plainly and offer no chat", () => {
    for (const c of ["sys", "qwen", "meta", "chatgpt"]) {
      const t = talkTargetForCharacter(c, drawn)!;
      assert.equal(t.kind, "none", c);
      assert.match((t as { why: string }).why, /no chat|isn't/);
    }
    assert.match((talkTargetForWorld("agent:sys", drawn) as { why: string }).why, /Sys/);
    // With Codex's moon drawn, ChatGPT's world is ChatGPT's, not Codex's.
    assert.equal(talkTargetForWorld("agent:chatgpt", drawn)?.kind, "none");
    // Without the moon, Codex is drawn as ChatGPT's world, so that world talks to Codex.
    const noMoon = new Set([...drawn].filter((d) => d !== "moon:codex"));
    assert.equal((talkTargetForWorld("agent:chatgpt", noMoon) as { tool: string }).tool, "codex");
    assert.equal(talkTargetForWorld("system:security", drawn), null, "a system is only shown, never talked to");
    assert.equal(talkTargetForCharacter("nobody", drawn), null);
  });

  it("a moving character is caught within a forgiving radius; the nearest wins; a miss is a miss", () => {
    const pts = [{ character: "claude", x: 100, y: 100, sizePx: 20 }, { character: "grok", x: 160, y: 100, sizePx: 90 }];
    assert.equal(pickCharacter([pts[0]!], 130, 110), "claude", "36px reach for a small one");
    assert.equal(pickCharacter(pts, 205, 100), "grok", "a big one reaches further");
    assert.equal(pickCharacter(pts, 125, 100), "claude", "nearest wins");
    assert.equal(pickCharacter(pts, 400, 400), null);
  });
});
