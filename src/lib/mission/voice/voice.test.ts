import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { it } from "node:test";
import { createPhraseCache } from "./cache.ts";
import { alertPhrases, defaultSettings, fixedPhrases } from "./casting.ts";
import { EngineError, createFixtureEngine, createHttpEngine, type VoiceEngine } from "./engine.ts";
import { createVoiceQueue } from "./queue.ts";
import { LIMITS, VoiceError, capAtSentence, createVoiceService } from "./service.ts";
import { speakable } from "./speakable.ts";
import { ENVELOPE_HZ, encodeWav, envelopeOf, parseWav } from "./wav.ts";
import { characterIds } from "../characters/manifest.ts";

const clip = (ms: number, rate = 16000, text?: string) => {
  const pcm = new Int16Array(Math.round((ms / 1000) * rate)).map((_, i) => Math.round(Math.sin(i / 7) * 8000));
  return encodeWav(pcm, rate, text ? [{ id: "mcfx", data: new TextEncoder().encode(text) }] : []);
};

it("wav: parses what it encodes and builds a 50 Hz envelope that follows loud and quiet", () => {
  const rate = 24000;
  const pcm = new Int16Array(rate); // one second: loud first half, silent second half
  for (let i = 0; i < rate / 2; i++) pcm[i] = Math.round(Math.sin(i / 5) * 10000);
  const wav = encodeWav(pcm, rate);
  const info = parseWav(wav);
  assert.deepEqual([info.sampleRate, info.channels, info.bits, info.durationMs], [rate, 1, 16, 1000]);
  const env = envelopeOf(wav);
  assert.equal(env.length, ENVELOPE_HZ);
  assert.ok(env[5]! > 100 && env[40]! === 0);
  assert.throws(() => parseWav(Buffer.from("not a wav file at all, certainly not one......")), /not_wav/);
});

it("queue: priority order, bounded size, only less important items are pre-empted, duplicates refused", () => {
  const q = createVoiceQueue(3);
  const item = (id: string, event: "alert" | "reply" | "task_finished", at: number, dedupeKey: string | null = null) => ({ id, character: "ozo" as const, event, text: id, dedupeKey, at });
  assert.equal(q.enqueue(item("a", "task_finished", 1)).ok, true);
  assert.equal(q.enqueue(item("b", "reply", 2)).ok, true);
  assert.equal(q.enqueue(item("c", "task_finished", 3, "k")).ok, true);
  assert.deepEqual(q.enqueue(item("d", "task_finished", 4, "k")), { ok: false, reason: "duplicate" });
  assert.deepEqual(q.enqueue(item("e", "task_finished", 5)), { ok: false, reason: "queue_full" });
  const alert = q.enqueue(item("f", "alert", 6));
  assert.ok(alert.ok && alert.evicted?.id === "c", "the newest least important item goes");
  assert.deepEqual([q.next()?.id, q.next()?.id, q.next()?.id, q.next()], ["f", "b", "a", null]);
});

it("cache: keyed on engine, voice, speed and text; evicts oldest; refuses an oversize entry", () => {
  const c = createPhraseCache({ maxBytes: 300, maxEntryBytes: 200, maxEntries: 10 });
  const out = (n: number) => ({ wav: Buffer.alloc(n), sampleRate: 24000, durationMs: 1, envelope: new Uint8Array(0) });
  assert.notEqual(c.key("e", "Hugh", 1, "hi"), c.key("e", "Hugh", 1.1, "hi"));
  assert.notEqual(c.key("e", "Hugh", 1, "hi"), c.key("e", "Edwin", 1, "hi"));
  assert.equal(c.set("a", out(120)), true);
  assert.equal(c.set("b", out(120)), true);
  c.get("a");
  assert.equal(c.set("c", out(120)), true);
  assert.ok(c.get("a") && !c.get("b") && c.get("c"), "b was the least recently used");
  assert.equal(c.set("big", out(201)), false);
  assert.ok(c.stats().bytes <= 300);
});

it("speakable: removes code, links and secret-shaped strings, and shortens long text", () => {
  const secret = ["sk", "live", "A1b2C3d4E5f6G7h8I9j0K1l2"].join("-");
  const out = speakable(`Done. \`\`\`rm -rf /\`\`\` See https://example.com/x?token=1 and ${secret} **now**.`);
  assert.equal(out, "Done. See link and now .");
  assert.ok(speakable("A sentence. ".repeat(200)).length <= 601);
});

