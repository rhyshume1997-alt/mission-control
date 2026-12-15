import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { createInferenceLease } from "./inference-lease.ts";
import { voiceService, wave, windowsSpeech, type SpeechEngine } from "./voice.ts";
import { pushToTalk } from "../characters/push-to-talk.ts";
import { Subtitle } from "../characters/subtitle.ts";
import { missing, voices } from "../characters/voices.ts";
import { modeIds, type ModeId } from "../agents/modes.ts";

function fixture() {
  const calls: string[] = [];
  const state = { installed: true, heavy: false, pressure: false, mode: "balanced" as ModeId };
  const engine: SpeechEngine = {
    installed: () => state.installed,
    async speak(text, voice) {
      calls.push(voice.id);
      return Buffer.from(text);
    },
    async listen(pcm) {
      calls.push("listen");
      assert.equal(pcm.length, 2);
      return "Hello there";
    },
  };
  const lease = createInferenceLease();
  const service = voiceService(engine, {
    lease,
    mode: () => state.mode,
    pressure: () => state.pressure,
    heavy: async () => state.heavy,
  });
  const stream = { getTracks: () => [{ stop: () => calls.push("closed") }] } as unknown as MediaStream;
  const mic = {
    async open() {
      calls.push("open");
      return stream;
    },
    record() {
      calls.push("record");
      return { stop: () => "AAA=" };
    },
  };
  const draft: string[] = [];
  const talk = pushToTalk(
    service,
    mic,
    () => {},
    (words) => draft.push(words),
  );
  return { state, calls, service, lease, mic, stream, talk, draft };
}

test("only a held control captures and release closes before transcription into a draft", async () => {
  const { talk, calls, draft } = fixture();
  await talk.release("1");
  assert.deepEqual(calls, []);
  await talk.press("1");
  await talk.press("2");
  await talk.release("2");
  assert.deepEqual(calls, ["open", "record"]);
  await talk.release("1");
  assert.deepEqual(calls, ["open", "record", "closed", "listen"]);
  assert.deepEqual(draft, ["Hello there"]);
});

test("release during permission closes a late stream without recording", async () => {
  const { talk, calls, mic, stream } = fixture();
  let grant!: (stream: MediaStream) => void;
  const permission = new Promise<MediaStream>(resolve => { grant = resolve; });
  mic.open = () => permission;
  const pending = talk.press("1");
  await new Promise(resolve => setImmediate(resolve));
  await talk.release("1");
  grant(stream);
  await pending;
  assert.deepEqual(calls, ["closed"]);
});

test("cancelling a hold closes the stream and discards audio", async () => {
  const { talk, calls } = fixture();
  await talk.press(" ");
  talk.cancel();
  await talk.release(" ");
  assert.deepEqual(calls, ["open", "record", "closed"]);
});

const speech = { action: "speak", character: "sys", text: "All clear" } as const;
const listen = { action: "listen", pcm: "AAA=" } as const;

test("missing files keep both paths off before asking for the microphone", async () => {
  assert.equal(windowsSpeech("").installed(), false);
  const { state, service, calls, talk } = fixture();
  state.installed = false;
  await talk.press("1");
  for (const request of [speech, listen]) assert.deepEqual(await service(request), { error: missing });
  assert.deepEqual(calls, []);
});

test("modes, heavy apps, low memory and a busy lease prevent both engines loading", async () => {
  const { state, service, calls, lease } = fixture();
  async function paused() {
    for (const request of [speech, listen]) assert.ok("error" in (await service(request)));
    assert.deepEqual(calls, []);
  }
  for (const mode of modeIds) {
    if (mode === "balanced" || mode === "ai_development") continue;
    state.mode = mode;
    await paused();
  }
  state.mode = "balanced";
  state.heavy = true;
  await paused();
  state.heavy = false;
  state.pressure = true;
  await paused();
  state.pressure = false;
  assert.equal(lease.tryAcquireAgent("other"), true);
  await paused();
  lease.release("other");
  assert.ok("wav" in (await service(speech)));
  assert.deepEqual(calls, [voices.sys.id]);
  assert.equal(lease.busy(), false);
});

test("subtitles render the spoken words with sound on or muted", () => {
  for (const muted of [true, false]) {
    const html = renderToStaticMarkup(createElement(Subtitle, { text: speech.text, muted }));
    assert.match(html, /role="status"/);
    assert.match(html, /All clear/);
  }
});

