import { TRANSCRIPT_EVENT } from "./use-voice-transcript";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type CharacterId } from "@/lib/mission/characters/manifest";
import { audioReady, play, stopSpeaking, unlock } from "./voice-player";
import { startRecording, type Recording } from "./push-to-talk";
import { surface, voiceApi, type VoiceEventRecord, type VoiceState } from "./voice-api";

type Caption = { id: string; character: CharacterId; text: string; note?: string };
const name = (id: CharacterId) => id.charAt(0).toUpperCase() + id.slice(1);
const reasons: Record<string, string> = { global_mute: "Muted", muted: "Muted", no_engine: "No voice engine is running", engine_error: "The voice engine could not speak this", cleared: "Cleared", queue_full: "Too many lines waiting" };

/**
 * Subtitles for every spoken or muted line, a global mute, and push to talk. It speaks only what the host announces as a real
 * event. On the tablet kiosk it shows subtitles and plays the fixed notification phrases; it has no microphone button.
 */
export function VoiceDock() {
  const kiosk = surface() === "kiosk";
  const [state, setState] = useState<VoiceState | null>(null);
  const [captions, setCaptions] = useState<Caption[]>([]);
  const [on, setOn] = useState(false);
  const [talking, setTalking] = useState(false);
  const [heard, setHeard] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const seq = useRef<number | null>(null);
  const recording = useRef<Recording | null>(null);
  const playing = useRef(Promise.resolve());

  const refresh = useCallback(() => { void voiceApi.state().then(setState).catch(() => setState(null)); }, []);
  useEffect(() => { refresh(); const t = setInterval(refresh, 30_000); return () => clearInterval(t); }, [refresh]);

  useEffect(() => {
    if (!state) return;
    let stopped = false;
    const poll = async () => {
      if (document.visibilityState !== "visible") return; // a hidden page neither speaks nor shows captions
      try {
        const { events } = await voiceApi.events(seq.current ?? 0);
        if (stopped) return;
        if (events.length === 0) { if (seq.current === null) seq.current = 0; return; } // an empty first poll still sets the mark, so the next line shows
        const latest = events[events.length - 1]!.seq;
        if (seq.current === null) { seq.current = latest; return; } // the first poll only sets the mark: old lines are not replayed
        seq.current = latest;
        for (const e of events) handle(e);
      } catch { /* the next poll retries */ }
    };
    const handle = (e: VoiceEventRecord) => {
      if (e.type === "dropped") return;
      const elsewhere = e.type === "ready" && e.audio === false;
      const caption: Caption = { id: e.id, character: e.character, text: e.text, note: e.reason ? reasons[e.reason] ?? e.reason : elsewhere ? "Playing on another device" : undefined };
      setCaptions((c) => [...c.slice(-2), caption]);
      setTimeout(() => setCaptions((c) => c.filter((x) => x.id !== e.id)), Math.max(4000, (e.durationMs ?? 0) + 2500));
      if (e.type === "ready" && e.audioUrl && audioReady()) playing.current = playing.current.then(() => play(e)).catch(() => {});
    };
    const t = setInterval(poll, 1500);
    void poll();
    return () => { stopped = true; clearInterval(t); };
  }, [state === null]); // eslint-disable-line react-hooks/exhaustive-deps

  // The last device to be used owns playback. A touch or key press here claims it; the others then show subtitles only.
  useEffect(() => {
    if (!state || kiosk) return;
    let last = 0;
    const claim = () => {
      if (Date.now() - last < 10_000 || document.visibilityState !== "visible") return;
      last = Date.now();
      void voiceApi.claim().catch(() => {});
    };
    window.addEventListener("pointerdown", claim, { passive: true });
    window.addEventListener("keydown", claim, { passive: true });
    return () => { window.removeEventListener("pointerdown", claim); window.removeEventListener("keydown", claim); };
  }, [state === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const setMute = async (globalMute: boolean) => {
    if (!state || kiosk) return;
    if (globalMute) { stopSpeaking(); void voiceApi.clear().catch(() => {}); }
    const next = { ...state.settings, globalMute };
    setState({ ...state, settings: next });
    try { await voiceApi.save(next); } catch { refresh(); }
  };

  const press = async () => {
    if (talking || kiosk || state?.settings.globalMute) return;
    setProblem(null); setHeard(null);
    try {
      stopSpeaking();
      recording.current = await startRecording(() => void release());
      setTalking(true);
    } catch { setProblem("The microphone is not available. Check the browser permission."); }
  };
  const release = async () => {
    const rec = recording.current;
    if (!rec) return;
    recording.current = null; setTalking(false);
    const wav = await rec.stop();
    if (!wav || wav.length < 1000) return;
    try {
      const { text } = await voiceApi.transcribe(wav);
      // A text box on the page (the Ozo message box) may take the transcript as editable text. If one does, it is not shown twice.
      const taken = !window.dispatchEvent(new CustomEvent(TRANSCRIPT_EVENT, { detail: { text }, cancelable: true }));
      setHeard(taken ? null : text || "(nothing was heard)");
      if (taken) setProblem(null);
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      setProblem(code === "no_engine" ? "No speech engine is running, so push to talk is unavailable." : code === "clip_too_short" ? "Hold the button while you speak." : "That did not transcribe. Try again.");
    }
  };
  useEffect(() => { const off = () => void release(); window.addEventListener("blur", off); return () => window.removeEventListener("blur", off); }, []);
  useEffect(() => () => { void recording.current?.stop(); }, []);

  if (!state) return null;
  const muted = state.settings.globalMute;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-40 flex flex-col items-center gap-2 px-3 md:bottom-4" data-testid="voice-dock">
      <div aria-live="polite" className="flex w-full max-w-2xl flex-col items-center gap-1">
        {captions.map((c) => (
          <p key={c.id} className="pointer-events-auto max-w-full rounded-2xl border border-border bg-surface px-4 py-2 text-sm text-fg shadow-card">
            <span className="font-medium">{name(c.character)}</span>: {c.text}{c.note ? <span className="text-muted"> ({c.note})</span> : null}
          </p>
        ))}
      </div>
      {(heard !== null || problem) && (
        <div className="pointer-events-auto w-full max-w-2xl rounded-2xl border border-border bg-surface p-3 text-sm shadow-card">
          {problem ? <p role="status" className="text-bad">{problem}</p> : (
            <>
              <label className="grid gap-1"><span className="text-muted">What I heard (edit it, then copy it where you need it)</span>
                <textarea className="min-h-16 rounded-lg border border-border bg-bg p-2 text-fg" value={heard ?? ""} onChange={(e) => setHeard(e.target.value)} />
              </label>
              <div className="mt-2 flex gap-2">
                <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard?.writeText(heard ?? "")}>Copy</Button>
                <Button size="sm" variant="ghost" onClick={() => setHeard(null)}>Dismiss</Button>
              </div>
            </>
          )}
        </div>
      )}
      <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-border bg-surface p-1 shadow-card">
        {!on && !muted && <Button size="sm" variant="secondary" onClick={() => void unlock().then(setOn)}>Enable voice</Button>}
        <Button size="sm" variant={muted ? "danger" : "ghost"} aria-pressed={muted} onClick={() => void setMute(!muted)} disabled={kiosk}>{muted ? "Voice muted" : "Mute voice"}</Button>
        {!kiosk && (
          <Button
            size="sm" variant={talking ? "default" : "secondary"} disabled={muted || !state.engine} aria-pressed={talking}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); void press(); }}
            onPointerUp={() => void release()} onPointerCancel={() => void release()} onContextMenu={(e) => e.preventDefault()}
            title={state.engine ? "Hold to talk. The microphone is on only while you hold this." : "No speech engine is running"}
          >{talking ? "Listening. Release to send" : "Hold to talk"}</Button>
        )}
      </div>
    </div>
  );
}