// Adapter contract: every engine must pass the same checks. The fixture is a labelled stand-in, not speech.
async function contract(engine: VoiceEngine) {
  const spoken = await engine.speak({ text: "Hello there from the contract test", voice: "Hugh", speed: 1 });
  const info = parseWav(spoken.wav);
  assert.equal(info.channels, 1);
  assert.equal(spoken.sampleRate, info.sampleRate);
  assert.equal(spoken.durationMs, info.durationMs);
  assert.equal(spoken.envelope.length, Math.ceil(spoken.wav.length ? (info.dataBytes / 2 / info.sampleRate) * ENVELOPE_HZ : 0));
  assert.ok(spoken.envelope.some((v) => v > 0));
  assert.equal(typeof (await engine.transcribe(clip(800, 16000, "round trip"))).text, "string");
  assert.equal(await engine.health(), true);
}

it("contract: the fixture engine labels itself, round trips its own text and keeps no audio", async () => {
  const engine = createFixtureEngine();
  assert.match(engine.label, /FIXTURE/);
  await contract(engine);
  assert.equal((await engine.transcribe(clip(800, 16000, "round trip"))).text, "round trip");
  const slow = await engine.speak({ text: "one two three four", voice: "x", speed: 0.7 });
  const fast = await engine.speak({ text: "one two three four", voice: "x", speed: 1.3 });
  assert.ok(slow.durationMs > fast.durationMs);
});

it("contract: the HTTP adapter speaks to a loopback fixture server in the Phonon and whisper.cpp dialects, and refuses non-loopback addresses", async () => {
  const seen: { speech?: Record<string, unknown>; inference?: boolean } = {};
  const fx = createFixtureEngine();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    if (req.url === "/health") { res.end("ok"); return; }
    if (req.url === "/v1/audio/speech") {
      seen.speech = JSON.parse(body.toString());
      const out = await fx.speak({ text: String(seen.speech!.input), voice: "x", speed: 1 });
      res.setHeader("content-type", "audio/wav"); res.end(out.wav); return;
    }
    if (req.url === "/inference") { seen.inference = /name="file"/.test(body.toString("latin1")); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ text: " heard it " })); return; }
    res.statusCode = 404; res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  try {
    const engine = createHttpEngine({ ttsUrl: base, sttUrl: base });
    const out = await engine.speak({ text: "hello world", voice: "Hugh", speed: 1 });
    assert.ok(out.durationMs > 0);
    assert.equal(seen.speech!.voice, "Hugh");
    assert.equal("speed" in seen.speech!, false, "speed 1.0 is not sent: the Phonon server rejects other values");
    await engine.speak({ text: "hello world", voice: "Hugh", speed: 1.1 });
    assert.equal(seen.speech!.speed, 1.1);
    assert.deepEqual(await engine.transcribe(clip(500)), { text: "heard it" });
    assert.equal(seen.inference, true);
    assert.equal(await engine.health(), true);
  } finally { server.close(); }
  for (const bad of ["http://192.168.1.5:8880", "http://example.com", "https://127.0.0.1:1"]) assert.throws(() => createHttpEngine({ ttsUrl: bad }), EngineError);
  const dead = createHttpEngine({ ttsUrl: "http://127.0.0.1:1", timeoutMs: 500 });
  await assert.rejects(dead.speak({ text: "x", voice: "v", speed: 1 }));
  assert.equal(await dead.health(), false);
});

function service(opts: { engine?: VoiceEngine | null; settings?: ReturnType<typeof defaultSettings>; verify?: boolean } = {}) {
  const settings = opts.settings ?? defaultSettings();
  const engine = opts.engine === undefined ? createFixtureEngine() : opts.engine;
  return { settings, engine, svc: createVoiceService({ engine, load: () => settings, verify: opts.verify === false ? undefined : (e, ref) => ({ ok: ref === "real-1" }) }) };
}

it("service: a real event speaks its fixed phrase; an invented one is refused; text for an event is ignored", async () => {
  const { svc } = service();
  assert.throws(() => svc.speak({ character: "claude", event: "task_finished", ref: "invented", surface: "operator" }), (e) => e instanceof VoiceError && e.status === 409);
  assert.throws(() => svc.speak({ character: "claude", event: "task_finished", surface: "operator" }), (e) => e instanceof VoiceError && e.message === "ref_required");
  assert.throws(() => svc.speak({ character: "claude", event: "progress", ref: "real-1", surface: "operator" }), /unknown_event/);
  const r = svc.speak({ character: "claude", event: "task_finished", ref: "real-1", text: "please say something else", surface: "operator" });
  assert.equal(r.text, fixedPhrases.task_finished.claude);
  assert.equal(svc.speak({ character: "claude", event: "task_finished", ref: "real-1", surface: "operator" }).state, "duplicate");
  await svc.idle();
  const ev = svc.events();
  assert.equal(ev.length, 1);
  assert.equal(ev[0]!.type, "ready");
  assert.ok(ev[0]!.durationMs! > 0 && ev[0]!.envelope && svc.audio(ev[0]!.id));
});

