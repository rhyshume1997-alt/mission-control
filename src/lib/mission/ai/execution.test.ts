import assert from "node:assert/strict";
import { it } from "node:test";
import { chatPlan, estimateTokens, fitMessages, parseStreamLine, splitReasoning } from "./ollama.ts";

it("a chat plan is streamed, bounded and never contacts anything", () => {
  const plan = chatPlan("qwen2.5:14b", [{ role: "user", content: "hi" }], { contextTokens: 8192, maxTokens: 512, temperature: 0.2 });
  assert.equal(plan.path, "/api/chat");
  assert.deepEqual((plan.body as any).options, { num_ctx: 8192, num_predict: 512, temperature: 0.2 });
  assert.equal((plan.body as any).stream, true);
});

it("context fitting keeps the system message and closing instruction, cuts the middle of the data, and says so", () => {
  const data = "A".repeat(3000) + "MIDDLE".repeat(2000) + "Z".repeat(3000);
  const fit = fitMessages("SYSTEM RULES", "Task preamble", data, "CLOSING INSTRUCTION", 2048, 512);
  assert.equal(fit.truncated, true);
  const user = fit.messages[1]!.content;
  assert.ok(user.includes("Task preamble") && user.endsWith("CLOSING INSTRUCTION"));
  assert.ok(user.includes("middle of the input removed"));
  assert.ok(user.includes("AAAA") && user.includes("ZZZZ"), "start and end survive");
  assert.ok(fit.inputTokens + 512 <= 2048, `${fit.inputTokens} fits with the reserve`);
  assert.equal(fit.messages[0]!.content, "SYSTEM RULES");
  const small = fitMessages("s", "p", "short data", "c", 8192, 512);
  assert.deepEqual([small.truncated, small.droppedChars], [false, 0]);
  const none = fitMessages("s".repeat(3000), "p", "data", "c", 1024, 900);
  assert.equal(none.truncated, true, "when nothing fits the data is dropped entirely, not the instructions");
  assert.ok(none.messages[1]!.content.includes("<<<DATA\n\nDATA>>>"));
  assert.ok(estimateTokens("abc") === 1 && estimateTokens("abcd") === 2);
});

it("stream lines parse deltas and final statistics, and malformed lines are errors", () => {
  assert.deepEqual(parseStreamLine('{"message":{"role":"assistant","content":"Hel"},"done":false}'), { delta: "Hel", done: false, final: null });
  const last = parseStreamLine('{"done":true,"eval_count":9,"eval_duration":900000000,"message":{"content":""}}')!;
  assert.equal(last.done, true);
  assert.equal((last.final as any).eval_count, 9);
  assert.equal(parseStreamLine("{not json"), null);
  assert.equal(parseStreamLine('{"error":"model not found"}'), null);
  assert.equal(parseStreamLine('{"response":"gen","done":false}')!.delta, "gen");
});

it("reasoning traces are separated from the answer", () => {
  assert.deepEqual(splitReasoning("<think>step one\nstep two</think>\nFinal answer."), { answer: "Final answer.", reasoning: "step one\nstep two" });
  assert.deepEqual(splitReasoning("No reasoning here."), { answer: "No reasoning here.", reasoning: "" });
  const open = splitReasoning("<think>cut off before closing");
  assert.equal(open.answer, "");
  assert.equal(open.reasoning, "cut off before closing");
});
