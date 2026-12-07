import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { createFixtureEngine } from "../voice/engine.ts";
import { encodeWav } from "../voice/wav.ts";
import { createVerifier } from "./voice-store.ts";
import { createMissionHost } from "./router.ts";

async function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "voice-host-"));
  const password = "isolated-voice-test-pw";
  const engine = createFixtureEngine(); // labelled fixture: tones, no speech
  const host = createMissionHost({ dataDir, operatorEmail: "operator@localhost", operatorPassword: password, previewSession: false, sessionMs: 3_600_000, voiceEngine: engine });
  const raw = (path: string, method = "GET", headers: Record<string, string> = {}, body?: BodyInit) => host.handle(new Request("http://localhost/api/v1/" + path, { method, headers, body }));
  const cookie = (await raw("auth/login", "POST", { "x-mc-request": "1" }, JSON.stringify({ email: "operator@localhost", password }))).headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, method = "GET", body?: object, headers: Record<string, string> = {}) =>
    raw(path, method, { "x-mc-request": "1", cookie, ...(body ? { "content-type": "application/json" } : {}), ...headers }, body ? JSON.stringify(body) : undefined);
  return { host, raw, call, cookie, engine, dataDir, close: () => { host.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}
const clip = (ms: number, text?: string) => encodeWav(new Int16Array((16000 * ms) / 1000).fill(4000), 16000, text ? [{ id: "mcfx", data: new TextEncoder().encode(text) }] : []);
const tree = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort();

it("voice routes: operator only, same-origin writes only", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.raw("voice/state")).status, 404, "no session: indistinguishable from a missing route");
    assert.equal((await f.raw("voice/speak", "POST", { "x-mc-request": "1", "content-type": "application/json" }, "{}")).status, 404);
    assert.equal((await f.raw("voice/state", "GET", { cookie: f.cookie })).status, 200);
    assert.equal((await f.raw("voice/speak", "POST", { cookie: f.cookie, "content-type": "application/json" }, "{}")).status, 403, "no same-origin header");
    assert.equal((await f.raw("voice/speak", "POST", { cookie: f.cookie, "x-mc-request": "1", origin: "https://evil.example", "content-type": "application/json" }, "{}")).status, 403, "foreign origin");
    assert.equal((await f.raw("voice/transcribe", "POST", { cookie: f.cookie, "content-type": "audio/wav" }, new Uint8Array(clip(800)))).status, 403);
    assert.equal((await f.raw("voice/transcribe", "POST", { "x-mc-request": "1", "content-type": "audio/wav" }, new Uint8Array(clip(800)))).status, 404);
  } finally { f.close(); }
});

it("voice routes: state is honest about the fixture, settings validate and persist, kiosk cannot change them", async () => {
  const f = await fixture();
  try {
    const s = (await (await f.call("voice/state")).json()) as any;
    assert.equal(s.engine.fixture, true);
    assert.match(s.engine.label, /FIXTURE/);
    assert.equal(Object.keys(s.settings.characters).length, 8);
    const next = { ...s.settings, globalMute: true, master: 0.5 };
    next.characters = { ...next.characters, claude: { voice: "Edwin", speed: 0.9, volume: 0.6, mute: false } };
    assert.equal((await f.call("voice/settings", "PUT", next)).status, 200);
    assert.equal(((await (await f.call("voice/state")).json()) as any).settings.characters.claude.speed, 0.9);
    assert.equal((await f.call("voice/settings", "PUT", { ...next, master: 3 })).status, 400);
    assert.equal((await f.call("voice/settings", "PUT", { ...next, extra: 1 })).status, 400);
    assert.equal((await f.call("voice/settings", "PUT", next, { "x-mc-surface": "kiosk" })).status, 403);
  } finally { f.close(); }
});

