import { EventEmitter } from "node:events";
import type { Socket } from "node:net";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authoriseVoice } from "../../src/lib/mission/host/voice-authorise.ts";
import { extensionOrigin } from "../../src/lib/mission/voice-ticket.ts";
import { voices } from "../../src/lib/mission/characters/voices.ts";
import { allowedCaller, frames, session, verifier } from "./voice-session.ts";
import { pipeName, voiceSlot } from "./voice-slot.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "speech-"));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const file = join(dir, "key");
  writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }));
  const env = { MC_DESKTOP_VOICE: "1", MC_VOICE_SIGNING_KEY_FILE: file };
  const user = { id: "owner", sessionId: "secret" };
  const scope = {
    challenge: randomUUID(),
    document: randomUUID(),
    tab: 2,
    generation: 4,
    chat: randomUUID(),
    action: "listen",
  };
  const issue = (patch = {}, who = user, mode = "balanced") =>
    authoriseVoice({ ...scope, ...patch }, who, mode, () => true, env)!;
  const open = () => new DatabaseSync(join(dir, "used.db"));
  let db = open();
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const restart = () => {
    db.close();
    db = open();
    return verifier(publicKey, db, scope.challenge);
  };
  return {
    dir,
    env,
    user,
    scope,
    issue,
    restart,
    consume: verifier(publicKey, db, scope.challenge),
  };
}

test("both ends default off and reject other callers, audio, unowned chats and restricted modes", (t) => {
  const { scope, user, env, issue } = fixture(t);
  assert.equal(allowedCaller(extensionOrigin, undefined), false);
  assert.equal(allowedCaller(extensionOrigin + "x", "1"), false);
  assert.equal(allowedCaller(extensionOrigin, "1"), true);
  assert.equal(pipeName({}), null);
  assert.equal(
    authoriseVoice(scope, user, "balanced", () => true, {
      MC_VOICE_SIGNING_KEY_FILE: env.MC_VOICE_SIGNING_KEY_FILE,
    }),
    null,
  );
  assert.equal(
    authoriseVoice(scope, user, "balanced", () => false, env),
    null,
  );
  assert.equal(issue({ pcm: "AAA=" }), null);
  assert.equal(issue({}, user, "editing"), null);
  assert.equal(issue({ action: "claude" }), null);
});
test("signature, expiry and durable replay across a closed and reopened database", (t) => {
  const { issue, restart, consume } = fixture(t);
  const proof = issue();
  assert.doesNotMatch(Buffer.from(proof.payload, "base64url").toString(), /secret/);
  assert.throws(() => consume({ ...proof, signature: issue().signature }));
  assert.throws(() => consume(proof, Date.now() + 6000));
  consume(proof);
  assert.throws(() => restart()(proof));
});
test("no renewal across a session, tab, document, chat, generation, operation, mode or process change", (t) => {
  const { issue, user, consume } = fixture(t);
  consume(issue());
  for (const patch of [
    { tab: 3 },
    { chat: "other" },
    { document: randomUUID() },
    { generation: 5 },
    { action: "sys" },
    { challenge: randomUUID() },
  ])
    assert.throws(() => consume(issue(patch)));
  assert.throws(() => consume(issue({}, { ...user, id: "other" })));
  assert.throws(() => consume(issue({}, { ...user, sessionId: "new" })));
  assert.throws(() => consume(issue({}, user, "ai_development")));
});

test("capture and inference require separate samples, changed resources abort a pending transcript", async (t) => {
  const { issue, consume, dir } = fixture(t);
  let checks = 0,
    aborted = false;
  const ac = new AbortController();
  const replies: object[] = [];
  const operation = session(
    {
      installed: () => true,
      speak: async () => Buffer.alloc(0),
      listen: async (pcm, signal) => {
        assert.equal(checks, 3);
        assert.equal(pcm.length, 2);
        return new Promise((resolve) =>
          signal!.addEventListener("abort", () => {
            aborted = true;
            resolve("late");
          }),
        );
      },
    },
    consume,
    async () => {
      if (++checks === 4) throw Error("busy");
    },
    ac.signal,
    (x) => replies.push(x),
  );
  const call = (kind: string, input?: string) => operation.receive({ proof: issue(), kind, input });
  await call("prepare");
  await call("arm");
  assert.equal(checks, 2);
  const pending = call("run", "AAA=");
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(call("renew"));
  await assert.rejects(pending);
  assert.ok(aborted);
  assert.equal(replies.length, 2);
  assert.deepEqual(readdirSync(dir).sort(), ["key", "used.db"]);
});

