import { ZodError } from "zod";
import { type SessionUser } from "./auth.ts";
import { VoiceError, type Surface, type VoiceService } from "../voice/service.ts";
import { settingsSchema, type createVoiceStore } from "./voice-store.ts";
import { castingDefaults } from "../voice/casting.ts";
import { z } from "zod";
import { DEVICE_ID, type Lease } from "../voice/lease.ts";

type Context = {
  request: Request; path: string; json: (body: unknown, status?: number) => Response; read: () => Promise<Record<string, unknown>>;
  bytes: (max: number) => Promise<Buffer>; operator: () => SessionUser | null;
};

const speakBody = z.strictObject({ character: z.string().max(20), event: z.string().max(20), ref: z.string().max(80).optional(), text: z.string().max(4000).optional() });

/** Operator only. Writes already passed the same-origin check in the dispatcher. */
export function createVoiceRouter(service: VoiceService, store: ReturnType<typeof createVoiceStore>, lease: Lease) {
  return async function handle(ctx: Context): Promise<Response> {
    const { request, json } = ctx;
    if (!ctx.operator()) return json({ error: "not_found" }, 404);
    const route = ctx.path.slice("/api/v1/voice/".length);
    const surface: Surface = request.headers.get("x-mc-surface") === "kiosk" ? "kiosk" : "operator";
    const m = request.method;
    const query = new URL(request.url).searchParams;
    const device = DEVICE_ID.test(query.get("device") ?? "") ? query.get("device")! : "";
    try {
      if (route === "state" && m === "GET") {
        return json({
          settings: store.load(), casting: castingDefaults, engine: service.engine(), engineHealthy: await service.health(), queued: service.queued(),
          cache: service.cacheStats(), limits: service.limits, surface, audioOwner: device ? lease.owns(device) : false,
          note: "Voices speak only real events and the operator's own replies. Microphone audio is never stored.",
        });
      }
      if (route === "settings" && m === "PUT") {
        if (surface === "kiosk") return json({ error: "kiosk_read_only" }, 403);
        store.save(settingsSchema.parse(await ctx.read()) as never);
        return json({ settings: store.load() });
      }
      if (route === "speak" && m === "POST") {
        const b = speakBody.parse(await ctx.read());
        return json(service.speak({ ...b, surface }), 202);
      }
      if (route === "lease" && m === "POST") {
        const b = z.strictObject({ device: z.string().regex(DEVICE_ID) }).parse(await ctx.read());
        return json({ audioOwner: lease.claim(b.device) });
      }
      if (route === "events" && m === "GET") {
        const after = Number(query.get("after") ?? 0);
        const owner = device ? lease.touch(device, query.get("visible") !== "0") : false;
        // A device that does not hold the lease gets the lines as subtitles only: no audio address, no envelope.
        // The kiosk is a shared screen: it never receives a conversation reply, only the fixed announcements.
        const events = service.events(Number.isFinite(after) ? after : 0).filter((e) => surface !== "kiosk" || e.event !== "reply").map((e) => (owner || e.type !== "ready" ? e : { ...e, audioUrl: undefined, envelope: undefined, volume: undefined, audio: false }));
        return json({ events, audioOwner: owner });
      }
      const audio = /^audio\/(vo-[a-f0-9]{12})$/.exec(route);
      if (audio && m === "GET") {
        if (!device || !lease.owns(device)) return json({ error: "not_audio_owner" }, 409);
        const out = service.audio(audio[1]!);
        if (!out) return json({ error: "not_found" }, 404);
        return new Response(new Uint8Array(out.wav), { headers: { "content-type": "audio/wav", "cache-control": "no-store" } });
      }
      if (route === "transcribe" && m === "POST") {
        if (!/^audio\/(x-)?wav/.test(request.headers.get("content-type") ?? "")) return json({ error: "bad_audio" }, 415);
        // The cap is enforced while reading, so an oversized upload is cut off rather than held in memory.
        let clip: Buffer;
        try { clip = await ctx.bytes(service.limits.maxClipBytes); } catch { return json({ error: "clip_too_large" }, 413); }
        return json(await service.transcribe(clip, surface));
      }
      if (route === "queue" && m === "DELETE") { service.clear(); return json({ ok: true }); }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof VoiceError) return json({ error: error.message }, error.status);
      if (error instanceof ZodError || error instanceof SyntaxError) return json({ error: "invalid" }, 400);
      return json({ error: "internal" }, 500);
    }
  };
}
export type VoiceHandler = ReturnType<typeof createVoiceRouter>;
