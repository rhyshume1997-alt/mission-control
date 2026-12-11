import { existsSync, readFileSync, statSync } from "node:fs";
import type { RequestSpec, Result } from "../business/live/types.ts";
import { checkHaRequest, evaluateHome, parseStates, statesUrl, type HaState, type HomeConfig, type HomeGroup } from "../integrations/home.ts";
import type { CapabilityCheck, Evidence } from "../integrations/status.ts";
import { createFetcher, type Fetcher } from "./integration-http.ts";

/**
 * The server-side Home Assistant client. GET /api/states only, with a long-lived token read from a file on the server.
 * The token is sent only to the configured address, and is never logged, stored, returned or put in an error message.
 * With `fixture` set it never touches the network and its evidence is "fixture", so it can never be Connected or
 * Operational, and it returns no readings.
 */
export type HomeServerConfig = { home: HomeConfig; tokenFile?: string };
export const HOME_TIMEOUT_MS = 5_000;
export const HOME_CACHE_MS = 30_000;
export const HOME_STALE_MS = 5 * 60_000;
const TOKEN_SHAPE = /^[\x21-\x7e]{20,2048}$/;

export function readHaToken(file: string | undefined): { ok: true; token: string } | { ok: false; reason: string } {
  if (!file) return { ok: false, reason: "no token file is set" };
  if (!existsSync(file)) return { ok: false, reason: "the token file is missing" };
  const st = statSync(file);
  if (!st.isFile()) return { ok: false, reason: "the token path is not a file" };
  if (process.platform !== "win32" && (st.mode & 0o077) !== 0) return { ok: false, reason: "the token file can be read by other accounts" };
  if (st.size > 4096) return { ok: false, reason: "the token file is too large" };
  const text = readFileSync(file, "utf8").trim();
  return TOKEN_SHAPE.test(text) ? { ok: true, token: text } : { ok: false, reason: "the token file does not hold a token" };
}

const failureText = (r: Extract<Result, { ok: false }>): string => {
  if (r.status === 401 || r.status === 403) return "Home Assistant refused the token";
  switch (r.code) {
    case "timeout": return "Home Assistant did not answer in time";
    case "unreachable": return "Home Assistant could not be reached";
    case "target_refused": return "the Home Assistant address is not allowed";
    case "refused_redirect": return "Home Assistant redirected the request, which is refused";
    case "too_large": return "Home Assistant's answer was too large";
    default: return "Home Assistant sent an answer that could not be used";
  }
};

export type HomeReading = {
  configured: boolean;
  provenance: "real" | "fixture" | "none";
  evidence: Evidence;
  /** Per group: its evidence and, only for real data, its readings. */
  groups: { group: Pick<HomeGroup, "id" | "name" | "configured">; evidence: Evidence; readings: HomeGroup["readings"] }[];
  tariff: HomeConfig["tariff"] | null;
  /** What a positive battery power value means in the owner's Home Assistant (default: discharging). */
  batteryPositiveMeans?: "discharging" | "charging";
  readAt: number | null;
  /** The last successful read, kept for history after a credential is lost. Never used for the status. */
  lastSuccessAt: number | null;
  failure: string | null;
  address: string | null;
};

