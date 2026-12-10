/**
 * One animation clock for every sprite on the page. A single requestAnimationFrame loop calls each subscriber with the
 * current time; it stops when nothing is subscribed or the tab is hidden, so idle pages cost nothing.
 */
type Tick = (now: number) => void;
const subscribers = new Set<Tick>();
let frame = 0;

function loop(now: number) {
  frame = 0;
  for (const tick of subscribers) tick(now);
  schedule();
}
function schedule() {
  if (frame || subscribers.size === 0 || typeof document === "undefined" || document.hidden) return;
  frame = requestAnimationFrame(loop);
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && frame) { cancelAnimationFrame(frame); frame = 0; } else schedule();
  });
}

export function subscribe(tick: Tick): () => void {
  subscribers.add(tick);
  schedule();
  return () => {
    subscribers.delete(tick);
    if (subscribers.size === 0 && frame) { cancelAnimationFrame(frame); frame = 0; }
  };
}
/** For the lab's performance readout. */
export const clockSubscribers = () => subscribers.size;
