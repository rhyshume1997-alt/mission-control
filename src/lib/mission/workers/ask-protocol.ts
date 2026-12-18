import { z } from "zod";
import { askLimits, askTools } from "../ozo/ask-policy.ts";

/**
 * The desktop worker's side of Ozo Ask. The worker says which AIs it can run with no tools, takes one question at a time and
 * posts the answer back. An item is only a tool name and text: there is no field for a path, repository, profile or access
 * level, so the host cannot ask the worker for anything but a tool-less answer.
 */
export const askItemId = z.string().regex(/^oi-[0-9a-f]{20}$/);
export const askClaimRequest = z.strictObject({ tools: z.array(z.enum(askTools)).max(askTools.length), capability: z.literal("ask_no_tools_v1") });
export const askClaimResponse = z.strictObject({
  item: z.strictObject({ itemId: askItemId, tool: z.enum(askTools), prompt: z.string().min(1).max(40_000) }).nullable(),
});
export const askAnswerRequest = z.strictObject({ itemId: askItemId, ok: z.boolean(), text: z.string().max(askLimits.answer * 2).optional(), error: z.string().max(300).optional() });
export const askAnswerResponse = z.strictObject({ ok: z.boolean() });
