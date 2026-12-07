import { useEffect, useState } from "react";

/** The size of an element, kept current with a ResizeObserver. */
export function useRoomSize(ref: React.RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => { if (entry) setSize({ w: entry.contentRect.width, h: entry.contentRect.height }); });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** The local time, refreshed every 30 s, and whether it is night (20:00 to 07:00) for the windows and lamps. */
export function useNight() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);
  const hour = now?.getHours() ?? 12;
  return { now, night: hour >= 20 || hour < 7 };
}
