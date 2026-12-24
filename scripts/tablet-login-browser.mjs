// Browser acceptance for the tablet login: the owner makes it on Settings, the tablet signs in with it and can only look.
//   node scripts/tablet-login-browser.mjs <screenshot dir> [port]
// Starts its own dev server on a throwaway data folder with a made-up password, and stops it at the end.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
const [dir = "tablet-login", port = "5671"] = process.argv.slice(2);
fs.mkdirSync(dir, { recursive: true });
const base = `http://127.0.0.1:${port}`;
const owner = { email: "operator@localhost", password: randomBytes(12).toString("hex") };
const secret = randomBytes(12).toString("hex");
const data = fs.mkdtempSync(path.join(os.tmpdir(), "tablet-login-browser-"));
const server = spawn(process.execPath, ["scripts/with-app-env.mjs", process.execPath, "node_modules/vite/bin/vite.js", "dev", "--host", "127.0.0.1", "--port", port, "--strictPort"], { stdio: "ignore", env: { ...process.env, MC_DATA_DIR: data, MC_OPERATOR_EMAIL: owner.email, MC_OPERATOR_PASSWORD: owner.password, MC_PREVIEW_SESSION: "0" } });
const problems = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "BAD "} ${what}`); if (!ok) problems.push(what); };
let b;
try {
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/api/v1/health`).then((r) => r.ok, () => false)) break;
    if (i > 80) throw new Error("the server did not start");
    await new Promise((r) => setTimeout(r, 500));
  }
  b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_EXE, channel: process.env.PW_CHANNEL });
  const page = async (width, height) => {
    const p = await (await b.newContext({ viewport: { width, height }, hasTouch: width < 1400, locale: "en-GB" })).newPage();
    p.setDefaultTimeout(15000);
    p.on("response", (r) => { if (r.url().includes("/api/v1/tablet/login") && !r.ok()) console.log(`     ${r.request().method()} tablet/login ${r.status()}`); });
    p.on("pageerror", (e) => problems.push(e.message));
    p.on("dialog", (d) => void d.accept());
    return p;
  };
  const pc = await page(1500, 950);
  await pc.goto(`${base}/settings`);
  await pc.getByText("Sign in on Settings to sync this browser").first().waitFor(); // the page is live: typing sticks
  await pc.getByLabel("Email", { exact: true }).fill(owner.email);
  await pc.getByLabel("Password", { exact: true }).fill(owner.password);
  await pc.getByRole("button", { name: "Sign in", exact: true }).click();
  await pc.getByText("Not set up yet.").waitFor();
  await pc.getByLabel("Tablet password").fill(owner.password);
  await pc.getByRole("button", { name: "Create tablet login" }).click();
  await pc.getByText("That is your own password").waitFor();
  await pc.getByLabel("Tablet password").fill(secret);
  await pc.getByRole("button", { name: "Create tablet login" }).click();
  await pc.getByText("No tablet is signed in.").waitFor();
  check(true, "the owner makes the login; their own password is refused");
  await pc.getByTestId("tablet-login-state").scrollIntoViewIfNeeded();
  await pc.screenshot({ path: path.join(dir, "settings.png") });

  const tab = await page(1340, 800);
  await tab.goto(`${base}/kiosk?mode=glance`);
  const box = tab.getByLabel("Tablet password");
  await box.waitFor();
  await tab.screenshot({ path: path.join(dir, "signed-out.png") });
  check(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight), "the sign-in box fits the tablet");
  await box.fill("not-the-password");
  await tab.getByRole("button", { name: "Sign in", exact: true }).click();
  await tab.getByText("was not accepted").waitFor();
  await box.fill(secret);
  await tab.getByRole("button", { name: "Sign in", exact: true }).click();
  await tab.getByText("Connected", { exact: true }).waitFor();
  await tab.getByRole("button", { name: "Sign out" }).waitFor();
  check((await box.count()) === 0 && (await tab.getByRole("button", { name: "Universe" }).count()) === 0, "signed in: live readings, no sign-in box, no Universe button");
  await tab.screenshot({ path: path.join(dir, "signed-in.png") });
  await Promise.all(["/", "/approvals", "/settings", "/kiosk", "/universe"].map(async (to) => {
    const p = await tab.context().newPage();
    await p.goto(base + to);
    await p.waitForURL(/\/kiosk\?mode=glance/, { timeout: 25000 }).then(() => check(true, `${to} goes to Glance`), () => check(false, `${to} goes to Glance (${p.url()})`));
    await p.close();
  }));
  await tab.reload();
  await tab.getByText("Connected", { exact: true }).waitFor();
  check(true, "still signed in after a reload");

  await pc.reload();
  await pc.getByText("Signed in on 1 device.").waitFor();
  await pc.getByRole("button", { name: "Remove", exact: true }).click();
  await pc.getByText("Not set up yet.").waitFor();
  await box.waitFor({ timeout: 25000 });
  check(true, "removing it on the PC signs the tablet out by itself");
  const phone = await page(390, 844);
  await phone.goto(`${base}/kiosk?mode=glance`);
  await phone.getByLabel("Tablet password").waitFor();
  await phone.screenshot({ path: path.join(dir, "phone.png") });
  const wide = await phone.evaluate(() => (document.documentElement.scrollWidth <= innerWidth ? [] : [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => `${e.tagName}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`).slice(0, 6)));
  check(wide.length === 0, `the sign-in box fits a phone ${wide.join(", ")}`.trim());
} catch (e) {
  problems.push(e.message.split("\n").slice(0, 3).join(" "));
  let n = 0;
  for (const c of b?.contexts() ?? []) for (const p of c.pages()) await p.screenshot({ path: path.join(dir, `failed-${++n}.png`) }).catch(() => {});
}
finally {
  await b?.close();
  const gone = new Promise((r) => server.once("exit", r));
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" }); else server.kill();
  await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
  try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { console.log(`left behind: ${data}`); }
}
if (problems.length) { console.log(problems.join("\n")); process.exit(1); }
console.log("TABLET-LOGIN-OK");
