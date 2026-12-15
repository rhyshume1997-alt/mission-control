import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  origin,
  page,
  gesture,
  claimsFor,
  capture,
} from "../desktop-companion/voice-extension/guard.mjs";
import { extensionOrigin, site } from "../src/lib/mission/voice-ticket.ts";

const file = (name) =>
  readFileSync(new URL("../desktop-companion/voice-extension/" + name, import.meta.url), "utf8");
test("exact site and one pinned extension, no page message entry point", () => {
  const manifest = JSON.parse(file("manifest.json"));
  const host = JSON.parse(file("../../workers/desktop/voice-host.json"));
  const id = createHash("sha256")
    .update(Buffer.from(manifest.key, "base64"))
    .digest("hex")
    .slice(0, 32)
    .replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
  assert.equal(origin, site);
  assert.equal(extensionOrigin, "chrome-extension://" + id + "/");
  assert.deepEqual(host.allowed_origins, [extensionOrigin]);
  assert.deepEqual(manifest.host_permissions, [origin + "/*"]);
  assert.deepEqual(manifest.permissions, ["scripting", "nativeMessaging"]);
  assert.ok(!manifest.externally_connectable && !manifest.content_scripts && !manifest.background);
  assert.doesNotMatch(
    file("popup.mjs"),
    /window.onmessage|onMessageExternal|storage|fetch\(|sendBeacon/,
  );
});
test("only a trusted foreground primary press with activation counts", () => {
  const press = { type: "pointerdown", button: 0, isPrimary: true, isTrusted: true };
  assert.ok(gesture(press, true, true));
  for (const patch of [
    { isTrusted: false },
    { button: 2 },
    { type: "message" },
    { isPrimary: false },
  ])
    assert.ok(!gesture({ ...press, ...patch }, true, true));
  assert.ok(!gesture(press, false, true));
  assert.ok(!gesture(press, true, false));
});
test("popup rejects stale context and changed accounts before using a reply", () => {
  const context = {
    tab: 1,
    document: "doc",
    generation: 1,
    challenge: "nonce",
    chat: "chat",
    action: "listen",
  };
  const make = (patch) => ({
    payload: btoa(
      JSON.stringify({ ...context, origin, issued: 10, expires: 6010, account: "a", ...patch }),
    ),
  });
  const previous = claimsFor(make({}), context, null, 11);
  for (const key of [...Object.keys(context), "origin", "account", "mode"])
    assert.throws(() => claimsFor(make({ [key]: "new" }), context, previous, 11));
  assert.throws(() => claimsFor(make({}), context, previous, 6010));
});
test("isolated frame sends metadata only and inserts an editable draft without submitting", async () => {
  const events = [];
  class Field {
    dataset = { voiceChat: "chat", voiceGeneration: "3" };
    checkVisibility() {
      return true;
    }
    set value(v) {
      this.text = v;
    }
    get value() {
      return this.text;
    }
    dispatchEvent(e) {
      events.push(e.type);
    }
  }
  const field = new Field();
  globalThis.HTMLTextAreaElement = Field;
  globalThis.window = { top: null };
  window.top = window;
  window.mcVoiceField = field;
  globalThis.location = { origin, pathname: "/c/chat" };
  globalThis.document = { querySelector: () => field, visibilityState: "visible" };
  const ctx = { chat: "chat", generation: 3, action: "listen" };
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/v1/voice/authorise");
    assert.deepEqual(JSON.parse(init.body), ctx);
    return { ok: true, json: async () => ({ payload: "proof" }) };
  };
  assert.deepEqual(await page(origin, ctx), { payload: "proof" });
  location.origin = origin + ":4443";
  await assert.rejects(page(origin, ctx, "bad"));
  location.origin = origin;
  await assert.rejects(page(origin, { ...ctx, generation: 4 }, "late"));
  await assert.rejects(page(origin, { ...ctx, chat: "other" }, "late"));
  await assert.rejects(page(origin, ctx, { text: "late", expires: Date.now() - 1 }));
  window.mcVoiceField = new Field();
  await assert.rejects(page(origin, ctx, { text: "late", expires: Date.now() + 5000 }));
  window.mcVoiceField = field;
  await page(origin, ctx, { text: "draft", expires: Date.now() + 5000 });
  await assert.rejects(page(origin, ctx, "overwrite"));
  assert.equal(field.value, "draft");
  assert.deepEqual(events, ["input"]);
});
test("PCM remains in memory, cancellation discards it and thirty seconds ends capture", () => {
  let processor,
    closed = 0;
  globalThis.AudioContext = class {
    createMediaStreamSource() {
      return { connect: (p) => p, disconnect() {} };
    }
    createScriptProcessor() {
      processor = { connect() {}, disconnect() {} };
      return processor;
    }
    close() {
      closed++;
    }
  };
  let cancel;
  cancel = capture({}, () => cancel(false));
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(480000) } });
  assert.equal(closed, 1);
  const finish = capture({}, () => assert.fail());
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array([0]) } });
  assert.equal(finish(true), "AAA=");
});

