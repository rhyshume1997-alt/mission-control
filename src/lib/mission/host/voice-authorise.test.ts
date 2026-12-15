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
  // Use genuine credentials, no operator cookie, and exactly the same valid chat request.
  const device = (await (await call("viewer-devices", { name: "Desktop" })).json()).token;
  const companion = (
    await (await call("companion-credentials", { name: "Desk PC", expiresInDays: 30 })).json()
  ).token;
  const { token } = await (await call("workers/enrolment", {})).json();
  const { workerId, secret } = await (
    await call("workers/enrol", { token, name: "Desktop" })
  ).json();
  const viewer = { email: "viewer@localhost", password: "isolated-viewer-password" };
  assert.equal((await call("admin/viewers", viewer)).status, 200);
  const viewerLogin = await call("auth/login", viewer);
  assert.equal(viewerLogin.status, 200);
  const viewerCookie = viewerLogin.headers.get("set-cookie")!.split(";")[0]!;
  const as = (path: string, auth: Record<string, string>, body?: object) =>
    host.handle(
      new Request(site + "/api/v1/" + path, {
        method: body ? "POST" : "GET",
        headers: { "x-mc-request": "1", "content-type": "application/json", origin: site, ...auth },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  const cases: [string, Record<string, string>, object?][] = [
    ["office/companion", { authorization: "Bearer " + device }],
    ["companion/session", { authorization: "Bearer " + companion }],
    [
      "workers/heartbeat",
      { authorization: "Bearer " + workerId + "." + secret },
      {
        resources: {
          ramFreeBytes: 20e9,
          ramTotalBytes: 32e9,
          vramFreeBytes: 14e9,
          vramTotalBytes: 16e9,
          gpuUtil: 3,
          mode: "Dev",
          at: Date.now(),
        },
        executors: [],
        running: [],
      },
    ],
    ["auth/session", { cookie: viewerCookie }],
  ];
  for (const [path, auth, body] of cases)
    await t.test(path + " credential is valid but cannot obtain voice tickets", async () => {
      const positive = await as(path, auth, body);
      assert.equal(positive.status, 200);
      if (path === "auth/session") assert.equal((await positive.json()).role, "viewer");
      const denied = await as(route, auth, request);
      assert.equal(denied.status, 404);
      assert.deepEqual(await denied.json(), { error: "not_found" });
    });
  await call("auth/logout", {});
  assert.equal((await call(route, request)).status, 404);
});
