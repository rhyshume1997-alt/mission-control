import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { broadband, explainNetwork } from "../network/explain.ts";
import { networkFixture } from "../network/fixture.ts";
import {
  questions,
  targetId,
  reportSchema,
  settingsSchema,
  speedRequest,
  type Question,
} from "../network/contracts.ts";
import { createNetworkStore } from "./network-store.ts";
import { PlatformError } from "./platform-store.ts";
import type { SessionUser } from "./auth.ts";

type Context = {
  request: Request;
  path: string;
  url: URL;
  live: () => boolean;
  operator: () => SessionUser | null;
  collector: () => { id: string; revoked_at: number | null } | undefined;
  read: () => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
};

export function createNetwork(db: DatabaseSync, dataDir: string, simulation: boolean) {
  const store = createNetworkStore(db, dataDir);
  return async function handle(ctx: Context) {
    const { path, request, json, url } = ctx;
    const route = path.slice("/api/v1/network/".length);
    try {
      if (
        (route === "collector-policy" && request.method === "GET") ||
        (["reports", "speed-admission"].includes(route) && request.method === "POST")
      ) {
        const source = ctx.collector();
        if (!source) return json({ error: "unauthorized" }, 401);
        if (source.revoked_at != null) return json({ error: "revoked" }, 403);
        const policy = store.policy(source.id, ctx.live());
        if (route === "collector-policy") return json(policy);
        if (!policy.enabled) return json({ error: "collection_disabled" }, 404);
        const body = await ctx.read();
        const current = ctx.collector();
        if (current?.id !== source.id || current.revoked_at !== null)
          return json({ error: "revoked" }, 403);
        if (route === "speed-admission") {
          return json(store.reserveSpeed(source.id, speedRequest.parse(body), ctx.live()));
        }
        return json(store.ingest(source.id, reportSchema.parse(body), ctx.live()));
      }
      const user = ctx.operator();
      if (!user) return json({ error: "not_found" }, 404);
      if (route === "settings") {
        if (request.method === "GET") return json(store.settings());
        if (request.method === "PUT") {
          const settings = settingsSchema.parse(await ctx.read());
          if (ctx.operator()?.sessionId !== user.sessionId)
            return json({ error: "unauthorized" }, 401);
          return json(store.save(settings));
        }
      }
      if (request.method !== "GET" || !["snapshot", "explain"].includes(route)) {
        return json({ error: "not_found" }, 404);
      }
      const demo = simulation && url.searchParams.get("mode") === "demo";
      const snapshot = demo ? networkFixture() : store.snapshot(ctx.live());
      if (route === "snapshot") return json({ ...snapshot, broadband: broadband(snapshot) });
      const question = url.searchParams.get("question");
      if (!question || !Object.hasOwn(questions, question))
        return json({ error: "invalid_question" }, 400);
      const subject = targetId.optional().parse(url.searchParams.get("target") ?? undefined);
      return json({
        mode: snapshot.mode,
        ...explainNetwork(snapshot, question as Question, subject),
      });
    } catch (error) {
      if (error instanceof PlatformError) return json({ error: error.code }, error.status);
      if (error instanceof z.ZodError || error instanceof SyntaxError)
        return json({ error: "invalid_input" }, 400);
      if (error instanceof Error && error.constructor.name === "PayloadError")
        return json({ error: "payload_too_large" }, 413);
      // Collector data and configuration are private. Do not log payloads or exception details.
      return json({ error: "network_error" }, 500);
    }
  };
}
