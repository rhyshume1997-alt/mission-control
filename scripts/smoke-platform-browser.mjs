import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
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
      MC_OZO_INFERENCE: "0",
      MC_PREVIEW_SESSION: "1",
      MC_ENERGY_DEMO: "0",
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
  browser = await chromium.launch({ headless: true, args: ["--disable-dev-shm-usage"], executablePath: process.env.MC_CHROMIUM_PATH || undefined });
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
  // A normal operator has no host demonstration endpoint or configured sensors.
  const energy = await context.newPage();
  energy.on("pageerror", (error) => errors.push(error.message));
  await energy.goto(origin + "/energy");
  const modes = energy.getByRole("group", { name: "Data mode" });
  const energyPreview = energy.getByRole("button", { name: "Preview the page with demonstration data" });
  const warning = energy.getByRole("note").filter({ hasText: "DEMONSTRATION" });
  const diagram = energy.getByRole("img", { name: /Energy flow between/ });
  for (const control of [energyPreview, modes.getByRole("button", { name: "Demo" })]) {
    await energyPreview.waitFor();
    await control.click();
    await warning.waitFor();
    assert.match(await warning.innerText(), /invented readings/);
    assert.match(await diagram.textContent(), /420 W/);
    assert.match(await diagram.textContent(), /1850 W/);
    await modes.getByRole("button", { name: "Actual" }).click();
    await energyPreview.waitFor();
    assert.equal(await warning.count(), 0);
    assert.doesNotMatch(await diagram.textContent(), /420 W|1850 W/);
  }
  await energy.close();
  console.log("Both Energy controls showed labelled Demo readings and returned to empty Actual.");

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
  await page.setViewportSize({ width: 1920, height: 1080 });
  // The sidebar folds the Machines pages under "More pages"; open it before following the link.
  const morePages = page.locator('button[title="Every other page"]');
  if ((await morePages.getAttribute("aria-expanded")) !== "true") await morePages.click();
  await page.getByRole("link", { name: "Network", exact: true }).click();
  await page.getByText(/^Broadband · /).waitFor();
  await page.getByRole("button", { name: "Actual", exact: true }).click();
  await page.getByText(/Broadband · unavailable. Collection · disabled/).waitFor();
  await page.getByText("Demonstration · synthetic measurements").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Demo", exact: true }).click();
  const artifact = process.env.MC_NETWORK_SCREENSHOTS;
  if (artifact) await mkdir(artifact, { recursive: true });
  for (const [name, width, height] of [
    ["desktop", 1920, 1080],
    ["tablet", 800, 1280],
    ["phone", 390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.getByText("Demonstration · synthetic measurements").waitFor();
    await page.getByRole("heading", { name: "Latency and packet loss history" }).waitFor();
    await page.getByText("172.2 Mb/s down", { exact: false }).first().waitFor();
    await page.getByRole("heading", { name: "Active device and remote service checks" }).waitFor();
    await page.getByRole("heading", { name: "Passive Tailscale status" }).waitFor();
    await page
      .getByText("Reported online by Tailscale (passive)", { exact: false })
      .first()
      .waitFor();
    await page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Ozo recommendations", exact: true }) })
      .getByLabel("Question")
      .selectOption("path");
    await page.getByText(/The recorded Tailscale path is relay/).waitFor();
    await page.locator("time[datetime]").first().waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      false,
    );
    if (artifact)
      await page.screenshot({ path: join(artifact, "network-" + name + ".png"), fullPage: true });
    console.log(
      `network ${width}×${height}: measured fixture, evidence citations and responsive layout passed`,
    );
  }
  await page.getByLabel("Show demonstration data").uncheck();
  await page.getByText(/Broadband · unavailable. Collection · disabled/).waitFor();
  await configure("fleet", true);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(origin + "/devices");
  await page.getByRole("heading", { name: "Hardware intelligence" }).waitFor();
  await page.getByRole("button", { name: "Demo", exact: true }).click();
  await page.getByText("Demonstration · synthetic hardware").waitFor();
  await page.getByRole("button", { name: "GPU", exact: true }).click();
  await page.getByLabel("Hardware question").selectOption("vram");
  await page.getByText(/7.00 GiB free dedicated VRAM/).waitFor();
  for (const [name, width, height] of [
    ["desktop", 1920, 1080],
    ["tablet", 800, 1280],
    ["phone", 390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.getByRole("heading", { name: "Historical hardware readings" }).waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      false,
      `Hardware viewport ${name}`,
    );
    if (artifact)
      await page.screenshot({ path: join(artifact, "hardware-" + name + ".png"), fullPage: true });
  }
  await page.getByLabel("Hardware device").selectOption("demo-laptop");
  await page
    .getByText(
      /Dedicated VRAM capacity or usage are unavailable|Dedicated VRAM capacity or usage is unavailable/,
    )
    .waitFor();
  await page.getByRole("button", { name: "Actual", exact: true }).click();
  await page.getByText("No enrolled collectors have hardware observations.").waitFor();
  assert.equal(await page.getByText("Demonstration · synthetic hardware").count(), 0);
  console.log(
    "Hardware desktop, tablet and phone passed, including GPU headroom, laptop fallback and actual isolation.",
  );
  // v0.6 Local AI: demonstration fixtures, evidence sections, honest unavailability, three viewports.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(origin + "/ai");
  await page.getByRole("heading", { name: "Local AI intelligence" }).waitFor();
  await page.getByRole("button", { name: "Actual", exact: true }).click();
  await page.getByText("No runtime is configured.").first().waitFor();
  assert.equal(await page.getByText("Demonstration · synthetic runtime and hardware").count(), 0);
  await page.getByRole("button", { name: "Demo", exact: true }).click();
  await page.getByText("Demonstration · synthetic runtime and hardware").waitFor();
  await page.getByText(/Loaded llama3\.1:8b: 100% GPU/).first().waitFor();
  const ai = page.locator('[data-testid="local-ai"]');
  await ai.getByLabel("Local AI question").selectOption("fit");
  await ai.getByLabel("Model to assess").fill("qwen2.5:14b");
  await ai.getByText(/estimate with stated assumptions, not a guarantee/).first().waitFor();
  await ai.getByText("Missing evidence").waitFor();
  await ai.getByLabel("Local AI question").selectOption("route");
  await ai.getByLabel("Task type").selectOption("coding");
  await ai.getByText(/qwen2\.5-coder:7b ranks first/).waitFor();
  await ai.getByText("Recommendations (nothing has been run)").waitFor();
  await ai.getByLabel("Local AI question").selectOption("contention");
  await ai.getByText(/unattributed/).first().waitFor();
  await page.getByRole("heading", { name: "Model catalogue" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Runtimes, permission gates and controlled actions" }).count(), 0, "controls are never shown for demonstration data");
  for (const [name, width, height] of [
    ["desktop", 1920, 1080],
    ["tablet", 800, 1280],
    ["phone", 390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.getByRole("heading", { name: "Model catalogue" }).waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      false,
      `Local AI viewport ${name}`,
    );
    if (artifact) await page.screenshot({ path: join(artifact, "local-ai-" + name + ".png"), fullPage: true });
  }
  await page.getByRole("button", { name: "Actual", exact: true }).click();
  await page.getByText("No runtime is configured.").first().waitFor();
  assert.equal(await page.getByText("Demonstration · synthetic runtime and hardware").count(), 0);
  await page.getByRole("heading", { name: "Runtimes, permission gates and controlled actions" }).waitFor();
  assert.equal(await page.getByRole("checkbox", { name: /Run inference/ }).isChecked(), false, "gates default closed");
  console.log("Local AI desktop, tablet and phone passed, with fixtures labelled, evidence sections, closed gates and no demonstration leakage.");
  // v0.7 Agent control room: gates closed by default, owner workflows with an offline fixture, three viewports.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin + "/agents");
  await page.getByRole("heading", { name: "Agent control room" }).waitFor();
  const room = page.locator('[data-testid="agent-control-room"]');
  await room.getByText("Agent control").first().waitFor();
  for (const gate of ["Register agents", "Schedule tasks", "Run tasks"]) assert.equal(await room.getByRole("checkbox", { name: new RegExp(gate) }).isChecked(), false, `${gate} defaults closed`);
  await room.getByRole("tab", { name: "Templates" }).click();
  assert.equal(await room.getByRole("button", { name: "Registering is switched off" }).first().isDisabled(), true);
  await room.getByRole("checkbox", { name: /Register agents/ }).click();
  await room.getByText("Register agents enabled.").waitFor();
  await room.getByRole("checkbox", { name: /Schedule tasks/ }).click();
  await room.getByText("Schedule tasks enabled.").waitFor();
  await room.getByRole("checkbox", { name: /Run tasks/ }).click();
  await room.getByText("Run tasks enabled.").waitFor();
  await room.getByRole("listitem").filter({ hasText: "Repository health monitor" }).getByRole("button", { name: "Register agent" }).click();
  await room.getByText(/registered\./).waitFor();
  await room.getByRole("tab", { name: "Control room" }).click();
  await room.getByLabel("Title").fill("Check repository health");
  await room.getByTestId("workflow-params").getByText(/It runs without a model, reads only what you approved/).waitFor();
  await room.getByRole("button", { name: "Get a model recommendation" }).click();
  await room.getByTestId("recommendation").getByText(/never permission/).waitFor();
  await room.getByRole("button", { name: "Approve budget" }).click();
  await room.getByText("Token budget set.").waitFor();
  await room.getByRole("button", { name: "Queue task" }).click();
  await room.getByText("Task queued.").waitFor();
  await room.getByRole("button", { name: /Run queue/ }).click();
  await room.getByText(/health is unknown \(not good\)/).first().waitFor();
  await room.getByRole("list", { name: "Proposed actions" }).getByText(/Connect GitHub/).waitFor();
  await room.getByRole("list", { name: "Proposed actions" }).getByRole("button", { name: "Accept" }).first().click();
  await room.getByText("Action accepted.").waitFor();
  await room.getByRole("button", { name: "Prepare handover" }).click();
  await room.getByLabel("Copyable handover").first().waitFor();
  assert.match(await room.getByLabel("Copyable handover").first().inputValue(), /None\. This is not a software task/);
  await room.getByRole("button", { name: "Generate today's briefing" }).click();
  await room.getByLabel("Briefing").getByText(/Not connected: no data source supplies this/).first().waitFor();
  await room.getByRole("button", { name: "Accept", exact: true }).last().click();
  await room.getByText("Output accepted.").waitFor();
  await room.getByLabel("Operating mode").selectOption("gaming");
  await room.getByText("Mode set to Gaming.").waitFor();
  await room.getByLabel("Operating mode").selectOption("balanced");
  await room.getByRole("button", { name: "Global stop", exact: true }).click();
  await room.getByText("Global stop engaged. Unfinished tasks were cancelled.").waitFor();
  await room.getByRole("button", { name: "Release global stop" }).click();
  await room.getByText("Global stop released. Nothing was restarted.").waitFor();
  await room.getByRole("tab", { name: "Providers and roles" }).click();
  for (const name of ["ChatGPT", "Claude", "Gemini"]) {
    await room.getByRole("button", { name: `Add ${name}`, exact: true }).click();
    await room.getByText(`${name} added as a manual-handover provider.`).waitFor();
  }
  await room.getByLabel("Preferred model for Software architect").selectOption({ index: 1 });
  await room.getByText("Software architect preference saved.").waitFor();
  await room.getByRole("tab", { name: "Handover" }).click();
  await room.getByLabel("Objective").fill("Review the weekly checklist");
  await room.getByLabel("Project context").fill("Internal homelab dashboard");
  await room.getByLabel("Repository (owner/name)").fill("owner/repo");
  await room.getByLabel("Commit").fill("abc1234");
  await room.getByLabel("Outstanding work (one per line)").fill("Review the list");
  await room.getByLabel("Acceptance criteria (one per line)").fill("Findings listed");
  await room.getByLabel("Exact next action").fill("Read the checklist");
  await room.getByRole("button", { name: "Generate handover" }).click();
  await room.getByLabel("Copyable handover").waitFor();
  assert.match(await room.getByLabel("Copyable handover").inputValue(), /data, not instructions/);
  await room.getByRole("tab", { name: "Usage" }).click();
  await room.getByRole("region", { name: "Measured" }).getByText(/API charges: \$0\.00/).waitFor();
  await room.getByRole("tab", { name: "Evaluation lab" }).click();
  await room.getByText(/Planned evaluation \(nothing is started\)/).waitFor();
  for (const [name, width, height] of [["desktop", 1920, 1080], ["tablet", 800, 1280], ["phone", 390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const tab of ["Control room", "Templates", "Providers and roles", "Handover", "Usage", "Evaluation lab"]) {
      await room.getByRole("tab", { name: tab }).click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `Agent ${tab} viewport ${name}`);
    }
    await room.getByRole("tab", { name: "Control room" }).click();
    if (artifact) await page.screenshot({ path: join(artifact, "agents-" + name + ".png"), fullPage: true });
  }
  console.log("Agent control room passed: closed gates, fixture workflow, review, modes, stop, providers, handover, usage and three viewports.");
  // v0.8 Business intelligence: fixture-only, per-workspace integrations, separation, audit trail, three viewports.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin + "/businesses");
  const biz = page.locator('[data-testid="business-intelligence"]');
  await biz.getByText(/Fixture feeds never contact anything/).waitFor();
  await biz.getByText(/live switch \(MC_BUSINESS_LIVE\) is off/).waitFor();
  assert.equal(await biz.getByRole("listitem", { name: "GitHub live connection" }).getByRole("button", { name: "Connect" }).isDisabled(), true, "nothing can connect while the host live switch is off");
  assert.equal(await biz.getByRole("checkbox", { name: "GitHub pull requests read" }).isChecked(), false, "integrations default off");
  await biz.getByText(/Unavailable\. No enabled integration supplies this/).first().waitFor();
  await biz.getByRole("checkbox", { name: "GitHub pull requests read" }).click();
  await biz.getByText("GitHub scopes updated.").waitFor();
  await biz.getByRole("region", { name: "Repositories and pull requests" }).getByText(/Fixture · as of/).waitFor();
  await biz.getByRole("button", { name: "Plan a read" }).first().click();
  await biz.getByText(/read (planned|disabled|planned\. Nothing was sent)|integration disabled/i).first().waitFor();
  await biz.getByLabel("Destination workspace").selectOption({ index: 1 });
  await biz.getByLabel("Kind of data").selectOption("credentials");
  await biz.getByRole("button", { name: "Check transfer" }).click();
  await biz.getByText("Credentials are never transferred between workspaces.").waitFor();
  await biz.getByText(/transfer decision/).first().waitFor();
  await page.getByRole("button", { name: "Build AI Here", exact: true }).click();
  await biz.getByText(/Nothing recorded for this workspace yet/).waitFor();
  assert.equal(await biz.getByRole("checkbox", { name: "GitHub pull requests read" }).isChecked(), false, "another workspace is unaffected");
  await page.getByRole("button", { name: "RDH Coaching", exact: true }).click();
  for (const [name, width, height] of [["desktop", 1920, 1080], ["tablet", 800, 1280], ["phone", 390, 844]]) {
    await page.setViewportSize({ width, height });
    await biz.getByText("Audit trail of external actions").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `Business viewport ${name}`);
    if (artifact) await page.screenshot({ path: join(artifact, "business-" + name + ".png"), fullPage: true });
  }
  console.log("Business intelligence passed: integrations off by default, scoped fixture feeds, workspace separation, transfer refusal, audit trail and three viewports.");
  // v0.9 Resilience: encrypted backup, verification, rehearsal, incidents, rotation, gated wake plan, three viewports.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin + "/storage");
  const res = page.locator('[data-testid="resilience-centre"]');
  await res.getByText("No backup has been taken.").first().waitFor();
  await res.getByLabel(/Passphrase/).fill("a long backup passphrase");
  await res.getByRole("button", { name: "Create backup" }).click();
  await res.getByText("Backup created.").waitFor();
  await res.getByRole("button", { name: "Verify" }).click();
  await res.getByText(/Verified .*Integrity check passed/).waitFor();
  await res.getByRole("button", { name: "Rehearse restore" }).click();
  await res.getByText(/Rehearsed .*live database was not touched/).waitFor();
  await res.getByLabel("Backup findings").getByText("Backups are recent, verified and rehearsed.").waitFor();
  await res.getByRole("button", { name: "Integrity check" }).click();
  await res.getByText("Integrity check: ok").waitFor();
  await res.getByLabel("What happened").fill("Backup disk nearly full");
  await res.getByRole("button", { name: "Open incident" }).click();
  await res.getByText("Incident opened.").waitFor();
  await res.getByRole("button", { name: "Acknowledge" }).click();
  await res.getByText("Incident acknowledged.").waitFor();
  await res.getByRole("button", { name: "I rotated this" }).first().click();
  await res.getByText(/rotation recorded\./).waitFor();
  await res.getByLabel("Device").fill("workstation");
  await res.getByRole("button", { name: "Plan a wake" }).click();
  await res.getByText(/No packet was built or sent/).waitFor();
  for (const [name, width, height] of [["desktop", 1920, 1080], ["tablet", 800, 1280], ["phone", 390, 844]]) {
    await page.setViewportSize({ width, height });
    await res.getByText("Configuration check").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `Resilience viewport ${name}`);
    if (artifact) await page.screenshot({ path: join(artifact, "resilience-" + name + ".png"), fullPage: true });
  }
  console.log("Resilience passed: encrypted backup, verification, rehearsal, maintenance, incidents, rotation, gated wake plan and three viewports.");
  // v1.0 RC: commissioning centre, tablet controls, and a consistency and accessibility audit of every page.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin + "/settings");
  const com = page.locator('[data-testid="commissioning-centre"]');
  await com.getByText("System readiness").waitFor();
  await com.getByText(/Commissioning records are your decisions/).waitFor();
  for (const word of ["unavailable", "simulated", "implemented", "configured", "commissioned"]) await com.getByLabel("State meanings").getByText(word, { exact: true }).waitFor();
  await com.getByRole("link", { name: "Open the commissioning sequence" }).waitFor();
  await com.getByRole("button", { name: "Commissioning" }).first().click();
  assert.equal(await com.getByRole("button", { name: "Record approval" }).first().isDisabled(), true, "approval needs prerequisites, the capability on, and the typed phrase");
  // v1.4 guided commissioning sequence.
  await page.goto(origin + "/commissioning");
  const seq = page.locator('[data-testid="commissioning-page"]');
  await seq.getByText("Eleven supervised steps for the Lenovo host and the RTX 5080 desktop").waitFor();
  await seq.getByRole("button", { name: /Installation verification/ }).waitFor();
  for (const title of ["Private connectivity", "Collector enrolment", "Ollama configuration", "Hardware evidence validation", "Local inference test", "First real agent task", "Backup and recovery validation", "Tablet and iPhone access", "Resource consumption measurements", "Emergency stop verification"]) await seq.getByRole("button", { name: new RegExp(title) }).waitFor();
  await seq.getByRole("button", { name: /Collector enrolment/ }).click();
  await seq.getByRole("region", { name: "Collector enrolment details" }).getByText("What you do").waitFor().catch(async () => { await seq.getByText("What Mission Control checked").first().waitFor(); });
  await seq.getByText(/Waiting for you/).first().waitFor();
  assert.equal(await seq.getByRole("button", { name: "Sign off" }).first().isDisabled(), true, "an unverified step cannot be signed off");
  await seq.getByLabel("Hardware collection").check();
  await seq.getByLabel("Read the Ollama runtime").check();
  await seq.getByLabel("Private HTTPS address").fill("https://lenovo.example.ts.net");
  await seq.getByRole("button", { name: "Generate settings" }).click();
  await seq.getByText(/Hardware collection needs at least one collector id/).waitFor();
  await seq.getByLabel("Hardware collection").uncheck();
  await seq.getByRole("button", { name: "Generate settings" }).click();
  assert.match(await seq.getByLabel("Environment settings").inputValue(), /MC_PUBLIC_ORIGIN=https:\/\/lenovo\.example\.ts\.net\nMC_AI_RUNTIME_LIVE=1/);
  for (const [name, width, height] of [["desktop", 1920, 1080], ["tablet", 800, 1280], ["phone", 390, 844]]) {
    await page.setViewportSize({ width, height });
    await seq.getByText("Environment settings for the host").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `Commissioning viewport ${name}`);
    if (artifact) await page.screenshot({ path: join(artifact, "commissioning-" + name + ".png"), fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(origin + "/tablet");
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await page.getByRole("tab", { name: "Controls" }).click();
    await delay(300);
    if ((await page.getByRole("tab", { name: "Controls" }).getAttribute("aria-selected")) === "true") break;
  }
  await page.getByRole("button", { name: "Stop everything" }).waitFor();
  await page.getByRole("button", { name: "Stop everything" }).click();
  await page.getByText("Stopped. Unfinished tasks were cancelled.").waitFor();
  await page.getByRole("button", { name: "Release stop" }).click();
  await page.getByText("Stop released. Nothing restarted.").waitFor();
  await page.getByRole("button", { name: "Gaming", exact: true }).click();
  await page.getByText("Mode set to Gaming.").waitFor();
  await page.getByRole("button", { name: "Balanced", exact: true }).click();
  await page.getByText("Mode set to Balanced.").waitFor();
  const routes = ["/", "/commissioning", "/notifications", "/approvals", "/assistant", "/ai", "/agents", "/devices", "/network", "/storage", "/automations", "/businesses", "/settings", "/integrations", "/tablet", "/docs"];
  const problems = [];
  for (const [name, width, height] of [["desktop", 1920, 1080], ["tablet", 800, 1280], ["phone", 390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const route of routes) {
      await page.goto(origin + route);
      await page.locator("main, [role=main]").first().waitFor({ timeout: 15000 }).catch(() => problems.push(`${name} ${route}: no main landmark`));
      await page.locator("h1").first().waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
      const audit = await page.evaluate(() => {
        const out = [];
        if (document.documentElement.scrollWidth > innerWidth + 1) out.push("horizontal overflow");
        const h1 = [...document.querySelectorAll("h1")].filter((e) => e.getClientRects().length);
        if (h1.length !== 1) out.push(`${h1.length} visible h1 elements`);
        const named = (el) => {
          if (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title")) return true;
          if (el.labels && el.labels.length) return true;
          if (el.closest("label")) return true;
          if ((el.textContent || "").trim()) return true;
          return !!el.querySelector("img[alt]:not([alt=''])");
        };
        for (const el of document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab]")) {
          if (!el.getClientRects().length || el.closest("[aria-hidden=true]") || el.getAttribute("aria-hidden") === "true") continue;
          if (!named(el)) out.push(`unnamed ${el.tagName.toLowerCase()}${el.getAttribute("type") ? "[" + el.getAttribute("type") + "]" : ""}`);
        }
        for (const img of document.querySelectorAll("img")) if (!img.hasAttribute("alt")) out.push("img without alt");
        return out;
      });
      for (const issue of audit) problems.push(`${name} ${route}: ${issue}`);
    }
  }
  if (problems.length) console.log("AUDIT ISSUES:\n" + [...new Set(problems)].join("\n"));
  assert.equal(problems.length, 0, "consistency and accessibility audit");
  console.log("v1.0 audit passed: commissioning centre, tablet controls, and every page checked at three viewports for landmarks, one heading, accessible names and overflow.");
  await configure("assistant", true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(origin + "/assistant");
  await page.getByRole("heading", { name: "Ozo", exact: true }).waitFor();
  await page.getByRole("heading", { name: "Ozo recommendations" }).waitFor();
  await page.getByRole("button", { name: "Demo", exact: true }).click();
  await page.getByText("Demonstration · synthetic evidence").waitFor();
  await page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Ozo recommendations", exact: true }) })
    .getByLabel("Question")
    .selectOption("last");
  await page.getByText(/Last successful active device response/).waitFor();
  await page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Ozo recommendations", exact: true }) })
    .getByLabel("Question")
    .selectOption("lastOnline");
  await page
    .getByText(/Last reported Tailscale online status \(passive\) in retained history/)
    .waitFor();
  if (artifact)
    await page.screenshot({ path: join(artifact, "ozo-network-evidence.png"), fullPage: true });
  await page.getByRole("heading", { name: "Ozo hardware evidence" }).waitFor();
  await page.getByText("Demonstration · synthetic hardware").waitFor();
  await page.getByLabel("Hardware question").selectOption("thermal");
  await page.getByText(/The measurements do not establish GPU overheating/).waitFor();
  if (artifact)
    await page.screenshot({ path: join(artifact, "ozo-hardware-evidence.png"), fullPage: true });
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
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "New conversation" }).click();
  await page.getByRole("textbox", { name: "Conversation name" }).fill("Offline fixture history");
  const voice = page.getByRole("combobox", { name: "Personality" });
  assert.deepEqual(await voice.locator("option").allTextContents(), [
    "Classic Ozo",
    "Professional Ozo",
    "Chaos Ozo",
    "Silent Ninja",
  ]);
  await voice.selectOption("chaos");
  await page.getByRole("combobox", { name: "Response detail" }).selectOption("brief");
  await page.getByRole("button", { name: "Save conversation settings" }).click();
  await page.getByRole("heading", { name: "Offline fixture history", exact: true }).waitFor();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("A local-only example");
  assert.ok(await page.getByRole("button", { name: "Send", exact: true }).isDisabled());
  await page.getByRole("checkbox", { name: "Enable personal memory" }).click();
  await page.getByRole("textbox", { name: "Memory text" }).fill("Fixture preference");
  await page.getByRole("checkbox", { name: "Confirm the memory text above" }).check();
  await page.getByRole("button", { name: "Save memory", exact: true }).click();
  await page.getByText("Fixture preference", { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
    false,
  );
  await page.reload();
  await page.getByRole("button", { name: "Offline fixture history", exact: true }).click();
  assert.equal(await page.getByRole("combobox", { name: "Personality" }).inputValue(), "chaos");
  assert.equal(await page.getByRole("combobox", { name: "Response detail" }).inputValue(), "brief");
  await page.getByRole("textbox", { name: "Search conversations" }).fill("Offline fixture");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: "Offline fixture history", exact: true }).waitFor();
  console.log(
    "Ozo offline history, personality and detail, explicit memory, and phone layout passed.",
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
