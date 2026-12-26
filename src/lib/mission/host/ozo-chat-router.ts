import { z } from "zod";
import { askTools } from "../ozo/ask-policy.ts";
import type { SessionUser } from "./auth.ts";
import { OzoAskError } from "./ozo-ask-store.ts";
import type { OzoChatStore } from "./ozo-chat-store.ts";

/**
 * Owner routes for Ozo chat, under /api/v1/ozo-chat/. Only the operator with the assistant module; the preview session
 * (the tablet's view-only login) gets nothing at all, not even a read. Session and CSRF checks are the main router's.
 *   GET  /api/v1/ozo-chat?tool=<ai>     that AI's newest chat (or null) and whether the PC can answer for it now
 *   POST /api/v1/ozo-chat               { tool } starts a new, empty chat with that AI
 *   GET  /api/v1/ozo-chat/<id>          one chat
 *   POST /api/v1/ozo-chat/<id>/message  { text } the owner's next message (or says it is work for the approve-once path)
 *   POST /api/v1/ozo-chat/<id>/others   bring the other AIs in: two rounds at most, then Ozo sums up
 *   POST /api/v1/ozo-chat/<id>/stop     stops whatever the chat is waiting for
 */
export type OzoChatRouteContext = {
  request: Request;
  path: string;
  json: (body: unknown, status?: number) => Response;
  user: () => SessionUser | null;
  allowed: (user: SessionUser) => boolean;
  read: () => Promise<unknown>;
};

export const ozoChatPrefix = "/api/v1/ozo-chat";
const tool = z.enum(askTools);
const startBody = z.strictObject({ tool });
const messageBody = z.strictObject({ text: z.string().max(4000) });
const idPath = /^\/api\/v1\/ozo-chat\/(oc-[0-9a-f]{20})(?:\/(message|others|stop))?$/;

export function createOzoChatRouter(store: OzoChatStore) {
  return async function handle(ctx: OzoChatRouteContext): Promise<Response> {
    const { request, path, json } = ctx;
    const user = ctx.user();
    if (!user || user.role !== "operator" || user.preview || !ctx.allowed(user)) return json({ error: "not_found" }, 404);
    try {
      if (path === ozoChatPrefix && request.method === "GET") {
        const t = tool.safeParse(new URL(request.url).searchParams.get("tool"));
        if (!t.success) return json({ error: "invalid_tool" }, 400);
        return json({ chat: store.latest(user.email, t.data), availability: store.availability(t.data) });
      }
      if (path === ozoChatPrefix && request.method === "POST") {
        const parsed = startBody.safeParse(await ctx.read());
        if (!parsed.success) return json({ error: "invalid_body" }, 400);
        return json({ chat: store.start(user.email, parsed.data.tool) }, 201);
      }
      const m = idPath.exec(path);
      if (!m) return json({ error: "not_found" }, 404);
      const [, id, action] = m as unknown as [string, string, string | undefined];
      if (!action && request.method === "GET") { const chat = store.get(user.email, id); return json({ chat, availability: store.availability(chat.tool) }); }
      if (request.method !== "POST" || !action) return json({ error: "not_found" }, 404);
      if (action === "message") {
        const parsed = messageBody.safeParse(await ctx.read());
        if (!parsed.success) return json({ error: "invalid_body" }, 400);
        const sent = store.send(user.email, id, parsed.data.text);
        return sent.ok ? json({ chat: sent.chat }, 201) : json({ work: true, message: sent.message });
      }
      if (action === "others") return json({ chat: store.others(user.email, id) }, 201);
      return json({ chat: store.stop(user.email, id) });
    } catch (error) {
      if (error instanceof OzoAskError) return json({ error: error.code, message: error.message }, error.status);
      throw error;
    }
  };
}
