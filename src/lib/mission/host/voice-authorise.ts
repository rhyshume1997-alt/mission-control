import { createHash, createPrivateKey, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { extensionOrigin, lifetime, scope, site, ticket } from "../voice-ticket.ts";

export function authoriseVoice(
  body: unknown,
  user: { id: string; sessionId: string },
  mode: string,
  owns: (chat: string) => boolean,
  env: NodeJS.ProcessEnv = process.env,
) {
  const request = scope.safeParse(body);
  if (
    env.MC_DESKTOP_VOICE !== "1" ||
    !env.MC_VOICE_SIGNING_KEY_FILE ||
    !request.success ||
    !owns(request.data.chat)
  )
    return null;
  const issued = Date.now();
  const claims = ticket.safeParse({
    ...request.data,
    origin: site,
    audience: extensionOrigin,
    mode,
    account: createHash("sha256")
      .update(JSON.stringify([user.id, user.sessionId]))
      .digest("hex"),
    id: randomUUID(),
    issued,
    expires: issued + lifetime,
  });
  if (!claims.success) return null;
  try {
    const key = createPrivateKey(readFileSync(env.MC_VOICE_SIGNING_KEY_FILE));
    if (key.asymmetricKeyType !== "ed25519") return null;
    const payload = Buffer.from(JSON.stringify(claims.data)).toString("base64url");
    return { payload, signature: sign(null, Buffer.from(payload), key).toString("base64url") };
  } catch {
    return null;
  }
}
