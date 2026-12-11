import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createMissionHost } from "./router.ts";
import type { CompleteOptions, OzoProvider } from "./ozo-provider.ts";

/** Ozo's routing through the real host with a fake Ollama: the mode switch, the plain pause, a question when unsure, and nothing loaded while idle. */
it("the host routes with the small local model only in Normal mode, and idles with nothing loaded", async () => {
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
    const chat = (await json(await call("workspace/chats", "POST", {}))).chat;
    assert.equal(calls.length, 0, "nothing contacted the runtime while idle");

    const status = await json(await call("workspace/relay/local"));
    assert.equal(status.modeName, "Normal"); assert.equal(status.allowed, true); assert.equal(status.loaded, false);
    assert.equal(calls.length, 0, "reading the status never loads the model");

    // A named tool never reaches the model; the ask comes from the model only for an unnamed message.
    assert.equal((await json(await call("workspace/relay/route", "POST", { chatId: chat.id, text: "ask Codex to review src/stock.js" }))).kind, "propose", "a named tool is a proposal now, never an automatic send");
    assert.equal(calls.length, 0);
    const ask = await json(await call("workspace/relay/route", "POST", { chatId: chat.id, text: "send this on" }));
    assert.deepEqual(ask, { kind: "ask", by: "model", question: "Which reply, and to which tool?" });
    assert.deepEqual(calls[0]!.options, { numCtx: 4096, numPredict: 300, temperature: 0, keepAlive: "30s", think: false, format: calls[0]!.options!.format });

    // Creative mode: the owner's switch, the existing mode endpoint. The model stays out of it and Ozo says so.
    assert.equal((await call("agents/mode", "PUT", { mode: "editing" })).status, 200);
    const before = calls.filter((c) => c.kind === "complete").length;
    const paused = await json(await call("workspace/relay/route", "POST", { chatId: chat.id, text: "send this on" }));
    assert.equal(paused.kind, "paused");
    assert.match(paused.message, /^Local model paused in Creative mode: say which tool to use/);
    assert.equal(calls.filter((c) => c.kind === "complete").length, before);
    assert.equal((await json(await call("workspace/relay/local"))).allowed, false);
    assert.equal((await call("agents/mode", "PUT", { mode: "low_resource" })).status, 200);
    assert.match((await json(await call("workspace/relay/route", "POST", { chatId: chat.id, text: "send this on" }))).message, /Low resource mode/);
    // The keyword rules still work with no model.
    assert.equal((await json(await call("workspace/relay/route", "POST", { chatId: chat.id, text: "research UK steel prices with sources" }))).kind, "propose");
  } finally {
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
