import { ZodError, z } from "zod";
import type { SessionUser } from "./auth.ts";
import { OzoUpdatesRefused, type OzoUpdates } from "./ozo-updates.ts";

/**
 * /api/v1/briefing: the stored morning briefing and the owner's chosen time. Anyone signed in can read; reading never
 * makes a briefing (the host's timer does), so a viewer creates nothing. Only the owner can change the time, and a
 * preview session cannot. Writes pass the main router's same-origin check first.
 */
type Context = { request: Request; path: string; json: (body: unknown, status?: number) => Response; user: () => SessionUser | null; read: () => Promise<Record<string, unknown>> };

const settingsInput = z.strictObject({ time: z.string().regex(/^[0-9]{2}:[0-9]{2}$/), timezone: z.string().min(3).max(60).optional(), enabled: z.boolean() });

export function createBriefingRouter(updates: OzoUpdates) {
  return async function handle(ctx: Context): Promise<Response> {
    const { request, json } = ctx;
    const user = ctx.user();
    if (!user) return json({ error: "unauthorized" }, 401);
    const route = ctx.path.slice("/api/v1/briefing".length).replace(/^\//, "");
    try {
      if (request.method === "GET" && route === "") return json({ latest: updates.latest(), settings: updates.settings(), canChange: user.role === "operator" && !user.preview });
      if (request.method === "PUT" && route === "settings") {
        if (user.role !== "operator") return json({ error: "operator_only" }, 403);
        if (user.preview) return json({ error: "preview_read_only" }, 403);
        const input = settingsInput.parse(await ctx.read());
        updates.setSettings(user, input);
        return json({ settings: updates.settings() });
      }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof OzoUpdatesRefused) return json({ error: "refused", message: error.message }, 400);
      if (error instanceof ZodError) return json({ error: "invalid_request" }, 400);
      throw error;
    }
  };
}
