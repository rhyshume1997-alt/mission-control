import { maxSamples, type VoiceService } from "./voices.ts";

type Capture = { stop(): string };
type Microphone = { open(): Promise<MediaStream>; record(stream: MediaStream, full: () => void): Capture };

// Keep the stream lifetime separate from the permission prompt. A late grant must
// never start recording, even if a different press has since started.
export function pushToTalk(
  service: VoiceService,
  mic: Microphone,
  status: (s: string) => void,
  draft: (s: string) => void,
) {
  let active: { key: string; stream?: MediaStream; capture?: Capture } | undefined;
  let generation = 0;
  let pending: AbortController | undefined;
  const close = (stream?: MediaStream) => stream?.getTracks().forEach((track) => track.stop());
  function cancel() {
    generation++;
    pending?.abort();
    close(active?.stream);
    active?.capture?.stop();
    active = undefined;
    status("");
  }
  async function press(key: string) {
    if (active) return;
    const token = ++generation;
    pending?.abort();
    pending = new AbortController();
    active = { key };
    status("Checking voice…");
    try {
      const result = await service({ action: "check" }, pending.signal);
      if (token !== generation || !active) return;
      if (!("ready" in result)) {
        active = undefined;
        status("error" in result ? result.error : "Voice unavailable");
        return;
      }
      status("Waiting for microphone…");
      const stream = await mic.open();
      if (token !== generation || !active) {
        close(stream);
        return;
      }
      active.stream = stream;
      active.capture = mic.record(stream, () => {
        if (generation === token) void release(key);
      });
      status("Listening… Release to review.");
    } catch {
      if (generation === token) {
        cancel();
        status("Could not start voice. Check microphone access.");
      }
    }
  }
  async function release(key: string) {
    if (active?.key !== key) return;
    const token = ++generation;
    const held = active;
    active = undefined;
    close(held.stream);
    const pcm = held.capture?.stop();
    if (!pcm) {
      pending?.abort();
      status("No audio captured.");
      return;
    }
    status("Transcribing…");
    try {
      const result = await service({ action: "listen", pcm }, pending?.signal);
      if (generation !== token) return;
      if ("heard" in result) {
        draft(result.heard);
        status("Check the words before sending.");
      } else status("error" in result ? result.error : "No speech recognised.");
    } catch {
      if (generation === token) status("Could not transcribe speech.");
    }
  }
  return { press, release, cancel };
}

export const browserMic: Microphone = {
  open: () => navigator.mediaDevices.getUserMedia({ audio: true }),
  record(stream, full) {
    const context = new AudioContext({ sampleRate: 16000 });
    const samples = new Int16Array(maxSamples);
    let length = 0;
    try {
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(1024, 1, 1);
      processor.onaudioprocess = (event) => {
        for (const sample of event.inputBuffer.getChannelData(0)) {
          samples[length++] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
          if (length === maxSamples) {
            full();
            break;
          }
        }
      };
      source.connect(processor).connect(context.destination);
      return {
        stop() {
          processor.onaudioprocess = null;
          processor.disconnect();
          source.disconnect();
          void context.close();
          let bytes = "";
          for (const b of new Uint8Array(samples.buffer, 0, length * 2)) bytes += String.fromCharCode(b);
          return btoa(bytes);
        },
      };
    } catch (e) {
      void context.close();
      throw e;
    }
  },
};
