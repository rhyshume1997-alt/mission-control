// The audit runner. Pulls queued audits from Mission Control with its own credential, one at a time, runs Lighthouse in a
// child process with a timeout and a memory limit, and sends back a short summary. It never listens on a port.
//
//   MC_URL                          Mission Control's address (default http://127.0.0.1:8080)
//   MC_GROWTH_RUNNER_TOKEN_FILE     a file holding the runner credential (preferred), or
//   MC_GROWTH_RUNNER_TOKEN          the credential itself
//   MC_GROWTH_CHROME                optional path to Chrome or Edge
//   node runner.mjs --once          take at most one audit, then exit (use this with heavy.sh)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkTarget, finalAddressOk, runChild } from "./runner-lib.mjs";

const base = process.env.MC_URL || "http://127.0.0.1:8080";
const token = (process.env.MC_GROWTH_RUNNER_TOKEN_FILE ? readFileSync(process.env.MC_GROWTH_RUNNER_TOKEN_FILE, "utf8") : process.env.MC_GROWTH_RUNNER_TOKEN || "").trim();
if (!/^gc-[a-f0-9]{16}\.[A-Za-z0-9_-]{43}$/.test(token)) { console.error("No runner credential. Set MC_GROWTH_RUNNER_TOKEN_FILE."); process.exit(2); }
const once = process.argv.includes("--once");
const child = fileURLToPath(new URL("./run-audit.mjs", import.meta.url));

async function api(path, body) {
  const res = await fetch(new URL(`/api/v1/growth/runner/${path}`, base), { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Mission Control answered ${res.status}`);
  return res.json();
}

async function takeOne() {
  const { job } = await api("claim", {});
  if (!job) return false;
  console.log(`audit ${job.auditId}: starting`);
  const target = await checkTarget(job.url);
  const outcome = target.ok ? await runChild(child, [target.url, target.host, target.ip], { timeoutMs: Math.max(60_000, job.deadlineMs - 60_000) }) : target;
  if (outcome.ok) { const after = await finalAddressOk(outcome.summary?.finalUrl ?? "", target.host); if (!after.ok) { outcome.ok = false; outcome.reason = after.reason; delete outcome.summary; } }
  if (outcome.ok) await api("complete", { auditId: job.auditId, summary: outcome.summary });
  else await api("fail", { auditId: job.auditId, reason: outcome.reason });
  console.log(`audit ${job.auditId}: ${outcome.ok ? "done" : "failed"}`);
  return true;
}

for (;;) {
  try { const worked = await takeOne(); if (once) break; if (worked) continue; } catch (error) { console.error(String(error.message ?? error)); if (once) process.exit(1); }
  await new Promise((r) => setTimeout(r, 30_000));
}
