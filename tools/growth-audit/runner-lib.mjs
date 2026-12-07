import { lookup } from "node:dns/promises";
import { spawn, spawnSync } from "node:child_process";
import { checkAuditUrl, isPrivateAddress } from "../../src/lib/mission/growth/audit-url.ts";

/** Resolves the audit target and refuses anything that is not a public address. Returns the checked URL or a reason. */
export async function checkTarget(rawUrl, resolve = (host) => lookup(host, { all: true })) {
  const checked = checkAuditUrl(rawUrl);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  let addresses;
  try { addresses = await resolve(checked.host); } catch { return { ok: false, reason: "The site name did not resolve." }; }
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) return { ok: false, reason: "The site name resolves to an address inside a private network." };
  return { ok: true, url: checked.url };
}

function killTree(child) {
  if (!child.pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGKILL");
}

/**
 * Runs one child process with a wall-clock timeout, an output cap and a memory limit for its JavaScript heap. The whole
 * process tree is ended on timeout, so a stuck browser never outlives its audit. Resolves; never rejects.
 */
export function runChild(script, args, { timeoutMs, maxOutputBytes = 512 * 1024, heapMb = 1024, env = {} }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, script, ...args], { stdio: ["ignore", "pipe", "ignore"], env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA, ...env }, windowsHide: true });
    let out = "";
    let bytes = 0;
    let settled = false;
    const done = (result) => { if (settled) return; settled = true; clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => { killTree(child); done({ ok: false, reason: "The audit ran out of time and was stopped." }); }, timeoutMs);
    child.stdout.on("data", (d) => {
      bytes += d.length;
      if (bytes > maxOutputBytes) { killTree(child); done({ ok: false, reason: "The audit produced too much output and was stopped." }); return; }
      out += d.toString("utf8");
    });
    child.on("error", () => done({ ok: false, reason: "The audit could not start." }));
    child.on("close", (code) => {
      const last = out.trim().split("\n").at(-1) ?? "";
      try {
        const parsed = JSON.parse(last);
        if (parsed && parsed.ok === true && parsed.summary) return done({ ok: true, summary: parsed.summary });
        return done({ ok: false, reason: String(parsed?.reason ?? "The audit failed.").slice(0, 300) });
      } catch { return done({ ok: false, reason: code === 0 ? "The audit gave no result." : `The audit stopped with exit code ${code}.` }); }
    });
  });
}
