import { lookup } from "node:dns/promises";
import { spawn, spawnSync } from "node:child_process";
import { checkAuditUrl, isPrivateAddress } from "../../src/lib/mission/growth/audit-url.ts";

/**
 * Resolves the audit target and refuses anything that is not a public address. Returns the checked URL, the host and the one
 * address the browser will be allowed to use (it is pinned with hostResolverRules, so a later DNS change cannot move it).
 */
export async function checkTarget(rawUrl, resolve = (host) => lookup(host, { all: true })) {
  const checked = checkAuditUrl(rawUrl);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  let addresses;
  try { addresses = await resolve(checked.host); } catch { return { ok: false, reason: "The site name did not resolve." }; }
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) return { ok: false, reason: "The site name resolves to an address inside a private network." };
  const first = addresses.find((a) => !a.address.includes(":")) ?? addresses[0];
  return { ok: true, url: checked.url, host: checked.host, ip: first.address };
}

/**
 * Flags that stop Chrome using a proxy (which could resolve names itself or reach a private address for it) or WebRTC
 * (which could send UDP to a local address), so the host-resolver rule is the only way out.
 */
export const chromeNetworkFlags = ["--no-proxy-server", "--proxy-bypass-list=*", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"];

/** The Chrome flag that lets the browser reach exactly one name at exactly one checked address, and nothing else (IP literals included). */
export function hostResolverRules(host, ip) {
  if (!/^[a-z0-9.-]+$/.test(host) || isPrivateAddress(ip)) throw new Error("refused");
  const target = ip.includes(":") ? `[${ip}]` : ip;
  return `--host-resolver-rules=MAP ${host} ${target}, MAP * ~NOTFOUND`;
}

/**
 * After a run: discard the result unless it ended on the address that was checked, and the name still resolves publicly now.
 * Catches a redirect to another name or to an IP literal (private or not) and a name whose DNS changed during the run.
 */
export async function finalAddressOk(finalUrl, host, resolve = (h) => lookup(h, { all: true })) {
  let u;
  try { u = new URL(finalUrl); } catch { return { ok: false, reason: "The audit did not report where it ended." }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, reason: "The audit ended on an address that is not a web page." };
  const finalHost = u.hostname.toLowerCase().replace(/[.]$/, "");
  if (finalHost !== host) return { ok: false, reason: `The site redirected to ${finalHost.slice(0, 80)}, which was not checked. The result was discarded. Add that address instead if it is the real site.` };
  let addresses;
  try { addresses = await resolve(host); } catch { return { ok: false, reason: "The site name no longer resolves, so the result was discarded." }; }
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) return { ok: false, reason: "The site name now resolves to a private address, so the result was discarded." };
  return { ok: true };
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
