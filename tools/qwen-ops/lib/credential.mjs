// The Qwen Ops worker's Mission Control credential, encrypted with Windows DPAPI for the current user. Only this Windows
// account on this machine can decrypt it; the file alone is useless elsewhere. The secret passes through standard input
// and output only (never a command line or an environment variable), and is never logged or printed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "./config.mjs";

export const CREDENTIAL_FILE = join(ROOT, "state", "mission-control.credential");
// Not a secret: it ties the encrypted blob to this purpose, so another program's DPAPI blob cannot be swapped in.
const ENTROPY = "qwen-ops/mission-control/v1";

const PROTECT = `Add-Type -AssemblyName System.Security
$in = [Console]::In.ReadToEnd()
$e = [Text.Encoding]::UTF8.GetBytes('${ENTROPY}')
$b = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($in), $e, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($b))`;
const UNPROTECT = `Add-Type -AssemblyName System.Security
$in = [Console]::In.ReadToEnd().Trim()
$e = [Text.Encoding]::UTF8.GetBytes('${ENTROPY}')
$b = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($in), $e, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Text.Encoding]::UTF8.GetString($b))`;

function powershell(script, input) {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { input, encoding: "utf8", windowsHide: true, timeout: 30_000, stdio: ["pipe", "pipe", "ignore"] });
}

export const protect = (plain) => powershell(PROTECT, plain).trim();
export const unprotect = (blob) => powershell(UNPROTECT, blob);

const SHAPE = (c) => c && typeof c.url === "string" && /^https?:\/\//.test(c.url) && /^ow-[a-z0-9]{6,40}$/.test(c.workerId ?? "") && /^[A-Za-z0-9_-]{32,128}$/.test(c.secret ?? "");

/** Stores { url, workerId, secret }, encrypted. Written to a temporary file first, then moved into place. */
export function saveCredential(credential, file = CREDENTIAL_FILE) {
  if (process.platform !== "win32") throw new Error("the credential is stored with Windows DPAPI; this needs Windows");
  if (!SHAPE(credential)) throw new Error("the credential does not have the expected shape");
  mkdirSync(dirname(file), { recursive: true });
  const blob = protect(JSON.stringify({ url: credential.url, workerId: credential.workerId, secret: credential.secret }));
  writeFileSync(`${file}.tmp`, blob, { encoding: "utf8", mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** Returns { url, workerId, secret } or null when there is no stored credential. Throws if it cannot be decrypted. */
export function loadCredential(file = CREDENTIAL_FILE) {
  if (!existsSync(file)) return null;
  const parsed = JSON.parse(unprotect(readFileSync(file, "utf8")));
  if (!SHAPE(parsed)) throw new Error("the stored credential does not have the expected shape");
  return parsed;
}