for (const action of ["ozo", "sys"] as const)
  test(action + " uses the selected voice and bounded memory frames once", async (t) => {
    const { issue, consume } = fixture(t);
    const replies: object[] = [];
    const operation = session(
      {
        installed: () => true,
        listen: async () => "",
        speak: async (text, voice) => {
          assert.equal(text, "Read this");
          assert.equal(voice, voices[action]);
          return Buffer.alloc(200000);
        },
      },
      consume,
      async () => {},
      new AbortController().signal,
      (x) => replies.push(x),
    );
    const call = (kind: string, input?: string) =>
      operation.receive({ proof: issue({ action }), kind, input });
    await call("prepare");
    await call("run", "Read this");
    await call("finish");
    assert.equal(replies.length, 4);
    assert.ok(replies.every((x) => JSON.stringify(x).length < 1000000));
    await assert.rejects(call("run", "Read this"));
  });

test("native framing handles partial reads and bounds memory", () => {
  const out: unknown[] = [];
  const read = frames((v) => out.push(v));
  read(Buffer.from([2, 0]));
  read(Buffer.from([0, 0, 123, 125]));
  assert.deepEqual(out, [{}]);
  assert.throws(() => read(Buffer.alloc(4, 255)));
});

test("worker claims and voice exclude each other, a game revokes the reservation", async (t) => {
  class Peer extends EventEmitter {
    closed = false;
    acknowledgements = 0;
    setTimeout() {}
    write(data: Buffer) {
      assert.deepEqual(data, Buffer.from([1]));
      this.acknowledgements++;
    }
    destroy() {
      this.closed = true;
      this.emit("close");
    }
    async sample() {
      this.emit("data", Buffer.from([1]));
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  let gaming = false;
  const slot = voiceSlot(
    () => false,
    async () => ({
      mode: gaming ? "Gaming" : "Everyday",
      at: Date.now(),
      ramFreeBytes: 8e9,
      ramTotalBytes: 32e9,
      vramFreeBytes: 10e9,
      vramTotalBytes: 16e9,
      gpuUtil: 1,
    }),
  );
  function connect() {
    const peer = new Peer();
    slot.accept(peer as unknown as Socket);
    return peer;
  }
  t.after(() => slot.close());
  assert.ok(slot.begin());
  assert.ok(connect().closed);
  slot.end();
  const connection = connect();
  await connection.sample();
  assert.equal(connection.acknowledgements, 1);
  assert.equal(slot.begin(), false);
  assert.ok(connect().closed);
  gaming = true;
  await connection.sample();
  assert.ok(connection.closed);
  assert.ok(slot.begin());
});

function latch() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

for (const action of ["listen", "ozo"] as const) {
  test(
    action + ": delayed Gaming decision blocks results, overlapping renewals and finish",
    async (t) => {
      const { issue, consume } = fixture(t);
      const started = latch(),
        engine = latch(),
        probe = latch(),
        decision = latch();
      const replies: string[] = [];
      let blocked = false;
      const operation = session(
        {
          installed: () => true,
          async listen() {
            started.open();
            await engine.wait;
            return "draft";
          },
          async speak() {
            started.open();
            await engine.wait;
            return Buffer.alloc(80);
          },
        },
        consume,
        async () => {
          if (blocked) {
            probe.open();
            await decision.wait;
            throw Error("Gaming");
          }
        },
        new AbortController().signal,
        (x) => replies.push((x as { kind: string }).kind),
      );
      const call = (kind: string, input?: string) =>
        operation.receive({ kind, proof: issue({ action }), input });
      await call("prepare");
      if (action === "listen") await call("arm");
      const baseline = [...replies];
      const run = call("run", action === "listen" ? "AAA=" : "fixture");
      await started.wait;
      blocked = true;
      const first = call("renew");
      await probe.wait;
      const second = call("renew");
      engine.open();
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(replies, baseline);
      decision.open();
      for (const result of await Promise.allSettled([run, first, second]))
        assert.equal(result.status, "rejected");
      blocked = false;
      await assert.rejects(call("finish"));
      assert.deepEqual(replies, baseline);
    },
  );
}

test("worker disconnect during the final sample suppresses finish even after a successful run", async (t) => {
  const { issue, consume } = fixture(t);
  const ac = new AbortController(),
    decision = latch();
  let final = false,
    checked = false;
  const replies: string[] = [];
  const operation = session(
    { installed: () => true, listen: async () => "draft", speak: async () => Buffer.alloc(80) },
    consume,
    async () => {
      if (final) {
        checked = true;
        await decision.wait;
      }
    },
    ac.signal,
    (x) => replies.push((x as { kind: string }).kind),
  );
  const call = (kind: string, input?: string) => operation.receive({ kind, proof: issue(), input });
  await call("prepare");
  await call("arm");
  await call("run", "AAA=");
  final = true;
  const pending = call("finish");
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(checked);
  ac.abort();
  decision.open();
  await assert.rejects(pending);
  assert.deepEqual(replies, ["prepare", "arm", "run"]);
});

test("confirmation verifies the original binding, consumes a fresh signature and grants no extra operation", async (t) => {
  const { issue, consume, user } = fixture(t);
  const replies: string[] = [];
  const operation = session(
    { installed: () => true, listen: async () => "draft", speak: async () => Buffer.alloc(80) },
    consume,
    async () => {},
    new AbortController().signal,
    (x) => replies.push((x as { kind: string }).kind),
  );
  const call = (kind: string, proof = issue()) => operation.receive({ kind, proof });
  await call("prepare");
  await assert.rejects(call("confirm"));
  await call("arm");
  const proof = issue();
  await call("confirm", proof);
  await assert.rejects(call("confirm", proof));
  await assert.rejects(call("confirm", issue({ chat: "changed" })));
  await assert.rejects(call("confirm", issue({}, { ...user, sessionId: "replaced" })));
  await assert.rejects(call("confirm", { ...issue(), signature: proof.signature }));
  await call("confirm");
  await assert.rejects(call("finish"));
  assert.deepEqual(replies, ["prepare", "arm", "confirm", "confirm"]);
});

test("a failed fresh sample after run refuses final delivery and cannot be retried", async (t) => {
  const { issue, consume } = fixture(t);
  let busy = false;
  const replies: string[] = [];
  const operation = session(
    { installed: () => true, listen: async () => "draft", speak: async () => Buffer.alloc(80) },
    consume,
    async () => {
      if (busy) throw Error("Gaming");
    },
    new AbortController().signal,
    (x) => replies.push((x as { kind: string }).kind),
  );
  const call = (kind: string, input?: string) =>
    operation.receive({ kind, proof: issue({ action: "sys" }), input });
  await call("prepare");
  await call("run", "fixture");
  busy = true;
  await assert.rejects(call("finish"), /Gaming/);
  busy = false;
  await assert.rejects(call("finish"));
  await assert.rejects(call("confirm"));
  assert.deepEqual(replies, ["prepare", "run"]);
});

test("a confirmation crossing a slow resource check asks for a fresh signed ticket", async (t) => {
  const { issue, consume } = fixture(t);
  const gate = latch();
  let slow = false;
  const replies: object[] = [];
  const operation = session(
    { installed: () => true, listen: async () => "draft", speak: async () => Buffer.alloc(80) },
    consume,
    async () => {
      if (slow) await gate.wait;
    },
    new AbortController().signal,
    (x) => replies.push(x),
  );
  const call = (kind: string) => operation.receive({ kind, proof: issue() });
  await call("prepare");
  await call("arm");
  slow = true;
  const renewal = call("renew"),
    confirm = call("confirm");
  assert.equal(replies.length, 2);
  gate.open();
  await Promise.all([renewal, confirm]);
  assert.ok(replies.some((value) => "retry" in value && value.retry === true));
  await call("confirm");
  assert.ok(!("retry" in replies.at(-1)!));
});
