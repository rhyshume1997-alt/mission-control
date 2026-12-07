// Child process: one Lighthouse run against one public address. Prints one JSON line: {ok:true,summary} or {ok:false,reason}.
// Started only by runner.mjs, which has already checked the address and sets the timeout and memory limit.
import { summariseLighthouse } from "../../src/lib/mission/growth/audit-summary.ts";
import { chromeNetworkFlags, hostResolverRules } from "./runner-lib.mjs";

const url = process.argv[2];
const desktop = process.argv.includes("--desktop");
const host = process.argv[3];
const ip = process.argv[4];
const say = (o) => { process.stdout.write(JSON.stringify(o) + "\n"); };
let chrome;
try {
  const [{ default: lighthouse }, { launch }] = await Promise.all([import("lighthouse"), import("chrome-launcher")]);
  chrome = await launch({
    chromePath: process.env.MC_GROWTH_CHROME || undefined,
    chromeFlags: ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", "--disable-background-networking", "--mute-audio", "--disable-dev-shm-usage", hostResolverRules(host, ip), ...chromeNetworkFlags],
  });
  const result = await lighthouse(url, { port: chrome.port, output: "json", logLevel: "error", onlyCategories: ["performance", "accessibility", "seo", "best-practices"], maxWaitForLoad: 45000, formFactor: desktop ? "desktop" : "mobile", screenEmulation: desktop ? { disabled: true } : undefined });
  if (!result?.lhr || result.lhr.runtimeError) say({ ok: false, reason: String(result?.lhr?.runtimeError?.message ?? "Lighthouse gave no result.").slice(0, 300) });
  else say({ ok: true, summary: summariseLighthouse(result.lhr) });
} catch (error) {
  say({ ok: false, reason: String(error?.message ?? "Lighthouse failed.").slice(0, 300) });
} finally {
  try { await chrome?.kill(); } catch { /* the runner ends the process tree if this fails */ }
  process.exit(0);
}
