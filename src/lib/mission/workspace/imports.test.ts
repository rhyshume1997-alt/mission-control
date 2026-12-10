import { test } from "node:test";
import assert from "node:assert/strict";
import { batches, detectSource, parseExport, redactSecrets } from "./imports.ts";

// FIXTURES shaped like the two exports' conversations.json. Invented text; no real conversation.
const claudeExport = [{
  uuid: "c-1", name: "FIXTURE: pricing page copy", created_at: "2026-03-02T10:00:00.000Z",
  chat_messages: [
    { sender: "human", text: "Draft a pricing page", content: [{ type: "text", text: "Draft a pricing page" }], created_at: "2026-03-02T10:00:01.000Z" },
    { sender: "assistant", text: "", content: [{ type: "text", text: "Here is a draft." }, { type: "tool_use", name: "x" }], created_at: "2026-03-02T10:00:05.000Z" },
  ],
}, { uuid: "c-2", name: "", created_at: "2026-03-03T10:00:00.000Z", chat_messages: [] }];

const chatgptExport = [{
  title: "FIXTURE: lead magnet ideas", create_time: 1767225600.5, conversation_id: "g-1", current_node: "n3",
  mapping: {
    root: { message: null, parent: null },
    n1: { message: { author: { role: "user" }, content: { content_type: "text", parts: ["Ideas for a lead magnet?"] }, create_time: 1767225601 }, parent: "root" },
    old: { message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["An abandoned branch."] } }, parent: "n1" },
    n2: { message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["A checklist."] } }, parent: "n1" },
    n3: { message: { author: { role: "system" }, content: { content_type: "text", parts: ["hidden"] } }, parent: "n2" },
  },
}];

test("the source is told apart by shape", () => {
  assert.equal(detectSource(claudeExport), "claude");
  assert.equal(detectSource(chatgptExport), "chatgpt");
  assert.equal(detectSource([{ hello: 1 }]), null);
  assert.equal(detectSource({}), null);
});

test("a Claude export keeps text blocks in order and skips empty conversations", () => {
  const r = parseExport(claudeExport);
  assert.equal(r.source, "claude");
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.conversations[0]!.messages.map((m) => [m.role, m.text]), [["user", "Draft a pricing page"], ["assistant", "Here is a draft."]]);
  assert.equal(r.conversations[0]!.createdAt, Date.parse("2026-03-02T10:00:00.000Z"));
});

test("a ChatGPT export follows the branch last seen and drops system messages", () => {
  const r = parseExport(chatgptExport);
  assert.equal(r.source, "chatgpt");
  assert.deepEqual(r.conversations[0]!.messages.map((m) => m.text), ["Ideas for a lead magnet?", "A checklist."]);
  assert.equal(r.conversations[0]!.createdAt, 1767225600500);
});

test("anything else is refused with a plain reason", () => {
  assert.throws(() => parseExport([{ hello: 1 }]), /not a Claude or ChatGPT conversations\.json/);
});

test("batches stay under the size limit and keep every conversation", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ externalId: `x${i}`, title: "t", createdAt: null, messages: [{ role: "user" as const, text: "a".repeat(100), at: null }] }));
  const out = batches(many, 1000);
  assert.ok(out.length > 1);
  assert.equal(out.flat().length, 30);
  for (const b of out) assert.ok(JSON.stringify(b).length <= 1000 + 200);
});

test("key-shaped text is removed before storing", () => {
  const key = ["sk", "ant", "FIXTUREFIXTUREFIXTURE1234"].join("-");
  assert.equal(redactSecrets(`my key is ${key} ok`), "my key is [removed: looked like a key] ok");
  const pem = ["-----BEGIN", "PRIVATE KEY-----\nabc\n-----END", "PRIVATE KEY-----"].join(" ");
  assert.equal(redactSecrets(`x ${pem} y`), "x [removed: looked like a private key] y");
});
