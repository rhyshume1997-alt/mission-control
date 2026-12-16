import { test } from "node:test";
import assert from "node:assert/strict";
import { questionTarget, matchingModels } from "./character-models.ts";

test("station questions require an explicit, free local family match", () => {
  const qwen = { label: "Qwen", model: "qwen2.5:7b", character: "qwen", adapter: "ollama", local: true, price: null };
  const llama = { ...qwen, model: "llama3.2", character: "meta" };
  const options = [llama, qwen, { ...qwen, model: "qwen3:cloud" }, { ...qwen, model: "other" }, { ...qwen, adapter: "remote" },
    { ...qwen, local: false }, { ...qwen, price: { inputPerM: 1, outputPerM: 3 } }];
  assert.deepEqual(matchingModels("qwen", options), [qwen]);
  assert.deepEqual(matchingModels("meta", options), [llama]);
  assert.equal(questionTarget("chatgpt"), undefined);
  assert.equal(questionTarget("qwen&send=true"), undefined);
  assert.equal(questionTarget("claude"), "claude");
});