let fixtureId = 0;
async function popup(t, action = "listen") {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        hidden: id === "hold",
        setPointerCapture() {},
        hasPointerCapture() {
          return captured;
        },
      });
    return elements.get(id);
  };
  globalThis.document = {
    getElementById: element,
    hasFocus: () => true,
    visibilityState: "visible",
  };
  globalThis.window = {};
  let receive,
    ended = false,
    allow;
  let state = "current",
    captured = true,
    recordings = 0,
    plays = 0,
    decode;
  globalThis.AudioContext = class {
    close() {}
    createMediaStreamSource() {
      recordings++;
      return { connect: (p) => p, disconnect() {} };
    }
    createScriptProcessor() {
      return { connect() {}, disconnect() {} };
    }
    createBufferSource() {
      return {
        connect() {},
        start() {
          plays++;
        },
      };
    }
    decodeAudioData() {
      return new Promise((resolve) => {
        decode = resolve;
      });
    }
  };
  const sent = [];
  const port = {
    onMessage: {
      addListener: (f) => {
        receive = f;
      },
    },
    onDisconnect: { addListener() {} },
    disconnect() {},
    postMessage(value) {
      sent.push(value);
      if (value.kind === "confirm") {
        if (state === "slow probe") {
          state = "sign out";
          queueMicrotask(() =>
            receive({ kind: "confirm", id: JSON.parse(atob(value.proof.payload)).id, retry: true }),
          );
          return;
        }
        const { id } = JSON.parse(atob(value.proof.payload));
        queueMicrotask(() => receive({ kind: "confirm", id }));
      }
    },
  };
  const tab = { id: 1, url: origin + "/c/chat" };
  let id = 0;
  globalThis.chrome = {
    runtime: { connectNative: () => port },
    tabs: {
      query: async () => [tab],
      onActivated: { addListener() {} },
      onUpdated: { addListener() {} },
    },
    scripting: {
      executeScript: async ({ args }) => {
        if (state === "sign out" || state === "chat change") throw Error("No current chat");
        const ctx = args[1],
          issued = Date.now();
        const result = ctx
          ? {
              payload: btoa(
                JSON.stringify({
                  ...ctx,
                  account: state === "slow probe" ? "current" : state,
                  id: ++id,
                  origin,
                  issued,
                  expires: issued + 6000,
                }),
              ),
            }
          : { chat: "chat", generation: 2, selection: "Read this" };
        return [{ result, frameId: 0, documentId: "doc" }];
      },
    },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      userActivation: { isActive: true },
      mediaDevices: {
        getUserMedia: () =>
          new Promise((resolve) => {
            allow = resolve;
          }),
      },
    },
  });
  await import("../desktop-companion/voice-extension/popup.mjs?fixture=" + ++fixtureId);
  t.after(() => window.onblur());
  await element(action).onclick({ isTrusted: true });
  await receive({ challenge: "once" });
  await receive({ kind: "prepare", id: 1 });
  assert.equal(allow, undefined);
  if (action === "listen") {
    await element("hold").onpointerdown({
      type: "pointerdown",
      pointerId: 1,
      isTrusted: true,
      isPrimary: true,
      button: 0,
    });
    assert.equal(allow, undefined);
  } else {
    await receive({ kind: "run", id: 2, audio: "AAA=", offset: 0, more: false });
  }
  return {
    sent,
    change(value) {
      state = value;
    },
    loseHold() {
      captured = false;
    },
    arm: () => receive({ kind: "arm", id: 2 }),
    finish: () => receive({ kind: "finish", id: 3 }),
    permit() {
      allow({
        getTracks: () => [
          {
            stop() {
              ended = true;
            },
          },
        ],
        getAudioTracks: () => [{}],
      });
    },
    decoded() {
      decode({});
    },
    results: () => ({ requested: !!allow, ended, recordings, plays }),
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
for (const change of ["sign out", "account replacement", "chat change"]) {
  test(change + " during arm prevents microphone access", async (t) => {
    const f = await popup(t);
    f.change(change);
    void f.arm();
    await settle();
    assert.equal(f.results().requested, false);
  });
  test(change + " during microphone permission stops tracks before recording", async (t) => {
    const f = await popup(t);
    void f.arm();
    await settle();
    f.change(change);
    f.permit();
    await settle();
    assert.deepEqual(f.results(), { requested: true, ended: true, recordings: 0, plays: 0 });
    assert.ok(!f.sent.some((v) => v.kind === "run"));
  });
  for (const stage of ["finish", "decode"])
    test(change + " during " + stage + " prevents playback", async (t) => {
      const f = await popup(t, "ozo");
      if (stage === "finish") f.change(change);
      void f.finish();
      await settle();
      f.change(change);
      f.decoded();
      await settle();
      assert.equal(f.results().plays, 0);
    });
}
test("a cancelled hold stops a late microphone grant and sends no audio", async (t) => {
  const f = await popup(t);
  void f.arm();
  await settle();
  window.onblur();
  f.permit();
  await settle();
  assert.ok(f.results().ended);
  assert.ok(!f.sent.some((v) => v.kind === "run"));
});
test("loss of pointer capture while requesting permission discards the stream", async (t) => {
  const f = await popup(t);
  void f.arm();
  await settle();
  f.loseHold();
  f.permit();
  await settle();
  assert.ok(f.results().ended);
  assert.equal(f.results().recordings, 0);
});
test("current hold is confirmed before access and after permission", async (t) => {
  const f = await popup(t);
  void f.arm();
  await settle();
  f.permit();
  await settle();
  assert.equal(f.results().recordings, 1);
  assert.deepEqual(
    f.sent.map((v) => v.kind),
    ["prepare", "arm", "confirm", "confirm"],
  );
});
test("current playback is confirmed after decoding", async (t) => {
  const f = await popup(t, "sys");
  void f.finish();
  await settle();
  f.decoded();
  await settle();
  assert.equal(f.results().plays, 1);
  assert.equal(f.sent.at(-1).kind, "confirm");
});
test("a confirmation delayed by another probe must obtain a new ticket before microphone access", async (t) => {
  const f = await popup(t);
  f.change("slow probe");
  void f.arm();
  await settle();
  assert.equal(f.sent.at(-1).kind, "confirm");
  assert.equal(f.results().requested, false);
});