it("voice routes: replies are spoken with an envelope and audio; muted replies give subtitles only; kiosk refuses replies", async () => {
  const f = await fixture();
  try {
    const r = await f.call("voice/speak", "POST", { character: "ozo", event: "reply", text: "Good morning. **Three** tasks are done." });
    assert.equal(r.status, 202);
    const { id } = (await r.json()) as any;
    for (let i = 0; i < 50 && !((await (await f.call("voice/events?device=devicea0001")).json()) as any).events.length; i++) await new Promise((x) => setTimeout(x, 20));
    const ev = ((await (await f.call("voice/events?after=0&device=devicea0001")).json()) as any).events;
    assert.equal(ev[0].type, "ready");
    assert.equal(ev[0].text, "Good morning. Three tasks are done.");
    assert.ok(ev[0].envelope.length > 4 && ev[0].durationMs > 0);
    const audio = await f.call(`voice/audio/${id}?device=devicea0001`);
    assert.equal(audio.headers.get("content-type"), "audio/wav");
    assert.equal(Buffer.from(await audio.arrayBuffer()).subarray(0, 4).toString(), "RIFF");
    assert.equal(((await (await f.call(`voice/events?after=${ev.at(-1).seq}&device=devicea0001`)).json()) as any).events.length, 0);
    assert.equal((await f.call("voice/speak", "POST", { character: "ozo", event: "reply", text: "private" }, { "x-mc-surface": "kiosk" })).status, 403);
    const s = (await (await f.call("voice/state")).json()) as any;
    await f.call("voice/settings", "PUT", { ...s.settings, globalMute: true });
    const muted = (await (await f.call("voice/speak", "POST", { character: "ozo", event: "reply", text: "Hello again" })).json()) as any;
    assert.equal(muted.state, "muted");
    assert.equal(f.engine.calls.speak, 1, "a muted line never reaches the engine");
    assert.equal((await f.call("voice/speak", "POST", { character: "ozo", event: "progress", ref: "x" })).status, 400, "there is no progress event");
    assert.equal((await f.call("voice/speak", "POST", { character: "ozo", event: "task_finished", ref: "made-up-task" })).status, 409, "an invented task cannot be announced");
  } finally { f.close(); }
});

it("voice routes: transcription caps, and nothing is stored in the data directory", async () => {
  const f = await fixture();
  try {
    const before = tree(f.dataDir);
    const post = (body: Uint8Array | Buffer, type = "audio/wav") => f.raw("voice/transcribe", "POST", { cookie: f.cookie, "x-mc-request": "1", "content-type": type, "content-length": String(body.length) }, new Uint8Array(body));
    const ok = await post(clip(1200, "open the approvals"));
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { text: "open the approvals", durationMs: 1200 });
    assert.equal((await post(Buffer.alloc(1_000_001))).status, 413);
    assert.equal((await post(clip(100))).status, 422);
    assert.equal((await post(clip(800), "application/json")).status, 415);
    assert.equal((await post(Buffer.from("this is not audio but it is long enough to look plausible....."))).status, 415);
    assert.deepEqual(tree(f.dataDir).filter((p) => !before.includes(p) && !/(\.sqlite|\.db)(-wal|-shm|-journal)?$/.test(p)), [], "no audio or transcript file was written");
    assert.equal(f.engine.calls.transcribe, 1, "rejected clips never reached the engine");
  } finally { f.close(); }
});

it("voice verifier: only a pending approval or a task in the right final state is genuine", () => {
  // Reduced tables with the real column names the verifier reads (agent_tasks.id/agent_id/state, agent_approvals.id/task_id/state).
  const db = new DatabaseSync(":memory:");
  db.exec("create table agent_tasks (id text primary key, agent_id text, state text); create table agent_approvals (id text primary key, task_id text, state text);");
  db.exec("insert into agent_tasks values ('t1','claude','succeeded'),('t2','claude','failed'),('t3','unknown-agent','running'),('t4','qwen','awaiting_approval');");
  db.exec("insert into agent_approvals values ('a1','t4','pending'),('a2','t4','granted');");
  const v = createVerifier(db);
  assert.deepEqual(v("task_finished", "t1"), { ok: true, character: "claude" });
  assert.equal(v("task_finished", "t2").ok, false);
  assert.deepEqual(v("task_failed", "t2"), { ok: true, character: "claude" });
  assert.equal(v("task_finished", "t3").ok, false);
  assert.equal(v("task_finished", "nope").ok, false);
  assert.deepEqual(v("approval_needed", "a1"), { ok: true, character: "qwen" });
  assert.equal(v("approval_needed", "a2").ok, false);
  assert.equal(v("alert", "x").ok, false, "alerts are not wired until Sys's incident store is merged");
  const wired = createVerifier(db, (ref) => (ref === "inc-1" ? { severity: "high" } : ref === "inc-2" ? { severity: "weird" } : undefined));
  assert.deepEqual(wired("alert", "inc-1"), { ok: true, character: "sys", severity: "high" });
  assert.equal(wired("alert", "inc-2").ok, false, "an unknown severity is never announced");
  assert.equal(wired("alert", "inc-3").ok, false);
  db.close();
});