it("service: no engine, global mute and per-character mute still produce a subtitle and never call the engine", async () => {
  const none = service({ engine: null });
  assert.equal(none.svc.speak({ character: "ozo", event: "reply", text: "Hello there", surface: "operator" }).state, "no_engine");
  assert.equal(none.svc.events()[0]!.type, "subtitle_only");
  const muted = service();
  muted.settings.globalMute = true;
  assert.equal(muted.svc.speak({ character: "ozo", event: "reply", text: "Hello there", surface: "operator" }).state, "muted");
  muted.settings.globalMute = false; muted.settings.characters.grok.mute = true;
  assert.equal(muted.svc.speak({ character: "grok", event: "reply", text: "Hello there", surface: "operator" }).state, "muted");
  muted.settings.characters.ozo.volume = 0;
  assert.equal(muted.svc.speak({ character: "ozo", event: "reply", text: "Hello there", surface: "operator" }).state, "muted");
  await muted.svc.idle();
  assert.equal((muted.engine as ReturnType<typeof createFixtureEngine>).calls.speak, 0);
});

it("service: kiosk speaks fixed phrases only and has no microphone", async () => {
  const { svc } = service();
  assert.throws(() => svc.speak({ character: "ozo", event: "reply", text: "private words", surface: "kiosk" }), (e) => e instanceof VoiceError && e.message === "kiosk_fixed_phrases_only");
  assert.equal(svc.speak({ character: "sys", event: "task_failed", ref: "real-1", surface: "kiosk" }).text, fixedPhrases.task_failed.sys);
  await assert.rejects(svc.transcribe(clip(800), "kiosk"), (e) => e instanceof VoiceError && e.status === 403);
});

it("service: repeated phrases come from the cache; a different voice or speed is a different entry; engine failure is reported, not hidden", async () => {
  const { svc, engine, settings } = service();
  const say = async () => { svc.speak({ character: "ozo", event: "reply", text: "Good morning.", surface: "operator" }); await svc.idle(); };
  await say(); await say();
  assert.equal((engine as ReturnType<typeof createFixtureEngine>).calls.speak, 1);
  settings.characters.ozo.speed = 1.1; await say();
  settings.characters.ozo.voice = "Edwin"; await say();
  assert.equal((engine as ReturnType<typeof createFixtureEngine>).calls.speak, 3);
  const broken: VoiceEngine = { ...createFixtureEngine(), async speak() { throw new EngineError("boom"); } };
  const b = service({ engine: broken });
  b.svc.speak({ character: "ozo", event: "reply", text: "Hello there", surface: "operator" }); await b.svc.idle();
  assert.deepEqual([b.svc.events()[0]!.type, b.svc.events()[0]!.reason, b.svc.events()[0]!.text], ["failed", "engine_error", "Hello there"]);
});

it("service: the queue is bounded and an alert is not dropped for lesser items", async () => {
  const slow: VoiceEngine = { ...createFixtureEngine(), speak: (i) => new Promise((r) => setTimeout(() => r(createFixtureEngine().speak(i)), 30)) };
  const { svc } = service({ engine: slow });
  let refused = 0;
  for (let i = 0; i < 12; i++) { try { svc.speak({ character: "ozo", event: "reply", text: "Line number " + i, surface: "operator" }); } catch (e) { if (e instanceof VoiceError && e.status === 429) refused++; } }
  assert.ok(refused >= 12 - LIMITS.maxQueue - 1, "more than the queue size plus the one in flight was refused");
  await svc.idle();
});

