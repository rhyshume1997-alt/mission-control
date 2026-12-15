export const origin = "https://homelab.tail2152e0.ts.net";
export function gesture(event, active, focused) {
  return (
    event.isTrusted &&
    active &&
    focused &&
    event.isPrimary &&
    event.button === 0 &&
    event.type === "pointerdown"
  );
}
export function ensure(value) {
  if (!value) throw new Error("Voice stopped");
}

// Chrome serialises this function into the top frame's isolated world.
// No page event or page message has a route to the microphone.
export async function page(site, context, insert, checkOnly = false) {
  function current() {
    const field = document.querySelector("textarea[data-voice-chat]");
    if (
      location.origin !== site ||
      window !== window.top ||
      document.visibilityState !== "visible" ||
      !field?.checkVisibility() ||
      field.disabled ||
      field.readOnly ||
      location.pathname !== "/c/" + field.dataset.voiceChat
    )
      throw Error();
    return field;
  }
  const field = current();
  const chat = field.dataset.voiceChat,
    generation = Number(field.dataset.voiceGeneration);
  if (!context) {
    // This reference stays in Chrome's isolated world. A chat remount invalidates it
    // even if the user navigates away and returns to the same URL.
    window.mcVoiceField = field;
    const selection = window.getSelection();
    return {
      chat,
      generation,
      selection:
        selection?.rangeCount && selection.getRangeAt(0).getClientRects().length
          ? selection.toString().trim().slice(0, 2000)
          : "",
    };
  }
  function valid() {
    if (
      window.mcVoiceField !== field ||
      current() !== field ||
      context.chat !== field.dataset.voiceChat ||
      context.generation !== Number(field.dataset.voiceGeneration) ||
      (context.action === "listen" && field.value)
    )
      throw Error();
  }
  valid();
  if (checkOnly) return true;
  if (insert) {
    if (Date.now() >= insert.expires) throw Error();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(field, insert.text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  const response = await fetch("/api/v1/voice/authorise", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-mc-request": "1" },
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    body: JSON.stringify(context),
    signal: AbortSignal.timeout(3500),
  });
  if (!response.ok) throw Error();
  const proof = await response.json();
  valid();
  return proof;
}

export function claimsFor(proof, context, previous, now) {
  const claims = JSON.parse(atob(proof.payload.replaceAll("-", "+").replaceAll("_", "/")));
  ensure(
    Object.keys(context).every((k) => claims[k] === context[k]) &&
      claims.origin === origin &&
      claims.issued <= now &&
      claims.expires > now &&
      claims.expires - claims.issued === 6000 &&
      (!previous ||
        (previous.account === claims.account &&
          previous.mode === claims.mode &&
          previous.issued <= claims.issued)),
  );
  return claims;
}

export function capture(stream, cancel) {
  const context = new AudioContext({ sampleRate: 16000 });
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(1024, 1, 1);
  const samples = new Int16Array(480000);
  let length = 0;
  processor.onaudioprocess = (e) => {
    for (const sample of e.inputBuffer.getChannelData(0)) {
      samples[length++] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
      if (length === samples.length) {
        cancel();
        break;
      }
    }
  };
  source.connect(processor).connect(context.destination);
  return (save) => {
    processor.onaudioprocess = null;
    processor.disconnect();
    source.disconnect();
    void context.close();
    if (!save) return;
    ensure(length);
    let raw = "";
    for (const byte of new Uint8Array(samples.buffer, 0, length * 2))
      raw += String.fromCharCode(byte);
    return btoa(raw);
  };
}