test("Whisper receives mono 16 kHz signed 16-bit PCM in memory", () => {
  const wav = wave(Buffer.alloc(32000));
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 32000);
});

import { createVoiceSession } from "../characters/voice-session.ts";
import { bumpSessionGeneration, noteSessionChange } from "../workspace/session-generation.ts";

for (const [name, switchSession] of [
  ["sign out", bumpSessionGeneration],
  ["account change", () => noteSessionChange(
    { authenticated: true, email: "a@example.test" },
    { authenticated: true, email: "b@example.test" },
  )],
] as const) {
  test(name + " stops playback and capture and invalidates pending activation", async t => {
    const session = createVoiceSession();
    t.after(session.dispose);
    const { talk, calls, draft } = fixture();
    session.registerHold(talk.cancel);
    session.change({ enabled: true, muted: false });
    const signal = session.signal();
    session.ownPlayback(() => calls.push("paused"));
    await talk.press("hold");
    switchSession();
    await talk.release("hold");
    assert.equal(signal.aborted, true);
    assert.equal(session.snapshot().enabled, false);
    assert.deepEqual(calls, ["open", "record", "paused", "closed"]);
    assert.deepEqual(draft, []);
  });

  test(name + " discards a late permission grant and aborts a late transcript", async t => {
    const session = createVoiceSession();
    t.after(session.dispose);
    const { mic, stream, calls, draft } = fixture();
    let grant!: (value: MediaStream) => void;
    const waiting = pushToTalk(async () => ({ ready: true }), {
      ...mic, open: () => new Promise(resolve => { grant = resolve; }),
    }, () => {}, text => draft.push(text));
    session.registerHold(waiting.cancel);
    const pending = waiting.press("mic");
    await Promise.resolve();
    switchSession();
    grant(stream);
    await pending;
    assert.deepEqual(calls, ["closed"]);
    let finish!: () => void;
    let signal: AbortSignal | undefined;
    const delayed = pushToTalk(async (request, cancellation) => {
      if (request.action === "check") return { ready: true };
      signal = cancellation;
      await new Promise<void>(resolve => { finish = resolve; });
      return { heard: "previous account" };
    }, mic, () => {}, text => draft.push(text));
    session.registerHold(delayed.cancel);
    await delayed.press("mic");
    const done = delayed.release("mic");
    switchSession();
    assert.ok(signal?.aborted);
    finish();
    await done;
    assert.deepEqual(draft, []);
  });
}

for (const condition of ["heavy", "pressure", "lease"] as const) {
  test(condition + " blocks capture and is checked again on release", async () => {
    const { state, talk, lease, calls, draft } = fixture();
    function set(value: boolean) {
      if (condition !== "lease") state[condition] = value;
      else if (value) assert.ok(lease.tryAcquireAgent("other"));
      else lease.release("other");
    }
    set(true);
    await talk.press("1");
    assert.deepEqual(calls, []);
    set(false);
    await talk.press("2");
    set(true);
    await talk.release("2");
    assert.deepEqual(calls, ["open", "record", "closed"]);
    assert.deepEqual(draft, []);
    if (condition === "lease") assert.ok(lease.busy());
  });
}

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Piper needs local assets and pipes raw samples at the configured rate", async t => {
  const dir = mkdtempSync(join(tmpdir(), "speech-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "sys.onnx.json"), JSON.stringify({ audio: { sample_rate: 22050 } }));
  let invoked = false;
  const engine = windowsSpeech(dir, "piper", async (file, args, input) => {
    invoked = true;
    assert.ok(file.endsWith("piper.exe"));
    assert.equal(args[0], "-m");
    assert.ok(args[1].endsWith("sys.onnx"));
    assert.equal(input.toString(), "one two\n");
    assert.equal(args[2], "--output-raw");
    return Buffer.alloc(2);
  });
  assert.equal(engine.installed(), false);
  const service = voiceService(engine, { lease: createInferenceLease(), mode: () => "balanced", heavy: async () => false, pressure: () => false });
  assert.deepEqual(await service(speech), { error: missing });
  assert.equal(invoked, false);
  const audio = await engine.speak("one\ntwo", voices.sys);
  assert.equal(audio.readUInt32LE(24), 22050);
  assert.equal(audio.readUInt32LE(28), 44100);
  assert.equal(invoked, true);
});
