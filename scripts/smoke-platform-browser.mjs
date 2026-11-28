import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const directory = await mkdtemp(join(tmpdir(), "mc-platform-browser-"));
const port = process.env.MC_BROWSER_PORT ?? "18992";
const origin = `http://127.0.0.1:${port}`;
const child = spawn(
  process.execPath,
  [
    "scripts/with-app-env.mjs",
    process.execPath,
    "node_modules/vite/bin/vite.js",
    "dev",
    "--host",
    "127.0.0.1",
    "--port",
    port,
    "--strictPort",
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_ENV: "development",
      MC_DATA_DIR: directory,
      MC_PREVIEW_SESSION: "1",
      MC_PLATFORM_SIMULATION: "1",
      VITE_GROK_EXTENSIONS: "0",
      MC_OPERATOR_EMAIL: "operator@localhost",
      MC_OPERATOR_PASSWORD: "",
      MC_OPERATOR_PASSWORD_FILE: "",
      MC_PUBLIC_ORIGIN: "",
    },
  },
);
const stopped = once(child, "close");
let browser;
try {
  let ready;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error("Isolated development server stopped");
    ready = await fetch(origin + "/api/v1/health", { signal: AbortSignal.timeout(15_000) }).catch(
      () => null,
    );
    if (ready?.ok) break;
    await delay(500);
  }
  assert.ok(ready?.ok);
  browser = await chromium.launch({ headless: true, args: ["--disable-dev-shm-usage"] });
  const context = await browser.newContext();
  const requested = [];
  const external = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      return route.abort();
    }
    if (url.pathname.startsWith("/api/v1/")) requested.push(url.pathname);
    return route.continue();
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const preview = await context.request.post(origin + "/api/v1/auth/preview", {
    headers: { "x-mc-request": "1" },
  });
  assert.equal(preview.status(), 200);
  async function configure(id, enabled) {
    const response = await context.request.put(origin + "/api/v1/platform/modules/" + id, {
      headers: { "x-mc-request": "1" },
      data: { enabled, viewerRead: false },
    });
    assert.equal(response.status(), 200);
  }
  await configure("fleet", false);
  await page.goto(origin + "/notifications");
  await page.getByText("This module is unavailable for this session.").waitFor();
  await page
    .waitForResponse((response) => response.url().endsWith("/api/v1/state"), { timeout: 5_000 })
    .catch(async () => {
      assert.ok(requested.includes("/api/v1/state"), "baseline sync should still run");
    });
  assert.equal(requested.includes("/api/v1/platform/notifications"), false);
  assert.equal(requested.includes("/api/v1/fleet"), false);
  await configure("notifications", true);
  await configure("approvals", true);
  for (const [width, height] of [
    [3840, 2160],
    [1920, 1200],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    for (const [path, title] of [
      ["notifications", "Notifications"],
      ["approvals", "Approvals"],
    ]) {
      const response = await page.goto(origin + "/" + path);
      assert.equal(response?.status(), 200);
      await page.getByRole("heading", { name: title, exact: true }).waitFor();
      await page
        .getByText(path === "notifications" ? "No matching notifications." : "No requests.")
        .waitFor();
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
        false,
      );
      console.log(`${path} ${width}×${height}: rendered without page overflow`);
    }
  }
  await page.getByRole("button", { name: "Create simulated request" }).click();
  await page.getByRole("button", { name: "Approve simulation" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Simulated request · simulated" }).waitFor();
  await page.goto(origin + "/notifications");
  await page.getByRole("button", { name: "Add simulated notification" }).click();
  await page.getByRole("button", { name: "Mark read" }).focus();
  await page.keyboard.press("Enter");
  await page.getByText("warning · read · 1 occurrence").waitFor();
  await page.getByRole("button", { name: "Actual", exact: true }).click();
  await page.getByText("No matching notifications.").waitFor();
  await configure("assistant", true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(origin + "/assistant");
  await page.getByRole("heading", { name: "Ozo", exact: true }).waitFor();
  const portrait = page.locator("main picture img");
  await portrait.waitFor();
  await portrait.evaluate((element) => element.decode());
  assert.equal(await portrait.evaluate((element) => element.naturalWidth), 1199);
  await page.getByRole("link", { name: "Ozo", exact: true }).waitFor();
  await page.getByRole("button", { name: "Actual", exact: true }).click();
  await page.getByRole("heading", { name: "Motion preview" }).waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Demo", exact: true }).click();
  for (const activity of ["Listening", "Thinking", "Responding", "Executing an approved task"]) {
    await page.getByRole("button", { name: activity, exact: true }).click();
    await page.getByText(`Simulated · ${activity}`, { exact: true }).waitFor();
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await page
      .locator("main .ozo-ring")
      .evaluate((element) => getComputedStyle(element).animationName),
    "none",
  );
  await page.goto(origin + "/settings");
  const nameInput = page.getByRole("textbox", { name: "Assistant display name" });
  await nameInput.fill("Ozo Studio");
  await page.getByRole("button", { name: "Save assistant name" }).click();
  await page.getByRole("link", { name: "Ozo Studio", exact: true }).click();
  await page.getByRole("heading", { name: "Ozo Studio", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "Ozo Studio", exact: true }).waitFor();
  console.log(
    "Ozo default, motion previews, reduced motion, and persistent navigation rename passed.",
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log(
    "Platform browser smoke passed, including keyboard actions and disabled module isolation.",
  );
} finally {
  await browser?.close();
  child.kill();
  await stopped;
  await rm(directory, { recursive: true, force: true });
}
