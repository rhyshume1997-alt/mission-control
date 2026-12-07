// The tests every homelab install script must pass, written once and registered by each service's own test file
// (SearXNG and Stirling PDF use this; Umami's file spells the same checks out because it has a database and a backup).
// They check resulting state (which containers, networks, volumes and Serve entries survive), not just messages.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TS_BEFORE, hasBash, hasPython } from "./homelab-svc-harness.mjs";

export function registerCommon({ h, svc, serve, hostPort, containers, networkNames, volumes = [], breaks, baseOpts = {}, existingFiles = {}, installName }) {
  const bashOpts = { skip: hasBash && hasPython ? false : "bash and python3 are needed" };
  const run = (args, s = {}) => h.run(args, { ...baseOpts, ...s });
  const names = (r) => r.names("containers");
  const target = `http://127.0.0.1:${hostPort}`;
  const tsAdded = (before) => {
    const x = JSON.parse(JSON.stringify(before));
    x.TCP[serve] = { HTTPS: true };
    x.Web[`lenovo.tailnet-test.ts.net:${serve}`] = { Handlers: { "/": { Proxy: target } } };
    return x;
  };
  const clean = (o) => { const x = JSON.parse(JSON.stringify(o)); if (x.AllowFunnel && !Object.keys(x.AllowFunnel).length) delete x.AllowFunnel; return x; };
  const offs = (r) => r.tsCalls.split("\n").filter((l) => / off$/.test(l));
  const all = ["mission-control", ...containers].sort();

  test(`${svc} install: refuses without root, odd options, a held lock, an old Docker or a busy port, and checks Docker before creating anything`, bashOpts, () => {
    for (const [args, s, re] of [
      [[], { uid: 1000 }, /run it with sudo/],
      [["--bogus"], {}, /unknown option/],
      [["--serve", "--stop"], {}, /only one of/],
      [[], { lockHeld: true }, /another run of this installer is already in progress/],
      [[], { engine: "27.5.1" }, /older than 28\.0/],
      [[], { configFails: true }, /does not validate/],
      [[], { occupied: true }, new RegExp(`something else already listens on port ${hostPort}`)],
      [[], { ssFail: true }, /could not inspect listeners/],
      [[], { psFail: true }, /Docker did not answer/],
      [[], { netLsFails: true }, /Docker did not answer/],
      [[], { pullFails: true, imageMissing: true }, /could not download the pinned image/],
    ]) {
      const r = run(args, s);
      assert.notEqual(r.status, 0, JSON.stringify([args, s]));
      assert.match(r.out, re);
      assert.ok(!r.state || (names(r).length === 0 && r.names("networks").length === 0), `${JSON.stringify(s)}: nothing was created`);
      assert.ok(!r.state || !r.state.calls.some((c) => c.includes("up --no-start")));
    }
  });

  test(`${svc} install: a failed first start removes only what this run created; every foreign container, network and volume survives`, bashOpts, () => {
    for (const s of [{ startFails: true }, { http: "500" }, { upFails: "nostart" }]) {
      const r = run([], { ...s, foreign: true, volumesPresent: ["other_volume"] });
      assert.notEqual(r.status, 0, JSON.stringify(s));
      assert.deepEqual(names(r), ["mission-control"], JSON.stringify(s));
      assert.deepEqual(r.names("networks"), ["mission-control_default"]);
      for (const v of ["mission-control_data", "other_volume", ...volumes]) assert.ok(r.names("volumes").includes(v), `${v} survives`);
      assert.deepEqual(r.forbidden(), []);
      assert.match(r.out, /Data volumes were not touched/);
    }
  });

  test(`${svc} install: any container fault takes a first install down, and only stops (never removes) one that existed before`, bashOpts, () => {
    for (const [patch, re] of breaks) {
      const fresh = run([], { patch, foreign: true });
      assert.notEqual(fresh.status, 0, JSON.stringify(patch));
      assert.match(fresh.out, re, JSON.stringify(patch));
      assert.deepEqual(names(fresh), ["mission-control"]);
      assert.deepEqual(fresh.forbidden(), []);
      const old = run([], { patch, existing: true, foreign: true, stateFiles: existingFiles });
      assert.notEqual(old.status, 0);
      assert.deepEqual(names(old), all, "kept");
      assert.deepEqual(old.running(), ["mission-control"], "stopped; the foreign container still runs");
      assert.deepEqual(old.names("networks"), ["mission-control_default", ...networkNames].sort());
      for (const v of volumes) assert.ok(old.names("volumes").includes(v));
      assert.ok(!old.state.calls.some((c) => /^(rm|network rm|volume rm)/.test(c)), "an existing install is never removed");
    }
  });

  test(`${svc} install: a listener beyond loopback, a network that is not its own or a digest that is not the pin is not left running`, bashOpts, () => {
    for (const [s, re] of [
      [{ listen: `0.0.0.0:${hostPort}` }, /beyond loopback/],
      [{ networkPatch: { [networkNames[0]]: { Containers: { x: { Name: containers[0] }, y: { Name: "someone-else" } } } } }, /network members/],
      [{ digest: `sha256:${"0".repeat(64)}` }, /not the pinned digest/],
    ]) {
      const r = run([], { ...s, foreign: true });
      assert.notEqual(r.status, 0, JSON.stringify(s));
      assert.match(r.out, re);
      assert.deepEqual(names(r), ["mission-control"]);
    }
  });

  test(`${svc} install: a healthy install that already exists is re-checked and left as it was; a health failure leaves it running`, bashOpts, () => {
    const ok = run([], { existing: true, foreign: true, stateFiles: existingFiles });
    assert.equal(ok.status, 0, ok.out);
    assert.deepEqual(names(ok), all);
    assert.ok(!ok.state.calls.some((c) => /^(rm|stop|network rm)/.test(c)));
    const sick = run([], { existing: true, foreign: true, stateFiles: existingFiles, http: "500" });
    assert.notEqual(sick.status, 0);
    assert.deepEqual(sick.running(), all);
    assert.ok(!sick.state.calls.some((c) => /^(rm|stop|network rm)/.test(c)));
  });

  test(`${svc} --stop: stops only its own labelled containers and keeps containers, networks and volumes`, bashOpts, () => {
    const r = run(["--stop"], { existing: true, foreign: true, stateFiles: existingFiles });
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.running(), ["mission-control"]);
    assert.deepEqual(names(r), all);
    assert.deepEqual(r.names("networks"), ["mission-control_default", ...networkNames].sort());
    for (const v of ["mission-control_data", ...volumes]) assert.ok(r.names("volumes").includes(v));
    assert.deepEqual(r.forbidden(), []);
    assert.ok(!r.state.calls.some((c) => /^(rm|network rm)/.test(c)));
    assert.match(run(["--stop"]).out, /not running here/);
    const dead = run(["--stop"], { existing: true, psFail: true });
    assert.match(dead.out, /Docker did not answer/);
    const stuck = run(["--stop"], { existing: true, stopFails: true });
    assert.match(stuck.out, /could not stop/);
    assert.deepEqual(names(stuck), [...containers].sort());
  });

  const served = (s = {}) => run(["--serve"], s);
  test(`${svc} --serve: adds exactly one entry on ${serve}, leaves every other entry unchanged and saves the setup before`, bashOpts, () => {
    const r = served();
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.ts, tsAdded(TS_BEFORE));
    assert.equal(r.serveBackups.length, 1);
    assert.deepEqual(JSON.parse(r.read(`serve-backups/${r.serveBackups[0]}`)), TS_BEFORE);
    assert.deepEqual(offs(r), []);
    assert.match(r.tsCalls, new RegExp(`serve --bg --https=${serve} ${target.replaceAll(".", "\\.")}`));
    const again = served({ before: r.ts });
    assert.equal(again.status, 0, again.out);
    assert.match(again.out, /nothing changed/);
    assert.ok(!/--bg| off/.test(again.tsCalls));
  });

  test(`${svc} --serve: an occupied port, Funnel anywhere or an unreadable setup refuses with Serve unchanged`, bashOpts, () => {
    const occupied = { ...TS_BEFORE, TCP: { ...TS_BEFORE.TCP, [serve]: { HTTPS: true } }, Web: { ...TS_BEFORE.Web, [`lenovo.tailnet-test.ts.net:${serve}`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } };
    const forward = { ...TS_BEFORE, TCP: { ...TS_BEFORE.TCP, [serve]: { TCPForward: "127.0.0.1:22" } } };
    const funnel = { ...TS_BEFORE, AllowFunnel: { "lenovo.tailnet-test.ts.net:443": true } };
    for (const [before, re] of [[occupied, /already used by something else/], [forward, /already used by something else/], [funnel, /Funnel is on/]]) {
      const r = served({ before });
      assert.notEqual(r.status, 0);
      assert.match(r.out, re);
      assert.deepEqual(r.ts ?? before, before);
      assert.ok(!/--bg| off/.test(r.tsCalls));
    }
    for (const s of [{ statusFail: "always" }, { statusGarbage: true }, { publishFails: true }]) {
      const r = served(s);
      assert.notEqual(r.status, 0);
      assert.deepEqual(r.ts ?? TS_BEFORE, TS_BEFORE);
      assert.deepEqual(offs(r), []);
    }
  });

  test(`${svc} --serve: a publish that turns Funnel on or cannot be read back withdraws only its own entry; foreign changes are never repaired by removal`, bashOpts, () => {
    for (const s of [{ publishMutates: "funnel" }, { statusFail: "after" }]) {
      const r = served(s);
      assert.notEqual(r.status, 0);
      assert.match(r.out, /was withdrawn/);
      assert.deepEqual(clean(r.ts), TS_BEFORE);
      assert.deepEqual(offs(r), [`serve --https=${serve} off`]);
    }
    const clobber = served({ publishMutates: "clobber" });
    assert.notEqual(clobber.status, 0);
    assert.deepEqual(offs(clobber), [`serve --https=${serve} off`]);
    assert.ok(clobber.ts.Web["lenovo.tailnet-test.ts.net:5443"] && !clobber.ts.Web[`lenovo.tailnet-test.ts.net:${serve}`]);
    const race = served({ publishMutates: "other-on-port" });
    assert.match(race.out, /nothing was withdrawn/);
    assert.deepEqual(offs(race), []);
    assert.match(served({ publishMutates: "funnel", offFails: true }).out, new RegExp(`Withdraw it now: sudo tailscale serve --https=${serve} off`));
  });
}
