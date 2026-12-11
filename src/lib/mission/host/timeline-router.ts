import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { HostConfig } from "./config.ts";
import type { SessionUser } from "./auth.ts";
import { readTimeline } from "../timeline/reader.ts";
import { readMissionLog } from "../timeline/mission-log.ts";
import { lastNightRange } from "../timeline/range.ts";
import { MAX_LIMIT, MAX_RANGE_MS, SOURCE_IDS } from "../timeline/types.ts";

type Context = { request: Request; path: string; url: URL; json: (body: unknown, status?: number, headers?: Headers) => Response; operator: () => SessionUser | null; enabled: () => boolean };

const instant = z.union([z.coerce.number().int().min(0).max(8.64e15), z.iso.datetime({ offset: true }).transform((s) => Date.parse(s))]);
const list = z.string().max(2000).transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean)).pipe(z.array(z.string().max(80)).max(60));
const base = { from: instant.optional(), to: instant.optional() };
const timelineQuery = z.object({ ...base, kinds: list.optional(), actors: list.optional(), limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional() }).strict();
const logQuery = z.object({ ...base }).strict();
void SOURCE_IDS;

/**
 * GET /api/v1/timeline and GET /api/v1/mission-log. Read only: GET only, no write counterpart, nothing here starts, approves,
 * sends or changes anything. Same gate as /api/v1/office/state: a signed-in operator with the agents module on, otherwise 404.
 * A viewer account sees nothing here because none of these records is on a viewer route today.
 * The database is only ever read; the audit log is not written by a read.
 */
export function createTimeline(db: DatabaseSync, config: HostConfig) {
  return async function handle(c: Context): Promise<Response> {
    if (!c.operator() || !c.enabled()) return c.json({ error: "not_found" }, 404);
    if (c.request.method !== "GET") return c.json({ error: "method_not_allowed" }, 405, new Headers({ allow: "GET" }));
    const now = (config.now ?? Date.now)();
    const raw = Object.fromEntries(c.url.searchParams.entries());
    const parsed = (c.path === "/api/v1/timeline" ? timelineQuery : logQuery).safeParse(raw);
    if (!parsed.success) return c.json({ error: "invalid_query", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`.slice(0, 120)).slice(0, 5) }, 400);
    const defaults = lastNightRange(now);
    const from = parsed.data.from ?? defaults.from;
    const to = parsed.data.to ?? defaults.to;
    if (!(from < to)) return c.json({ error: "invalid_range", detail: "from must be before to" }, 400);
    if (to - from > MAX_RANGE_MS) return c.json({ error: "range_too_long", detail: "The longest range is 31 days." }, 400);
    const retention = { hardwareRetentionMs: config.hardwareLimits?.hourlyRetentionMs, hardwareEventRows: config.hardwareLimits?.eventRows };
    const headers = new Headers({ "cache-control": "no-store" });
    if (c.path === "/api/v1/mission-log") return c.json({ replay: true, asOf: now, log: readMissionLog(db, { from, to, role: "operator", now, retention }) }, 200, headers);
    const q = parsed.data as { kinds?: string[]; actors?: string[]; limit?: number };
    return c.json({ replay: true, asOf: now, ...readTimeline(db, { from, to, kinds: q.kinds, actors: q.actors, limit: q.limit, role: "operator", now, retention }) }, 200, headers);
  };
}
