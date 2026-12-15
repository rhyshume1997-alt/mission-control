import { origin, ensure, page, claimsFor, gesture, capture } from "./guard.mjs";

const el = (id) => document.getElementById(id);
const hold = el("hold");
const status = (message) => (el("status").textContent = message);
let port,
  context,
  claims,
  interval,
  timeout,
  stream,
  record,
  player,
  held,
  closed = false;
let selection,
  offset = 0;
const confirmations = new Map(),
  pending = new Map(),
  chunks = [];
function release(save = false) {
  clearTimeout(timeout);
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  held = null;
  const stop = record;
  record = null;
  return stop?.(save);
}
function stop(message = "Voice stopped. Reopen to try again.") {
  if (closed) return;
  closed = true;
  clearInterval(interval);
  release();
  player?.close();
  port?.disconnect();
  confirmations.clear();
  pending.clear();
  chunks.length = 0;
  hold.hidden = true;
  el("words").textContent = "";
  status(message);
}
const guard = (fn) => async (event) => {
  try {
    await fn(event);
  } catch {
    stop();
  }
};
function live() {
  ensure(
    !closed &&
      (held == null || hold.hasPointerCapture(held)) &&
      document.hasFocus() &&
      document.visibilityState === "visible" &&
      (!claims || Date.now() < claims.expires),
  );
}
async function active() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  live();
  ensure(new URL(tab.url).origin === origin && (!context || tab.id === context.tab));
  return tab.id;
}
async function inject(target, args) {
  const [row] = await chrome.scripting.executeScript({
    target,
    world: "ISOLATED",
    func: page,
    args,
  });
  live();
  ensure(row.frameId === 0 && row.result && (!context || row.documentId === context.document));
  return row;
}
let queue = Promise.resolve();
function request(kind, input, confirmed) {
  queue = queue
    .then(async () => {
      const tabId = await active();
      const { result: proof } = await inject({ tabId, documentIds: [context.document] }, [
        origin,
        context,
      ]);
      await active();
      claims = claimsFor(proof, context, claims, Date.now());
      ensure(!pending.has(claims.id));
      pending.set(claims.id, kind);
      if (confirmed) confirmations.set(claims.id, { confirmed, expires: claims.expires });
      port.postMessage({ proof, kind, ...(input ? { input } : {}) });
    })
    .catch(() => stop());
  return queue;
}
// The native host must verify the new ticket against the original binding.
function confirmCurrent(confirmed) {
  live();
  return request("confirm", undefined, confirmed);
}
async function openMicrophone() {
  ensure(held != null);
  const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (closed || held == null) {
    mic.getTracks().forEach((track) => track.stop());
    return;
  }
  // Give stop() ownership before any further check can throw or await.
  stream = mic;
  live();
  stream.getAudioTracks()[0].onended = () => stop();
  await confirmCurrent(() => {
    ensure(held != null && stream === mic);
    record = capture(stream, () => stop());
    status("Listening");
  });
}
async function receive(reply) {
  live();
  if (reply.error === "Voice not installed") return stop(reply.error);
  if (!context.challenge) {
    ensure(reply.challenge);
    context.challenge = reply.challenge;
    await request("prepare");
    interval = setInterval(
      guard(async () => {
        live();
        if (!Array.from(pending.values()).includes("renew")) await request("renew");
      }),
      1500,
    );
    return;
  }
  ensure(reply.id && pending.has(reply.id) && pending.get(reply.id) === reply.kind);
  if (!reply.more) pending.delete(reply.id);
  if (reply.kind === "renew") return;
  if (reply.kind === "confirm") {
    const { confirmed, expires } = confirmations.get(reply.id);
    confirmations.delete(reply.id);
    if (reply.retry) return confirmCurrent(confirmed);
    const tabId = await active();
    // Reject a remounted composer even if the URL returned to the original chat.
    await inject({ tabId, documentIds: [context.document] }, [origin, context, null, true]);
    live();
    ensure(Date.now() < expires);
    return confirmed();
  }
  if (reply.kind === "prepare") {
    if (context.action === "listen") {
      status("Ready. Hold until you finish speaking.");
      hold.hidden = false;
    } else {
      el("words").textContent = selection;
      status("Preparing audio");
      await request("run", selection);
    }
  } else if (reply.kind === "arm") {
    ensure(held != null);
    return confirmCurrent(openMicrophone);
  } else if (reply.kind === "run") {
    if (context.action === "listen") {
      ensure(typeof reply.text === "string" && reply.text.trim() && reply.text.length <= 4000);
      selection = reply.text;
    } else {
      ensure(offset === reply.offset);
      const data = Uint8Array.from(atob(reply.audio), (c) => c.charCodeAt(0));
      offset += data.length;
      ensure(offset <= 16 * 1024 ** 2);
      chunks.push(data);
      if (reply.more) return;
    }
    await request("finish");
  } else if (reply.kind === "finish") {
    const tabId = await active();
    if (context.action === "listen") {
      await inject({ tabId, documentIds: [context.document] }, [
        origin,
        context,
        { text: selection, expires: claims.expires },
      ]);
      stop("Review and edit your message before pressing Send.");
    } else {
      const sound = player.createBufferSource();
      sound.buffer = await player.decodeAudioData(await new Blob(chunks).arrayBuffer());
      return confirmCurrent(() => {
        sound.connect(player.destination);
        sound.onended = () => stop("Finished");
        status("Reading");
        sound.start();
      });
    }
  }
}

for (const action of ["listen", "ozo", "sys"]) {
  el(action).onclick = guard(async (e) => {
    ensure(e.isTrusted && navigator.userActivation.isActive && !context && !closed);
    el("actions").hidden = true;
    status("Checking permission and desktop");
    if (action !== "listen") player = new AudioContext();
    const tab = await active();
    const row = await inject({ tabId: tab, frameIds: [0] }, [origin]);
    const { chat, generation } = row.result;
    context = { tab, document: row.documentId, chat, generation, action };
    selection = row.result.selection;
    if (action !== "listen" && !selection) return stop("Select text in your chat first.");
    port = chrome.runtime.connectNative("net.missioncontrol.voice");
    port.onMessage.addListener(guard(receive));
    port.onDisconnect.addListener(() => stop());
  });
}
hold.onpointerdown = guard(async (e) => {
  live();
  ensure(
    gesture(e, navigator.userActivation.isActive, document.hasFocus()) &&
      held == null &&
      !hold.hidden,
  );
  held = e.pointerId;
  hold.setPointerCapture(held);
  timeout = setTimeout(() => stop(), 30000);
  status("Checking microphone");
  await request("arm");
});
hold.onpointerup = guard(async (e) => {
  live();
  ensure(e.isTrusted && held === e.pointerId && record);
  const input = release(true);
  hold.hidden = true;
  status("Transcribing");
  await request("run", input);
});
hold.onlostpointercapture = () => {
  if (held != null) stop();
};
hold.onpointercancel = el("stop").onclick = window.onblur = window.onpagehide = () => stop();
document.onvisibilitychange = () => {
  if (document.hidden) stop();
};
chrome.tabs.onActivated.addListener(() => stop());
chrome.tabs.onUpdated.addListener((id, change) => {
  if (context?.tab === id && (change.url || change.status === "loading")) stop();
});
