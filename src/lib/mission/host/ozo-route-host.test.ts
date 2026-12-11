import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import type { CompleteOptions, OzoProvider } from "./ozo-provider.ts";

/** Ozo's routing through the real host with a fake Ollama: the mode switch, the plain pause, a question when unsure, and nothing loaded while idle. */
it("the host routes by rules alone in every mode, never contacts the local model for a route, and idles with nothing loaded", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ozo-qwen-"));
  const calls: { kind: string; options?: CompleteOptions }[] = [];
  const provider: OzoProvider = {
    models: async () => [{ name: "qwen3.5:4b-q4_K_M", digest: "d" }],
    chat: async () => { throw new Error("not used"); },
    unload: async () => { calls.push({ kind: "unload" }); },
    complete: async (_m, _msgs, options) => { calls.push({ kind: "complete", options }); return JSON.stringify({ action: "ask", provider: "none", project: "none", message: "", question: "Which reply, and to which tool?", title: "", priority: "normal", needs_other: false }); },
  };
  const host = createMissionHost({
    dataDir, operatorEmail: "operator@localhost", operatorPassword: "isolated-ozo-qwen-pw", previewSession: false, sessionMs: 3_600_000,
    agentsLive: true, agentsWorkerLive: true, execAgent: "reviewer", execRepos: [{ id: "exec-test", project: "exec-test" }], ozoHeavyApp: () => null,
  }, { provider });
  try {
    const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: object) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }));
    const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, { email: "operator@localhost", password: "isolated-ozo-qwen-pw" })).headers.get("set-cookie")!.split(";")[0]!;
    const call = (path: string, method = "GET", body?: object) => raw(path, method, { "x-mc-request": "1", cookie, "content-type": "application/json" }, body);
    const json = async (res: Response) => (await res.json()) as any;
    assert.equal((await call("platform/modules/assistant", "PUT", { enabled: true, viewerRead: false })).status, 200);
    await call("workspace/projects/seed", "POST", {});
    const chat = (await json(await call("workspace/chats", "POST", {}))).chat;
    assert.equal(calls.length, 0, "nothing contacted the runtime while idle");

    const status = await json(await call("workspace/relay/local"));
    assert.equal(status.modeName, "Normal"); assert.equal(status.allowed, true); assert.equal(status.loaded, false);
    assert.equal(calls.length, 0, "reading the status never loads the model");

    // A named tool never reaches the model; the ask comes from the model only for an unnamed message.
    { const r = await json(await call("workspace/relay/draft", "POST", { chatId: chat.id, text: "ask Codex to review src/stock.js in Tolra" })); assert.equal(r.kind, "work_draft"); assert.equal(r.issued, undefined, "v9: free text never records an approval"); assert.match(r.unavailable, /containment verification/); }
    assert.equal(calls.length, 0);
    // v7: no model decides a route. An unnamed message that cannot be judged is a fixed question from the rules, with the model never contacted.
    const ask = await json(await call("workspace/relay/draft", "POST", { chatId: chat.id, text: "send this on" }));
    assert.equal(ask.kind, "clarification");
    assert.equal(calls.filter((c) => c.kind === "complete").length, 0, "routing never asks the model");

    // Creative mode and low resource mode pause the model's summaries, not the routing: the same rules answer the same way, and the status says why.
    assert.equal((await call("agents/mode", "PUT", { mode: "editing" })).status, 200);
    const again = await json(await call("workspace/relay/draft", "POST", { chatId: chat.id, text: "send this on" }));
    const bare = (r: any) => ({ ...r, clarify: r.clarify ? { ...r.clarify, id: undefined } : undefined });
    assert.deepEqual(bare(again), bare(ask), "the same question (each one is recorded under its own id)");
    assert.equal((await json(await call("workspace/relay/local"))).allowed, false);
    assert.equal((await call("agents/mode", "PUT", { mode: "low_resource" })).status, 200);
    assert.match((await json(await call("workspace/relay/local"))).message, /Low resource mode/);
    assert.equal(calls.filter((c) => c.kind === "complete").length, 0);
    // The keyword rules still work with no model.
    const kw = await json(await call("workspace/relay/draft", "POST", { chatId: chat.id, text: "research UK steel prices with sources for Tolra" })); assert.equal(kw.kind, "work_draft", JSON.stringify(kw));
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
