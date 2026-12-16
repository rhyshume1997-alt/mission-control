import { z } from "zod";
export const extensionOrigin = "chrome-extension://almalkglliokdfmplheieedeklgnndkl/";
export const site = "https://homelab.tail2152e0.ts.net";
export const lifetime = 6000;
export const scope = z.strictObject({
  challenge: z.uuid(),
  tab: z.number().int().nonnegative(),
  document: z.uuid(),
  generation: z.number().int().nonnegative(),
  chat: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  action: z.enum(["listen", "ozo", "sys"]),
});
export const ticket = scope.extend({
  audience: z.literal(extensionOrigin),
  origin: z.literal(site),
  account: z.string().regex(/^[0-9a-f]{64}$/),
  mode: z.enum(["balanced", "ai_development"]),
  id: z.uuid(),
  issued: z.number().int(),
  expires: z.number().int(),
});
