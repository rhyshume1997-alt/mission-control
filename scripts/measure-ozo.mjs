import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMissionHost } from "../src/lib/mission/host/router.ts";

const sandbox = await mkdtemp(join(tmpdir(), "mc-ozo-resource-"));
const model = { name: "fixture:local", digest: "a".repeat(64) };
let finish;
const pause = new Promise((resolve) => {
  finish = resolve;
});
const password = crypto.randomUUID();
const host = createMissionHost(
  {
    dataDir: sandbox,
    previewSession: false,
    operatorEmail: "operator@localhost",
    operatorPassword: password,
    sessionMs: 3_600_000,
  },
  {
    provider: {
      models: async () => [model],
      chat: async (_name, _messages, hooks) => {
        hooks.started();
        await pause;
        for (let i = 0; i < 128; i += 1) hooks.delta("x".repeat(128));
        hooks.terminated();
      },
    },
  },
);
let cookie;
function call(path, method = "GET", body) {
  const headers = new Headers({ "x-mc-request": "1" });
  if (cookie) headers.set("cookie", cookie);
  return host.handle(
    new Request(`http://127.0.0.1/api/v1/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}
async function sample(label) {
  const response = await call("ozo/status");
  assert.equal(response.status, 200);
  const { resources } = await response.json();
  console.log(JSON.stringify({ label, ...process.memoryUsage(), ...resources }));
}
try {
  const login = await call("auth/login", "POST", { email: "operator@localhost", password });
  assert.equal(login.status, 200);
  cookie = login.headers.get("set-cookie").split(";")[0];
  const enable = await call("platform/modules/assistant", "PUT", {
    enabled: true,
    viewerRead: false,
  });
  assert.equal(enable.status, 200);
  await sample("idle");
  const create = await call("ozo/conversations", "POST", {
    title: "Resource fixture",
    model: model.name,
    detail: "standard",
    personality: "classic",
    useMemory: false,
  });
  assert.equal(create.status, 201);
  const { id } = await create.json();
  const response = await call(`ozo/conversations/${id}/generate`, "POST", {
    requestKey: crypto.randomUUID(),
    prompt: "p".repeat(4096),
    critical: false,
    memoryIds: [],
  });
  assert.equal(response.status, 200);
  await sample("maximum-sized prompt with an output reservation");
  finish();
  const result = await response.text();
  assert.match(result, /"type":"completed"/);
  await sample("after a 16 KiB fake reply");
} finally {
  finish();
  host.close();
  await rm(sandbox, { recursive: true, force: true });
}
