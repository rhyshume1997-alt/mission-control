// A stand-in for `docker` that keeps real state (containers, networks, volumes, with labels and IDs) in a JSON file, so
// the homelab install-script tests can check WHICH resources survive, not just which messages were printed.
// Everything it is told to do is recorded in state.calls. Scenario knobs come from SC_* environment variables and from
// scenario.json (the container templates). It is test code: it never touches a real Docker.
import { readFileSync, writeFileSync, existsSync, copyFileSync } from "node:fs";

const dir = process.env.SC_DIR;
const statePath = `${dir}/state.json`;
const scen = JSON.parse(readFileSync(`${dir}/scenario.json`, "utf8"));
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { containers: {}, networks: {}, volumes: {}, calls: [], seq: 0, dbs: {} };
const args = process.argv.slice(2);
const env = process.env;
const save = () => writeFileSync(statePath, JSON.stringify(state));
const out = (s) => process.stdout.write(s.endsWith("\n") || s === "" ? s : s + "\n");
const nid = () => `${(++state.seq).toString(16).padStart(12, "0")}`;
const done = (code = 0) => { save(); process.exit(code); };
state.calls.push(args.join(" "));
// SC_SWAP="<from>><to>": the first time anything asks Docker, copy one file over another (a swap AFTER a script authenticated its input).
if (env.SC_SWAP && !state.swapped) { const [from, to] = env.SC_SWAP.split(">"); copyFileSync(from, to); state.swapped = true; }
const has = (...p) => p.every((x) => args.includes(x));
const filters = () => args.flatMap((a, i) => (args[i - 1] === "--filter" ? [a] : []));
const merge = (a, b) => { for (const [k, v] of Object.entries(b ?? {})) { if (v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object") merge(a[k], v); else a[k] = v; } return a; };
const clone = (o) => JSON.parse(JSON.stringify(o));
const svcLabel = scen.label;

function matchLabelFilters(c, fs) {
  return fs.every((f) => {
    if (f.startsWith("label=")) { const [k, v] = f.slice(6).split("="); return (c.labels ?? {})[k] === v; }
    if (f.startsWith("id=")) return c.id.startsWith(f.slice(3));
    return true;
  });
}
const listContainers = (fs, runningOnly) => Object.values(state.containers).filter((c) => matchLabelFilters(c, fs) && (!runningOnly || c.running));
function findContainer(ref) { return Object.values(state.containers).find((c) => c.id === ref || c.id.startsWith(ref) || c.name === ref); }
function inspectOf(c) {
  const t = clone(scen.containers[c.service]);
  merge(t, scen.patch?.[c.service] ?? {});
  t.Id = c.id; t.Name = `/${c.name}`;
  t.State = { Running: c.running };
  t.Config = t.Config ?? {};
  t.Config.Labels = { ...(t.Config.Labels ?? {}), ...c.labels };
  t.Config.Image = c.image;
  t.Image = `sha256:${c.service}img`;
  t.NetworkSettings = t.NetworkSettings ?? {};
  t.NetworkSettings.Networks = Object.fromEntries((scen.containers[c.service]?.networks ?? []).map((n) => [n, {}]));
  delete t.networks;
  return t;
}
function networkInspect(n) {
  const attached = Object.values(state.containers).filter((c) => c.labels?.["homelab.installer"] && (scen.containers[c.service]?.networks ?? []).includes(n.name));
  return { Name: n.name, Id: n.id, Internal: n.internal, EnableIPv6: false, Labels: n.labels, Containers: Object.fromEntries(attached.map((c) => [c.id, { Name: c.name }])), ...(scen.networkPatch?.[n.name] ?? {}) };
}

const [cmd, sub] = args;
if (cmd === "compose") {
  const i = args.indexOf("-f");
  const rest = args.slice(i + 2);
  if (args[1] === "version") done(0);
  if (rest[0] === "config" && rest.includes("--format")) { out(JSON.stringify({ volumes: Object.fromEntries((scen.volumes ?? []).map((v) => [v, { name: v }])) })); done(0); }
  if (rest[0] === "config") { state.configEnv = { ...Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("HOMELAB_"))) }; done(env.SC_CONFIG_FAILS === "1" ? 1 : 0); }
  if (rest[0] === "logs") { out("(logs)"); done(0); }
  if (rest[0] === "down") {
    state.calls.push("FORBIDDEN compose down"); state.containers = {}; state.networks = {}; state.volumes = {}; done(0);
  }
  if (rest[0] === "up" && rest.includes("--no-start")) {
    for (const n of scen.networks) if (!Object.values(state.networks).some((x) => x.name === n.name)) { const id = nid(); state.networks[id] = { id, name: n.name, internal: n.internal, labels: { "homelab.installer": svcLabel } }; }
    for (const v of scen.volumes ?? []) state.volumes[v] ??= { name: v, labels: {} };
    if (env.SC_UP_FAILS === "nostart") done(1);
    for (const svc of Object.keys(scen.containers)) {
      if (Object.values(state.containers).some((c) => c.service === svc)) continue;
      const id = nid();
      state.containers[id] = { id, service: svc, name: scen.containers[svc].name, running: false, image: scen.containers[svc].Config?.Image ?? "x", labels: { "homelab.installer": svcLabel, "com.docker.compose.service": svc } };
    }
    done(0);
  }
  if (rest[0] === "up" && rest.includes("-d")) {
    if (env.SC_START_FAILS === "1") done(1);
    if (scen.recreate) {
      for (const c of Object.values(state.containers)) { delete state.containers[c.id]; const id = nid(); state.containers[id] = { ...c, id, running: false }; }
    }
    for (const c of Object.values(state.containers)) c.running = true;
    done(0);
  }
  done(0);
}
if (cmd === "version") { out(env.SC_ENGINE ?? "29.1.3"); done(0); }
if (cmd === "ps") {
  if (env.SC_PS_FAIL === "1") done(1);
  const runningOnly = !args.includes("-a");
  for (const c of listContainers(filters(), runningOnly)) out(c.id);
  done(0);
}
if (cmd === "inspect") {
  let ref;
  const tail = args.slice(1);
  for (let i = 0; i < tail.length; i++) { if (tail[i] === "--type" || tail[i] === "--format") { i++; continue; } if (tail[i].startsWith("-")) continue; ref = tail[i]; break; }
  const c = findContainer(ref);
  if (!c) done(1);
  if (env.SC_INSPECT_FAILS === "1") done(1);
  const f = args.includes("--format") ? args[args.indexOf("--format") + 1] : undefined;
  if (f) {
    if (f.includes("homelab.installer")) out(c.labels["homelab.installer"] ?? "");
    else if (f.includes("Config.Image")) out(`${c.image} sha256:${c.service}img`);
    done(0);
  }
  out(JSON.stringify([inspectOf(c)]));
  done(0);
}
if (cmd === "network") {
  if (sub === "ls") { if (env.SC_NETLS_FAILS === "1") done(1); for (const n of Object.values(state.networks)) if (matchLabelFilters({ labels: n.labels, id: n.id }, filters())) out(n.id); done(0); }
  if (sub === "inspect") {
    const n = Object.values(state.networks).find((x) => x.id === args[2] || x.id.startsWith(args[2]) || x.name === args[2]);
    if (!n) done(1);
    const f = args.includes("--format") ? args[args.indexOf("--format") + 1] : undefined;
    if (f) { out(n.labels["homelab.installer"] ?? ""); done(0); }
    out(JSON.stringify([networkInspect(n)])); done(0);
  }
  if (sub === "rm") {
    const n = state.networks[args[2]]; if (!n) done(1);
    if (Object.values(state.containers).some((c) => (scen.containers[c.service]?.networks ?? []).includes(n.name))) done(1); // in use
    delete state.networks[args[2]]; done(0);
  }
}
if (cmd === "rm") {
  const id = args[args.length - 1];
  if (env.SC_RM_FAILS === "1") done(1);
  if (!state.containers[id]) done(1);
  delete state.containers[id]; done(0);
}
if (cmd === "stop") {
  if (env.SC_STOP_FAILS === "1") done(1);
  const c = findContainer(args[1]); if (!c) done(1);
  c.running = false; done(0);
}
if (cmd === "volume") {
  if (sub === "ls") { const m = filters().find((f) => f.startsWith("name=")); const re = new RegExp(m ? m.slice(5) : "."); for (const v of Object.values(state.volumes)) if (re.test(v.name)) out(v.name); done(0); }
  if (sub === "inspect") { const v = Object.values(state.volumes).find((x) => x.name === args[args.length - 1]); if (!v) done(1); out(args.includes("--format") ? (v.labels?.["homelab.restore.op"] ?? "<no value>") : "[]"); done(0); }
  if (sub === "rm") { state.calls.push("FORBIDDEN volume rm"); delete state.volumes[args[2]]; done(0); }
  done(0);
}
if (cmd === "image") {
  if (sub === "inspect") {
    const ref = args[2];
    if (ref.startsWith("sha256:")) { const svc = ref.slice(7).replace(/img$/, ""); out(JSON.stringify([{ RepoDigests: [`${scen.containers[svc].imageRepo}@${env.SC_DIGEST || scen.containers[svc].imageDigest}`] }])); done(0); }
    done(env.SC_IMAGE_MISSING === "1" ? 1 : 0);
  }
}
if (cmd === "pull") done(env.SC_PULL_FAILS === "1" ? 1 : 0);
if (cmd === "run") {
  if (env.SC_RUN_FAILS === "1") done(1);
  const v = args.find((a, i) => args[i - 1] === "-v");
  if (v) { const name = v.split(":")[0]; state.volumes[name] ??= { name, labels: {} }; }
  done(0);
}
// The real Docker matches processes by PID, so it refuses a column list without one.
if (cmd === "top" && args.includes("-eo") && !args[args.indexOf("-eo") + 1].split(",").includes("pid")) { process.stderr.write("Error response from daemon: Couldn't find PID field in ps output\n"); done(1); }
if (cmd === "top") { out(env.SC_TOP ?? ""); done(env.SC_TOP_FAILS === "1" ? 1 : 0); }
if (cmd === "exec") {
  const tool = args.find((a) => ["pg_dump", "pg_restore", "psql", "createdb", "dropdb"].includes(a));
  const stdin = args.includes("-i") ? (() => { try { return readFileSync(0, "utf8"); } catch { return ""; } })() : "";
  if (tool === "pg_dump") { if (env.SC_DUMP_FAILS === "1") { process.stdout.write("partial"); done(1); } process.stdout.write("PGDMP fake dump"); done(0); }
  if (tool === "pg_restore" && args.includes("--list")) { if (env.SC_LIST_FAILS === "1" || !stdin.startsWith("PGDMP")) done(1); out(env.SC_LIST ?? "1; 1259 16385 TABLE public website umami"); done(0); }
  if (tool === "pg_restore") { if (env.SC_RESTORE_FAILS === "1") done(1); done(0); }
  if (tool === "psql") { const q = args[args.length - 1]; if (q.includes("pg_database")) out(env.SC_DB_EXISTS ?? ""); else out(env.SC_TABLES ?? "5"); done(0); }
  if (tool === "createdb") { state.dbs[args[args.length - 1]] = true; done(env.SC_CREATEDB_FAILS === "1" ? 1 : 0); }
  if (tool === "dropdb") { delete state.dbs[args[args.length - 1]]; done(0); }
}
done(0);
