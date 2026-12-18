import { z } from "zod";
import type { SessionUser } from "./auth.ts";
import { OzoAskError, type OzoAskStore } from "./ozo-ask-store.ts";

/**
 * Owner routes for Ozo Ask, under /api/v1/ozo-ask/. Only an operator with the assistant module may use them; a preview
 * session may read but not send. Session and CSRF checks are the main router's, as for every owner route.
 *   GET  /api/v1/ozo-ask            the latest questions with their answers
 *   POST /api/v1/ozo-ask            { text } sends a question (or says it is work for the approve-once path)
 *   POST /api/v1/ozo-ask/<id>/stop  stops one
 */
export type OzoAskRouteContext = {
  request: Request;
  path: string;
  json: (body: unknown, status?: number) => Response;
  user: () => SessionUser | null;
  allowed: (user: SessionUser) => boolean;
  read: () => Promise<unknown>;
};

export const ozoAskPrefix = "/api/v1/ozo-ask";
const sendBody = z.strictObject({ text: z.string().max(4000) });

export function createOzoAskRouter(store: OzoAskStore) {
  return async function handle(ctx: OzoAskRouteContext): Promise<Response> {
    const { request, path, json } = ctx;
    const user = ctx.user();
    if (!user || user.role !== "operator" || !ctx.allowed(user)) return json({ error: "not_found" }, 404);
    try {
      if (path === ozoAskPrefix && request.method === "GET") return json({ asks: store.list(user.email) });
      if (user.preview) return json({ error: "preview" }, 403);
      if (path === ozoAskPrefix && request.method === "POST") {
        const parsed = sendBody.safeParse(await ctx.read());
        if (!parsed.success) return json({ error: "invalid_body" }, 400);
        const created = store.create(user.email, parsed.data.text);
        return created.ok ? json({ ask: created.ask }, 201) : json({ work: true, message: created.message });
      }
      const stop = /^\/api\/v1\/ozo-ask\/(oa-[0-9a-f]{20})\/stop$/.exec(path);
      if (stop && request.method === "POST") return store.stop(user.email, stop[1]!) ? json({ ok: true }) : json({ error: "not_found" }, 404);
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof OzoAskError) return json({ error: error.code, message: error.message }, error.status);
      throw error;
    }
  };
}
