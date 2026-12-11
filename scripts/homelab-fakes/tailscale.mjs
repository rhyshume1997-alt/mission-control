// A stand-in for `tailscale serve` that keeps Serve's setup as JSON in ts.json, so tests can compare the whole setup
// before and after. Scenario knobs: SC_STATUS_FAIL (before|after), SC_PUBLISH_FAILS, SC_PUBLISH_MUTATES (funnel|clobber),
// SC_OFF_FAILS, SC_RACE_AFTER_PUBLISH (an extra entry appears right after publishing).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const dir = process.env.SC_DIR;
const p = `${dir}/ts.json`;
const calls = `${dir}/ts-calls.log`;
const env = process.env;
const args = process.argv.slice(2);
const cur = existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : JSON.parse(env.SC_BEFORE ?? "{}");
const save = () => writeFileSync(p, JSON.stringify(cur));
const log = () => writeFileSync(calls, (existsSync(calls) ? readFileSync(calls, "utf8") : "") + args.join(" ") + "\n");
log();
const published = existsSync(`${dir}/ts-published`);
if (args[0] === "serve" && args[1] === "status" && args.includes("--json")) {
  if (env.SC_STATUS_FAIL === "always" || (env.SC_STATUS_FAIL === "after" && published && !existsSync(`${dir}/ts-after-failed`) && (writeFileSync(`${dir}/ts-after-failed`, "1"), true)) || (env.SC_STATUS_FAIL === "before" && !published)) process.exit(1);
  if (env.SC_STATUS_GARBAGE === "1") { process.stdout.write("not json"); process.exit(0); }
  process.stdout.write(JSON.stringify(cur)); process.exit(0);
}
if (args[0] === "serve" && args[1] === "status") { process.stdout.write("(status)\n"); process.exit(0); }
if (args[0] === "serve" && args.includes("--bg")) {
  if (env.SC_PUBLISH_FAILS === "1") process.exit(1);
  const port = args.find((a) => a.startsWith("--https=")).slice(8);
  const target = args[args.length - 1];
  const host = `lenovo.tailnet-test.ts.net:${port}`;
  (cur.TCP ??= {})[port] = { HTTPS: true };
  (cur.Web ??= {})[host] = { Handlers: { "/": { Proxy: target } } };
  if (env.SC_PUBLISH_MUTATES === "funnel") (cur.AllowFunnel ??= {})[host] = true;
  if (env.SC_PUBLISH_MUTATES === "clobber") { delete (cur.Web ?? {})["lenovo.tailnet-test.ts.net:443"]; }
  if (env.SC_PUBLISH_MUTATES === "other-on-port") (cur.Web ??= {})[host] = { Handlers: { "/": { Proxy: "http://127.0.0.1:1" } } };
  save(); writeFileSync(`${dir}/ts-published`, "1"); process.exit(0);
}
if (args[0] === "serve" && args[args.length - 1] === "off") {
  if (env.SC_OFF_FAILS === "1") process.exit(1);
  const port = args.find((a) => a.startsWith("--https=")).slice(8);
  delete (cur.TCP ?? {})[port];
  for (const k of Object.keys(cur.Web ?? {})) if (k.endsWith(`:${port}`)) delete cur.Web[k];
  for (const k of Object.keys(cur.AllowFunnel ?? {})) if (k.endsWith(`:${port}`)) delete cur.AllowFunnel[k];
  save(); process.exit(0);
}
process.exit(0);
