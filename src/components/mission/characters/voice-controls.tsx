import { createVoiceSession } from "@/lib/mission/characters/voice-session";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import { browserMic, pushToTalk } from "@/lib/mission/characters/push-to-talk";
import { Subtitle } from "@/lib/mission/characters/subtitle";
import { missing, voices, type VoiceService } from "@/lib/mission/characters/voices";

const session = createVoiceSession();
const local: VoiceService = async (request, signal = session.signal()) => {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return { error: missing };
  const response = await fetch("/api/v1/voice", {
    method: "POST", signal,
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: { "x-mc-request": "1", "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  return response.ok ? response.json() : { error: "Voice unavailable" };
};

const { change, stop: stopPlayback } = session;
const useVoice = () => useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
const button = "min-h-8 rounded-md border border-border px-2 text-xs hover:bg-surface-2 disabled:opacity-40";

export function VoiceControls({
  setText,
  disabled = false,
}: {
  setText?: Dispatch<SetStateAction<string>>;
  disabled?: boolean;
}) {
  const { enabled, muted } = useVoice();
  const [status, setStatus] = useState("");
  const [checking, setChecking] = useState(false);
  async function toggle() {
    talk.cancel();
    if (enabled) {
      change({ enabled: false, muted });
      return;
    }
    const signal = session.signal();
    setChecking(true);
    try {
      const result = await local({ action: "check" });
      if (!signal.aborted && "ready" in result) change({ enabled: true, muted });
      else if (!signal.aborted) setStatus("error" in result ? result.error : "Voice unavailable");
    } catch {
      if (!signal.aborted) setStatus("Could not check voice.");
    } finally {
      setChecking(false);
    }
  }
  const talk = useMemo(
    () => pushToTalk(local, browserMic, setStatus, (words) => setText?.((old) => (old ? old + " " + words : words))),
    [setText],
  );
  useEffect(() => {
    const cancel = () => talk.cancel();
    const unregister = session.registerHold(cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("pagehide", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      unregister();
      cancel();
      window.removeEventListener("blur", cancel);
      window.removeEventListener("pagehide", cancel);
      document.removeEventListener("visibilitychange", cancel);
    };
  }, [talk, enabled, disabled]);

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
      <label className="inline-flex min-h-8 items-center gap-1">
        <input type="checkbox" checked={enabled} disabled={checking} onChange={() => void toggle()} />
        Local voice
      </label>
      {enabled && (
        <>
          <label className="inline-flex items-center gap-1">
            <input type="checkbox" checked={muted} onChange={() => change({ enabled, muted: !muted })} />
            Mute
          </label>
          {setText && (
            <button
              type="button"
              disabled={disabled}
              className={button + " touch-none select-none active:bg-accent-fill active:text-accent-fg"}
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                stopPlayback();
                void talk.press(String(e.pointerId));
              }}
              onPointerUp={(e) => void talk.release(String(e.pointerId))}
              onPointerCancel={talk.cancel}
              onLostPointerCapture={(e) => void talk.release(String(e.pointerId))}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  if (!e.repeat) {
                    stopPlayback();
                    void talk.press(e.key);
                  }
                }
              }}
              onKeyUp={(e) => void talk.release(e.key)}
              onBlur={talk.cancel}
            >
              Hold to talk
            </button>
          )}
        </>
      )}
      <span role="status">{checking ? "Checking voice…" : status}</span>
    </div>
  );
}

export function ReadAloud({ character, text }: { character: string; text: string }) {
  const { enabled, muted } = useVoice();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const owner = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => owner.current?.(), [owner, text, character]);
  if (!enabled || !Object.hasOwn(voices, character)) return null;
  const words = text.slice(0, 2000);
  async function read() {
    stopPlayback();
    setError("");
    setReading(true);
    const audio = new Audio();
    const stop = () => {
      if (owner.current !== stop) return;
      audio.onended = null;
      audio.pause();
      audio.removeAttribute("src");
      session.forget(stop);
      owner.current = undefined;
      setReading(false);
    };
    owner.current = stop;
    session.ownPlayback(stop);
    if (muted) return;
    try {
      const result = await local({ action: "speak", character: character as keyof typeof voices, text: words });
      if (owner.current !== stop) return;
      if (!("wav" in result)) {
        stop();
        setError("error" in result ? result.error : "Voice unavailable");
        return;
      }
      audio.src = "data:audio/wav;base64," + result.wav;
      audio.onended = stop;
      await audio.play();
    } catch {
      if (owner.current === stop) {
        stop();
        setError("Could not play the voice.");
      }
    }
  }
  return (
    <div className="my-1 text-xs text-muted">
      <button type="button" className={button} onClick={() => (reading ? owner.current?.() : void read())}>
        {reading
          ? "Stop"
          : muted
            ? "Show subtitles"
            : words.length < text.length
              ? "Read first 2,000 characters"
              : "Read aloud"}
      </button>
      {reading && <Subtitle text={words} muted={muted} />}
      {error && <span role="status"> {error}</span>}
    </div>
  );
}
