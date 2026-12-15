import assert from "node:assert/strict";
import { test } from "node:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { site } from "../voice-ticket.ts";
import { createMissionHost } from "./router.ts";

test("only the active operator can authorise their existing chat at the exact site", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "bridge-"));
  const operatorEmail = "operator@localhost",
    operatorPassword = "isolated-voice-test-password";
  const host = createMissionHost({
    dataDir,
    operatorEmail,
    operatorPassword,
    previewSession: false,
    sessionMs: 3600000,
    publicOrigin: site,
    now: Date.now,
  });
  const original = process.env;
  process.env = {
    ...original,
    MC_DESKTOP_VOICE: "0",
    MC_VOICE_SIGNING_KEY_FILE: join(dataDir, "test.pem"),
  };
  t.after(() => {
    process.env = original;
    host.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  writeFileSync(
    process.env.MC_VOICE_SIGNING_KEY_FILE!,
    generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  let cookie = "";
  const call = (path: string, body: object, origin = site, method = "POST") =>
    host.handle(
      new Request(site + "/api/v1/" + path, {
        method,
        headers: { "content-type": "application/json", "x-mc-request": "1", cookie, origin },
        body: JSON.stringify(body),
      }),
    );
  const login = await call("auth/login", { email: operatorEmail, password: operatorPassword });
  cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  await call("platform/modules/assistant", { enabled: true, viewerRead: false }, site, "PUT");
  const { chat } = await (await call("workspace/chats", {})).json();
  const request = {
    chat: chat.id,
    tab: 4,
    document: randomUUID(),
    generation: 4,
    challenge: randomUUID(),
    action: "listen",
  };
  const route = "voice/authorise";
  assert.equal((await call(route, request)).status, 404);
  process.env.MC_DESKTOP_VOICE = "1";
  assert.equal((await call(route, request, site + ":4443")).status, 403);
  assert.equal((await call(route, { ...request, chat: randomUUID() })).status, 403);
  const result = await call(route, request);
  assert.equal(result.status, 200, await result.clone().text());
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.ok((await result.json()).signature);
  await call("auth/logout", {});
  assert.equal((await call(route, request)).status, 404);
});
