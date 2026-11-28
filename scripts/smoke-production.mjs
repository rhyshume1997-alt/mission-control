import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const dir = await mkdtemp(join(tmpdir(), "mc-production-smoke-"));
const port = process.env.MC_SMOKE_PORT ?? "18991";
const base = `http://127.0.0.1:${port}`;
const origin = "https://mission-control.invalid";
const password = crypto.randomUUID();
const child = spawn(process.execPath, [".output/server/index.mjs"], {
  env: {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: port,
    MC_DATA_DIR: dir,
    MC_OPERATOR_EMAIL: "operator@localhost",
    MC_OPERATOR_PASSWORD: password,
    MC_OPERATOR_PASSWORD_FILE: "",
    MC_OZO_INFERENCE: "0",
    MC_PREVIEW_SESSION: "0",
    MC_PUBLIC_ORIGIN: origin,
  },
  stdio: "inherit",
});
const closed = once(child, "close");
try {
  let health;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Server exited (${child.exitCode})`);
    health = await fetch(`${base}/api/v1/health`, { signal: AbortSignal.timeout(1_000) }).catch(() => undefined);
    if (health?.ok) break;
    await delay(250);
  }
  assert.equal(health?.status, 200);
  assert.deepEqual(await health.json(), {
    ok: true, configured: true, previewSession: false, auth: "sqlite-session", persistence: "sqlite",
  });
  const preview = await fetch(`${base}/api/v1/auth/preview`, {
    method: "POST",
    headers: { "x-mc-request": "1", origin },
  });
  assert.equal(preview.status, 404);
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "x-mc-request": "1", origin, "content-type": "application/json" },
    body: JSON.stringify({ email: "operator@localhost", password }),
  });
  assert.equal(login.status, 200);
  assert.match(login.headers.get("set-cookie"), /; Secure$/);
  const dashboard = await fetch(base);
  assert.equal(dashboard.status, 200);
  const html = await dashboard.text();
  assert.match(html, /Mission Control/);
  assert.doesNotMatch(html, /grok-app-builder\/extensions\.js/);
  console.log("Production HTTP smoke passed");
} finally {
  child.kill();
  await closed;
  await rm(dir, { recursive: true, force: true });
}