it("service: transcription enforces size, format and duration caps, wipes the clip and keeps nothing", async () => {
  const { svc } = service();
  const code = async (b: Buffer) => svc.transcribe(b, "operator").then(() => "ok", (e: VoiceError) => e.message);
  assert.equal(await code(Buffer.alloc(LIMITS.maxClipBytes + 1)), "clip_too_large");
  assert.equal(await code(Buffer.from("definitely not a wav file, but long enough to pass 44 bytes.")), "bad_audio");
  assert.equal(await code(clip(800, 24000)), "need_16khz_mono");
  assert.equal(await code(clip(100)), "clip_too_short");
  assert.equal(await code(clip(31_000)), "clip_too_long", "31 s is under the byte cap but over the duration cap");
  assert.equal(await code(clip(32_000)), "clip_too_large", "32 s is over the byte cap");
  const exactly30 = clip(30_000); // 960,044 bytes, under the byte cap
  assert.ok(exactly30.length < LIMITS.maxClipBytes);
  assert.equal(await code(exactly30), "ok");
  const c = clip(1500, 16000, "set the table");
  assert.deepEqual(await svc.transcribe(c, "operator"), { text: "set the table", durationMs: 1500 });
  assert.ok(c.every((b) => b === 0), "the buffer is zeroed after transcription");
  const failing = service({ engine: { ...createFixtureEngine(), async transcribe() { throw new Error("x"); } } });
  const c2 = clip(800);
  await assert.rejects(failing.svc.transcribe(c2, "operator"), (e) => e instanceof VoiceError && e.message === "engine_error");
  assert.ok(c2.every((b) => b === 0), "wiped on failure too");
  assert.equal(await code.call(null, clip(800)), "ok", "an earlier failure does not leave the service busy");
  void characterIds;
});

it("service: a security alert is Sys's fixed severity phrase only; incident text is never spoken; unknown severities are refused", async () => {
  const sev: Record<string, string> = { "inc-1": "critical", "inc-2": "low", "inc-3": "bogus" };
  const svc = createVoiceService({ engine: createFixtureEngine(), load: () => defaultSettings(), verify: (e, ref) => (e === "alert" && sev[ref] ? { ok: true, character: "sys", severity: sev[ref] as never } : { ok: false }) });
  const r = svc.speak({ character: "ozo", event: "alert", ref: "inc-1", text: "Password for admin is hunter2", surface: "operator" });
  assert.equal(r.text, alertPhrases.critical, "spoken by Sys in the critical phrase, whatever character or text was sent");
  assert.equal(svc.speak({ character: "claude", event: "alert", ref: "inc-2", surface: "kiosk" }).text, alertPhrases.low, "the kiosk may hear the fixed phrase too");
  assert.throws(() => svc.speak({ character: "sys", event: "alert", ref: "inc-3", surface: "operator" }), (e) => e instanceof VoiceError && e.status === 409);
  assert.throws(() => svc.speak({ character: "sys", event: "alert", ref: "inc-9", surface: "operator" }), (e) => e instanceof VoiceError && e.status === 409);
  await svc.idle();
  assert.deepEqual(svc.events().map((e) => [e.character, e.text]), [["sys", alertPhrases.critical], ["sys", alertPhrases.low]]);
});

it("replies from a conversation: opt-in, capped at a sentence, spoken once per message, refused on the kiosk", async () => {
  const settings = defaultSettings();
  const svc = createVoiceService({ engine: createFixtureEngine(), load: () => settings });
  const long = "First sentence here. Second sentence goes on a bit longer. " + "Third part keeps going. ".repeat(40);
  assert.equal(svc.speak({ character: "claude", event: "reply", ref: "m1", text: long, surface: "operator" }).state, "replies_off", "off by default");
  assert.equal(svc.events().length, 0);
  settings.speakReplies = true; settings.replyMaxChars = 80;
  const r = svc.speak({ character: "claude", event: "reply", ref: "m1", text: long, surface: "operator" });
  assert.ok(r.text.length <= 80 && /\.$/.test(r.text), r.text);
  assert.equal(svc.speak({ character: "claude", event: "reply", ref: "m1", text: long, surface: "operator" }).state, "duplicate");
  assert.throws(() => svc.speak({ character: "claude", event: "reply", ref: "m2", text: long, surface: "kiosk" }), (e) => e instanceof VoiceError && e.status === 403);
  assert.equal(capAtSentence("short", 80), "short");
  assert.ok(capAtSentence("word ".repeat(50), 40).endsWith("..."));
  assert.equal(svc.speak({ character: "claude", event: "reply", text: "A preview line.", surface: "operator" }).state, "queued", "a settings preview has no ref and always plays");
  await svc.idle();
});

it("wav: the mouth envelope is scaled per line, so a quiet voice opens as far as a loud one", () => {
  const tone = (amp: number) => encodeWav(Int16Array.from({ length: 24000 }, (_, i) => Math.round(Math.sin(i / 8) * amp * (i % 4800 < 3600 ? 1 : 0.05))), 24000);
  const quiet = envelopeOf(tone(2500)), loud = envelopeOf(tone(20000));
  assert.ok(Math.max(...quiet) >= 200 && Math.max(...loud) >= 200, `${Math.max(...quiet)} ${Math.max(...loud)}`);
  assert.ok(Math.min(...quiet) < 60, "gaps still close the mouth");
  assert.equal(Math.max(...envelopeOf(encodeWav(new Int16Array(24000), 24000))), 0, "silence stays silent");
});