it("voice routes: the last device to interact owns audio; other devices get subtitles only and cannot fetch the audio", async () => {
  const f = await fixture();
  try {
    const { id } = (await (await f.call("voice/speak", "POST", { character: "ozo", event: "reply", text: "Hello there." })).json()) as any;
    const A = "devicea0001", B = "deviceb0002";
    for (let i = 0; i < 50 && !((await (await f.call(`voice/events?device=${A}`)).json()) as any).events.length; i++) await new Promise((x) => setTimeout(x, 20));
    // A polled first while nobody held the lease, so A owns audio. B gets the same line as a subtitle without audio.
    const a = (await (await f.call(`voice/events?after=0&device=${A}`)).json()) as any;
    const b = (await (await f.call(`voice/events?after=0&device=${B}`)).json()) as any;
    assert.equal(a.audioOwner, true); assert.ok(a.events[0].audioUrl && a.events[0].envelope);
    assert.equal(b.audioOwner, false); assert.equal(b.events[0].text, a.events[0].text);
    assert.equal(b.events[0].audioUrl, undefined); assert.equal(b.events[0].envelope, undefined); assert.equal(b.events[0].audio, false);
    assert.equal((await f.call(`voice/audio/${id}?device=${B}`)).status, 409);
    assert.equal((await f.call(`voice/audio/${id}`)).status, 409, "no device id: no audio");
    assert.equal((await f.call(`voice/audio/${id}?device=${A}`)).status, 200);
    // B interacts: it takes over at once, and A is now subtitles only.
    assert.equal((await (await f.call("voice/lease", "POST", { device: B })).json() as any).audioOwner, true);
    assert.equal((await f.call(`voice/audio/${id}?device=${A}`)).status, 409);
    assert.equal((await f.call(`voice/audio/${id}?device=${B}`)).status, 200);
    assert.equal(((await (await f.call(`voice/state?device=${B}`)).json()) as any).audioOwner, true);
    assert.equal(((await (await f.call(`voice/state?device=${A}`)).json()) as any).audioOwner, false);
    assert.equal((await f.call("voice/lease", "POST", { device: "x" })).status, 400, "a malformed id is refused");
    assert.equal((await f.raw("voice/lease", "POST", { cookie: f.cookie, "content-type": "application/json" }, JSON.stringify({ device: B }))).status, 403, "same-origin header required");
  } finally { f.close(); }
});

it("voice routes: the kiosk never receives a conversation reply, only fixed announcements; replies stay off until opted in", async () => {
  const f = await fixture();
  try {
    const A = "devicea0001";
    const state = (await (await f.call("voice/state")).json()) as any;
    assert.equal(state.settings.speakReplies, false);
    assert.equal(((await (await f.call("voice/speak", "POST", { character: "ozo", event: "reply", ref: "m1", text: "Private note for the operator." })).json()) as any).state, "replies_off");
    assert.equal((await f.call("voice/settings", "PUT", { ...state.settings, speakReplies: true, replyMaxChars: 120 })).status, 200);
    assert.equal((await f.call("voice/speak", "POST", { character: "ozo", event: "reply", ref: "m1", text: "Private note for the operator." })).status, 202);
    for (let i = 0; i < 50 && !((await (await f.call(`voice/events?device=${A}`)).json()) as any).events.length; i++) await new Promise((x) => setTimeout(x, 20));
    const operator = (await (await f.call(`voice/events?after=0&device=${A}`)).json()) as any;
    const kiosk = (await (await f.call(`voice/events?after=0&device=${A}`, "GET", undefined, { "x-mc-surface": "kiosk" })).json()) as any;
    assert.equal(operator.events.length, 1);
    assert.equal(kiosk.events.length, 0, "no reply text reaches the kiosk");
    assert.equal((await f.call("voice/settings", "PUT", { ...state.settings, speakReplies: true, replyMaxChars: 5 })).status, 400);
  } finally { f.close(); }
});