export function createHomeClient(config: HomeServerConfig | null, options: { fetcher?: Fetcher; clock?: () => number; cacheMs?: number; fixtureStates?: unknown } = {}) {
  const clock = options.clock ?? Date.now;
  const cacheMs = options.cacheMs ?? HOME_CACHE_MS;
  const fetcher: Fetcher = options.fetcher ?? createFetcher({ vendorHosts: [], timeoutMs: HOME_TIMEOUT_MS, maxBytes: 4 * 1024 * 1024 });
  const fixture = options.fixtureStates !== undefined;
  const st = { attemptAt: null as number | null, attemptOk: null as boolean | null, contactAt: null as number | null, states: null as Map<string, HaState> | null, readAt: null as number | null, failure: null as string | null, blocked: null as string | null, lastSuccessAt: null as number | null };
  let inFlight: Promise<void> | null = null;

  async function refresh(): Promise<void> {
    const cfg = config!.home;
    let body: unknown;
    if (fixture) { st.attemptAt = clock(); body = options.fixtureStates; }
    else {
      const token = readHaToken(config!.tokenFile);
      // No request reaches Home Assistant without a usable token, so nothing is recorded as an attempt (unverified, not degraded).
      if (!token.ok) {
        // Losing the token invalidates all health evidence; the last success is kept apart, for history only.
        st.blocked = token.reason; st.failure = null; st.attemptAt = null; st.attemptOk = null; st.contactAt = null; st.readAt = null; st.states = null;
        return;
      }
      st.blocked = null;
      st.attemptAt = clock();
      const check = checkHaRequest(cfg.haUrl, "GET", statesUrl(cfg.haUrl));
      const spec: RequestSpec = { id: "states", method: "GET", url: statesUrl(cfg.haUrl), rule: "owner_service" };
      const r: Result = check.ok ? await fetcher({ ...spec, url: check.url.toString() }, { authorization: `Bearer ${token.token}` }) : { ok: false, status: null, code: "target_refused", ms: 0 };
      if (!r.ok) { st.attemptOk = false; st.failure = failureText(r); st.states = null; return; }
      body = r.json;
    }
    const parsed = parseStates(body);
    if (!parsed.ok) { st.attemptOk = false; st.failure = parsed.error; st.states = null; return; }
    st.attemptOk = true; st.failure = null; st.states = parsed.states; st.contactAt = clock(); st.readAt = st.contactAt; st.lastSuccessAt = st.contactAt;
  }

  const reading = (): HomeReading => {
    const provenance = config === null ? "none" : fixture ? "fixture" : "real";
    const base = { configured: config !== null, provenance, lastAttemptAt: st.attemptAt, lastAttemptOk: st.attemptOk, lastContactAt: st.contactAt, lastWorkingAt: null, failureReason: st.failure, notCheckedBecause: st.blocked, problem: null, staleAfterMs: HOME_STALE_MS } as const;
    const groups = config ? evaluateHome(config.home, st.states ?? new Map(), clock()) : [];
    const show = provenance === "real" && st.attemptOk === true;
    return {
      configured: config !== null, provenance,
      evidence: { ...base, checks: [{ id: "states", label: "read Home Assistant's states", ok: st.attemptOk === null ? null : st.attemptOk, at: st.attemptOk ? st.readAt : null }] },
      groups: groups.map((g) => {
        const checks: CapabilityCheck[] = st.attemptOk ? g.readings.map((x) => ({ id: x.id, label: x.reason ? `${x.label.toLowerCase()} (${x.reason.replace(/\.$/, "")})` : x.label.toLowerCase(), ok: x.ok, at: x.ok ? st.readAt : null })) : g.readings.map((x) => ({ id: x.id, label: x.label.toLowerCase(), ok: null, at: null }));
        return { group: { id: g.id, name: g.name, configured: g.configured }, evidence: { ...base, configured: config !== null && g.configured, checks }, readings: show ? g.readings : [] };
      }),
      tariff: config?.home.tariff ?? null, batteryPositiveMeans: config?.home.entities.battery?.powerPositiveMeans ?? "discharging", readAt: show ? st.readAt : null, lastSuccessAt: st.lastSuccessAt, failure: st.failure ?? st.blocked, address: config ? new URL(config.home.haUrl).origin : null,
    };
  };

  return {
    configured: () => config !== null,
    async read(): Promise<HomeReading> {
      if (!config) return reading();
      const now = clock();
      if (st.attemptAt === null || now - st.attemptAt >= cacheMs) {
        inFlight ??= refresh().catch(() => { st.attemptOk = false; st.failure = "Home Assistant could not be read"; st.states = null; }).finally(() => { inFlight = null; });
        await inFlight;
      } else if (inFlight) await inFlight;
      return reading();
    },
  };
}
export type HomeClient = ReturnType<typeof createHomeClient>;
