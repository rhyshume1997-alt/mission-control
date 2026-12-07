/**
 * Sys's network inventory from a collector (collectors/sys_sources.py): the devices on the tailnet and the ports the
 * machine listens on. Pure: validates every field again and refuses a report that does not match the collector's shape.
 * Device names come from Tailscale and are untrusted text, shown as plain text only.
 */

export const SOURCE_STATES = ["ok", "not_configured", "unavailable", "invalid"] as const;
export type SourceState = (typeof SOURCE_STATES)[number];
export const PORT_SCOPES = ["loopback", "any", "tailnet", "private", "public"] as const;
export type PortScope = (typeof PORT_SCOPES)[number];

/** Tailscale's OS strings, reduced to a closed set: the collector's text is never shown as an OS label. */
export const DEVICE_OS = ["windows", "linux", "macOS", "iOS", "android", "other", "unknown"] as const;
export type DeviceOs = (typeof DEVICE_OS)[number];
const osCode = (v: string | null): DeviceOs => (v === null ? "unknown" : (DEVICE_OS.find((x) => x.toLowerCase() === v.toLowerCase() && x !== "other" && x !== "unknown") ?? "other"));
export type TailnetDevice = { id: string; name: string | null; dnsLabel: string | null; os: DeviceOs; online: boolean | null; self: boolean; createdAt: number | null };
export type ListeningPort = { protocol: "tcp" | "udp"; port: number; scope: PortScope };
export type SourcesReading = {
  observedAt: number;
  intervalSec: number;
  tailnet: { state: SourceState; devices: TailnetDevice[]; truncated: boolean };
  listeningPorts: { state: SourceState; ports: ListeningPort[]; truncated: boolean };
};

export const MAX_SOURCES_BYTES = 8 * 1024;
const FUTURE_SKEW_MS = 5 * 60_000;
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

class Rejected extends Error {}
const reject = (why: string): never => { throw new Rejected(why); };
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function exactKeys(value: unknown, keys: readonly string[], what: string): Record<string, unknown> {
  if (!isRecord(value)) reject(`${what} is not an object`);
  const r = value as Record<string, unknown>;
  if (Object.keys(r).length !== keys.length || !keys.every((k) => Object.hasOwn(r, k))) reject(`${what} has unexpected fields`);
  return r;
}
const oneOf = <T extends string>(v: unknown, options: readonly T[], what: string): T => ((options as readonly unknown[]).includes(v) ? (v as T) : reject(what));
const text = (v: unknown, max: number, what: string): string | null =>
  v === null ? null : typeof v === "string" && v.length > 0 && v.length <= max && v === v.trim() && !CONTROL.test(v) ? v : reject(what);
function utc(v: unknown, what: string, limit: number): number | null {
  if (v === null) return null;
  if (typeof v !== "string" || !UTC.test(v)) return reject(`${what} is not a UTC time`);
  const ms = Date.parse(v);
  return Number.isFinite(ms) && ms <= limit + FUTURE_SKEW_MS ? ms : reject(`${what} is not a valid time`);
}

function section<T>(value: unknown, list: "devices" | "ports", what: string, max: number, row: (raw: unknown, i: number) => T) {
  const s = exactKeys(value, ["state", list, "truncated"], what);
  const state = oneOf(s.state, SOURCE_STATES, `${what} state`);
  if (typeof s.truncated !== "boolean") reject(`${what} truncated flag`);
  const raw = s[list];
  if (!Array.isArray(raw) || raw.length > max) return reject(`${what} list`);
  if (state !== "ok" && (raw.length || s.truncated)) reject(`${what} was not read but lists entries`);
  return { state, rows: raw.map(row), truncated: s.truncated as boolean };
}

/** Strictly validate one report. Never throws. */
export function parseSourcesReading(input: unknown, receivedAt: number): { ok: true; value: SourcesReading } | { ok: false; error: string } {
  try {
    if (new TextEncoder().encode(JSON.stringify(input) ?? "").length > MAX_SOURCES_BYTES) reject("the report is too large");
    const r = exactKeys(input, ["schema", "source", "observedAt", "intervalSec", "tailnet", "listeningPorts"], "the report");
    if (r.schema !== 1) reject("unsupported report version");
    if (r.source !== "sys-sources") reject("unknown source");
    const observedAt = utc(r.observedAt, "observation time", receivedAt) ?? reject("observation time");
    if (typeof r.intervalSec !== "number" || !Number.isSafeInteger(r.intervalSec) || r.intervalSec < 60 || r.intervalSec > 3600) reject("interval");
    const t = section(r.tailnet, "devices", "tailnet", 60, (raw, i): TailnetDevice => {
      const d = exactKeys(raw, ["id", "name", "dnsLabel", "os", "online", "self", "createdAt"], `device ${i + 1}`);
      if (typeof d.id !== "string" || !/^[A-Za-z0-9-]{2,40}$/.test(d.id)) reject(`device ${i + 1} id`);
      if (d.online !== null && typeof d.online !== "boolean") reject(`device ${i + 1} online flag`);
      if (typeof d.self !== "boolean") reject(`device ${i + 1} self flag`);
      return { id: d.id as string, name: text(d.name, 60, `device ${i + 1} name`), dnsLabel: text(d.dnsLabel, 60, `device ${i + 1} DNS label`), os: osCode(text(d.os, 20, `device ${i + 1} OS`)), online: d.online as boolean | null, self: d.self as boolean, createdAt: utc(d.createdAt, `device ${i + 1} creation`, observedAt) };
    });
    if (new Set(t.rows.map((d) => d.id)).size !== t.rows.length) reject("a device is listed twice");
    if (t.rows.filter((d) => d.self).length > 1) reject("more than one device is this machine");
    const p = section(r.listeningPorts, "ports", "listening ports", 80, (raw, i): ListeningPort => {
      const x = exactKeys(raw, ["protocol", "port", "scope"], `port ${i + 1}`);
      if (typeof x.port !== "number" || !Number.isSafeInteger(x.port) || x.port < 1 || x.port > 65535) reject(`port ${i + 1} number`);
      return { protocol: oneOf(x.protocol, ["tcp", "udp"] as const, `port ${i + 1} protocol`), port: x.port as number, scope: oneOf(x.scope, PORT_SCOPES, `port ${i + 1} scope`) };
    });
    if (new Set(p.rows.map((x) => `${x.protocol}/${x.port}/${x.scope}`)).size !== p.rows.length) reject("a port is listed twice");
    return { ok: true, value: { observedAt, intervalSec: r.intervalSec as number, tailnet: { state: t.state, devices: t.rows, truncated: t.truncated }, listeningPorts: { state: p.state, ports: p.rows, truncated: p.truncated } } };
  } catch (error) {
    if (error instanceof Rejected) return { ok: false, error: error.message };
    return { ok: false, error: "the report could not be read" };
  }
}

export const portKey = (p: ListeningPort) => `${p.protocol}/${p.port}/${p.scope}`;
