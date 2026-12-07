import { MAX_PRESS_MS, toWav16k } from "@/lib/mission/voice/capture";

/**
 * Push to talk. The microphone is requested when the button goes down and every track is stopped when it comes up, or at
 * the 30 second limit. Nothing listens in between, nothing is kept, and the clip goes only to this host.
 * (A ScriptProcessor is used because it works in every browser the tablet and phone run; it is deprecated but not removed.)
 */
export type Recording = { stop: () => Promise<Uint8Array | null> };

export async function startRecording(onAutoStop: () => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  const node = context.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  let live = true;
  node.onaudioprocess = (ev) => { if (live) chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0))); };
  source.connect(node);
  node.connect(context.destination); // required for the node to run; it outputs silence
  const limit = setTimeout(() => { onAutoStop(); }, MAX_PRESS_MS);
  let finished: Promise<Uint8Array | null> | null = null;
  return {
    stop() {
      finished ??= (async () => {
        live = false; clearTimeout(limit);
        stream.getTracks().forEach((t) => t.stop()); // the browser's microphone indicator goes off here
        node.disconnect(); source.disconnect();
        const rate = context.sampleRate;
        await context.close();
        return chunks.length ? toWav16k(chunks, rate) : null;
      })();
      return finished;
    },
  };
}
