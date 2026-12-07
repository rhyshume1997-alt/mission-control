// FIXTURES, NOT LIVE DATA: hand-written reports in the shape collectors/sys_sources.py builds (see test_sys_sources.py).
import assert from "node:assert/strict";
import { it } from "node:test";
import { MAX_SOURCES_BYTES, parseSourcesReading } from "./sources.ts";

const NOW = Date.parse("2026-12-07T08:00:05Z");
export const sourcesReport = () => ({
  schema: 1, source: "sys-sources", observedAt: "2026-12-07T08:00:00Z", intervalSec: 300,
  tailnet: { state: "ok", truncated: false, devices: [
    { id: "nSELF11CNTRL", name: "desktop", dnsLabel: "desktop", os: "windows", online: true, self: true, createdAt: "2026-08-01T10:00:00Z" },
    { id: "nLENOVO1CNTRL", name: "homelab", dnsLabel: "homelab", os: "linux", online: true, self: false, createdAt: null },
  ] },
  listeningPorts: { state: "not_configured", ports: [], truncated: false },
});
const refused = (r: unknown, why: RegExp) => { const p = parseSourcesReading(r, NOW); assert.equal(p.ok, false); if (!p.ok) assert.match(p.error, why); };

it("accepts the collector's report and keeps only what it declares", () => {
  const p = parseSourcesReading(sourcesReport(), NOW);
  assert.ok(p.ok);
  if (p.ok) {
    assert.equal(p.value.tailnet.devices.length, 2);
    assert.equal(p.value.listeningPorts.state, "not_configured");
  }
  const ports = { ...sourcesReport(), listeningPorts: { state: "ok", truncated: false, ports: [{ protocol: "tcp", port: 22, scope: "tailnet" }, { protocol: "udp", port: 53, scope: "loopback" }] } };
  assert.ok(parseSourcesReading(ports, NOW).ok);
});

it("refuses anything outside the shape", () => {
  refused({ ...sourcesReport(), extra: 1 }, /unexpected fields/);
  refused({ ...sourcesReport(), schema: 2 }, /version/);
  refused({ ...sourcesReport(), observedAt: "2026-12-07T09:00:00Z" }, /observation time|valid time/);
  const dupe = sourcesReport(); dupe.tailnet.devices.push({ ...dupe.tailnet.devices[0]!, self: false }); refused(dupe, /listed twice/);
  const two = sourcesReport(); two.tailnet.devices[1]!.self = true; refused(two, /more than one device/);
  const badId = sourcesReport(); badId.tailnet.devices[0]!.id = "../x"; refused(badId, /id/);
  const control = sourcesReport(); control.tailnet.devices[0]!.name = "pc\u001b[31m"; refused(control, /name/);
  refused({ ...sourcesReport(), tailnet: { state: "unavailable", truncated: false, devices: sourcesReport().tailnet.devices } }, /not read but lists entries/);
  refused({ ...sourcesReport(), listeningPorts: { state: "ok", truncated: false, ports: [{ protocol: "tcp", port: 70000, scope: "any" }] } }, /port 1 number/);
  refused({ ...sourcesReport(), listeningPorts: { state: "ok", truncated: false, ports: [{ protocol: "sctp", port: 1, scope: "any" }] } }, /protocol/);
  refused({ ...sourcesReport(), pad: "x".repeat(MAX_SOURCES_BYTES) }, /too large/);
});

it("a device's OS becomes one of Sys's closed codes; whatever else Tailscale says is 'other'", () => {
  const r = sourcesReport();
  r.tailnet.devices[0]!.os = "Windows";
  r.tailnet.devices[1]!.os = "<b>Evil OS</b>";
  const p = parseSourcesReading(r, NOW);
  assert.ok(p.ok);
  if (p.ok) assert.deepEqual(p.value.tailnet.devices.map((d) => d.os), ["windows", "other"]);
  const none = sourcesReport();
  (none.tailnet.devices[0] as { os: string | null }).os = null;
  const q = parseSourcesReading(none, NOW);
  assert.ok(q.ok && q.value.tailnet.devices[0]!.os === "unknown");
});
