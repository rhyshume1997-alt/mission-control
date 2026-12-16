import { createPublicKey, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { desktopBusy, lowRam, windowsSpeech } from "../../src/lib/mission/host/voice.ts";
import { missing, voices } from "../../src/lib/mission/characters/voices.ts";
import { allowedCaller, frames, session, verifier } from "./voice-session.ts";
import { pipeName, reserve } from "./voice-slot.ts";

function send(value: object) {
  const data = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  process.stdout.write(Buffer.concat([header, data]));
}

function main() {
  const path = pipeName();
  const dir = process.env.MC_VOICE_DIR;
  if (
    process.platform !== "win32" ||
    !allowedCaller(process.argv[2], process.env.MC_DESKTOP_VOICE) ||
    !path ||
    !dir ||
    !isAbsolute(dir) ||
    dir.startsWith("\\\\")
  )
    return;
  const engine = windowsSpeech(dir, process.env.MC_VOICE_TTS, undefined, {
    ozo: voices.ozo,
    sys: voices.sys,
  });
  if (!engine.installed()) return send({ error: missing });
  const challenge = randomUUID();
  const db = new DatabaseSync(join(dir, "voice-replay.sqlite"));
  const consume = verifier(
    createPublicKey(readFileSync(join(dir, "voice-public.pem"))),
    db,
    challenge,
  );
  const controller = new AbortController();
  const slot = reserve(path, stop);
  function stop() {
    if (controller.signal.aborted) return;
    controller.abort();
    slot.close();
    db.close();
    process.exit(0);
  }
  const operation = session(
    engine,
    consume,
    async () => {
      await slot.check();
      if (lowRam() || (await desktopBusy()) || lowRam()) throw new Error("Paused");
    },
    controller.signal,
    send,
  );
  const deadline = Date.now() + 90000;
  let started = false;
  setInterval(() => {
    if (Date.now() >= deadline || (started && operation.expired())) stop();
  }, 100);
  const read = frames((value) => {
    started = true;
    void operation.receive(value).catch(stop);
  });
  process.stdin
    .on("data", (chunk) => {
      try {
        read(chunk);
      } catch {
        stop();
      }
    })
    .on("end", stop)
    .on("error", stop);
  process.stdout.on("error", stop);
  process.on("SIGTERM", stop);
  send({ challenge });
}
try {
  main();
} catch {
  process.exit(1);
}
