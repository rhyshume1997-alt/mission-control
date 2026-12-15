import { verify, type KeyObject } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { extensionOrigin, lifetime, ticket } from "../../src/lib/mission/voice-ticket.ts";
import { voices, maxSamples } from "../../src/lib/mission/characters/voices.ts";
import type { SpeechEngine } from "../../src/lib/mission/host/voice.ts";

export function allowedCaller(origin: string | undefined, enabled: string | undefined) {
  return enabled === "1" && origin === extensionOrigin;
}

const envelope = z.strictObject({ payload: z.string().max(2048), signature: z.string().max(128) });
function requireTrue(ok: unknown): asserts ok {
  if (!ok) throw new Error("Voice unavailable");
}

export function verifier(key: KeyObject, db: DatabaseSync, challenge: string) {
  requireTrue(key.asymmetricKeyType === "ed25519");
  db.exec("CREATE TABLE IF NOT EXISTS used (id TEXT PRIMARY KEY, expires INTEGER NOT NULL)");
  let binding: string | undefined;
  return (proof: unknown, now = Date.now()) => {
    const { payload, signature } = envelope.parse(proof);
    requireTrue(verify(null, Buffer.from(payload), key, Buffer.from(signature, "base64url")));
    const { issued, expires, id, ...context } = ticket.parse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    requireTrue(
      context.challenge === challenge &&
        issued <= now &&
        now < expires &&
        expires - issued === lifetime,
    );
    const next = JSON.stringify(context);
    requireTrue(!binding || binding === next);
    db.prepare("DELETE FROM used WHERE expires <= ?").run(now);
    db.prepare("INSERT INTO used VALUES (?,?)").run(id, expires);
    binding = next;
    return { id, expires, action: context.action };
  };
}

const command = z.strictObject({
  proof: envelope,
  kind: z.enum(["prepare", "renew", "arm", "run", "finish", "confirm"]),
  input: z.string().max(1280000).optional(),
});

export function session(
  engine: SpeechEngine,
  consume: ReturnType<typeof verifier>,
  check: () => Promise<void>,
  disconnected: AbortSignal,
  send: (value: object) => void,
) {
  const cancelled = new AbortController();
  const signal = AbortSignal.any([disconnected, cancelled.signal]);
  let phase = "new";
  let expires = 0;
  let armed = 0;
  let checking: Promise<void> | undefined;
  function fresh() {
    requireTrue(!signal.aborted && Date.now() < expires);
  }
  // Publish the decision before any waiter resumes. A failed sample permanently
  // cancels this operation, including an engine which has not returned yet.
  async function resources(newSample = true) {
    if (!newSample && checking) {
      await checking;
      fresh();
      return;
    }
    while (checking) await checking;
    fresh();
    checking = (async () => {
      try {
        await check();
        fresh();
      } catch (error) {
        cancelled.abort();
        throw error;
      }
    })();
    try {
      await checking;
    } finally {
      checking = undefined;
    }
  }
  return {
    expired: () => Date.now() >= expires,
    async receive(raw: unknown) {
      const { proof, kind, input } = command.parse(raw);
      if (phase !== "new") fresh();
      const grant = consume(proof);
      expires = grant.expires;
      const ack = () => {
        fresh();
        send({ kind, id: grant.id });
      };
      if (kind === "renew") {
        requireTrue(phase !== "new");
        await resources(false);
        return ack();
      }
      // Verify a fresh signature after a slow desktop check or browser prompt.
      // This cannot arm the microphone, run an engine or complete delivery.
      if (kind === "confirm") {
        requireTrue(phase === "armed" || phase === "finished");
        if (checking) {
          // A slow concurrent probe could outlive the browser session. Ask for
          // another signed ticket afterwards instead of releasing the gesture.
          await checking;
          fresh();
          return send({ kind, id: grant.id, retry: true });
        }
        return ack();
      }
      if (kind === "prepare") {
        requireTrue(phase === "new" && engine.installed());
        phase = "preparing";
        await resources();
        phase = "ready";
        return ack();
      }
      if (kind === "arm") {
        requireTrue(phase === "ready" && grant.action === "listen");
        phase = "arming";
        await resources();
        armed = Date.now();
        phase = "armed";
        return ack();
      }
      if (kind === "finish") {
        requireTrue(phase === "done");
        phase = "finishing";
        await resources();
        phase = "finished";
        return ack();
      }
      const listen = grant.action === "listen";
      requireTrue(
        input && (listen ? phase === "armed" && Date.now() - armed < 32000 : phase === "ready"),
      );
      phase = "running";
      await resources();
      requireTrue(engine.installed());
      if (grant.action === "listen") {
        const pcm = Buffer.from(input, "base64");
        requireTrue(
          pcm.length &&
            pcm.length % 2 === 0 &&
            pcm.length <= maxSamples * 2 &&
            pcm.toString("base64") === input,
        );
        const text = (await engine.listen(pcm, signal)).trim();
        fresh();
        requireTrue(text && text.length <= 4000);
        await resources();
        fresh();
        phase = "done";
        send({ kind, id: grant.id, text });
      } else {
        requireTrue(input.trim() && input.length <= 2000);
        const wav = await engine.speak(input, voices[grant.action], signal);
        fresh();
        requireTrue(wav.length > 44 && wav.length <= 16 * 1024 ** 2);
        await resources();
        fresh();
        phase = "done";
        for (let offset = 0; offset < wav.length; offset += 192000) {
          send({
            kind,
            id: grant.id,
            offset,
            audio: wav.subarray(offset, offset + 192000).toString("base64"),
            more: offset + 192000 < wav.length,
          });
        }
      }
    },
  };
}

export function frames(accept: (value: unknown) => void) {
  let buffer = Buffer.alloc(0);
  return (data: Buffer) => {
    buffer = Buffer.concat([buffer, data]);
    while (buffer.length >= 4) {
      const n = buffer.readUInt32LE();
      requireTrue(n > 0 && n <= 1300000);
      if (buffer.length < n + 4) break;
      const message = JSON.parse(buffer.toString("utf8", 4, n + 4));
      buffer = buffer.subarray(n + 4);
      accept(message);
    }
  };
}
