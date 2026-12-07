import { useEffect } from "react";

export const TRANSCRIPT_EVENT = "mc-voice-transcript";

/**
 * Lets a text box receive what the operator just said with push to talk. The text is only offered: `accept` should put it into an
 * editable field and must never send anything. Returning true marks the transcript as taken, so the dock does not show its own copy.
 */
export function useVoiceTranscript(accept: (text: string) => boolean) {
  useEffect(() => {
    const on = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text;
      if (typeof text !== "string" || !text.trim()) return;
      if (accept(text.trim())) event.preventDefault();
    };
    window.addEventListener(TRANSCRIPT_EVENT, on);
    return () => window.removeEventListener(TRANSCRIPT_EVENT, on);
  }, [accept]);
}
