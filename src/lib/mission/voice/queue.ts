import type { CharacterId } from "../characters/manifest.ts";
import { eventPriority, type VoiceEvent } from "./casting.ts";

export type QueueItem = { id: string; character: CharacterId; event: VoiceEvent; text: string; dedupeKey: string | null; at: number };
export type Enqueue = { ok: true; position: number; evicted: QueueItem | null } | { ok: false; reason: "queue_full" | "duplicate" };

/**
 * A small bounded priority queue: highest priority first, first in first out within a priority. There is no "progress" kind:
 * only real events and operator replies can be queued. A waiting item with the same dedupe key is not queued twice.
 */
export function createVoiceQueue(max = 6) {
  const items: QueueItem[] = [];
  const order = (a: QueueItem, b: QueueItem) => eventPriority[b.event] - eventPriority[a.event] || a.at - b.at;
  return {
    get length() { return items.length; },
    snapshot: () => items.map((i) => ({ ...i })),
    enqueue(item: QueueItem): Enqueue {
      if (item.dedupeKey && items.some((i) => i.dedupeKey === item.dedupeKey)) return { ok: false, reason: "duplicate" };
      let evicted: QueueItem | null = null;
      if (items.length >= max) {
        // Make room only by dropping a waiting item that matters less than the new one.
        const worst = [...items].sort(order).at(-1)!;
        if (eventPriority[worst.event] >= eventPriority[item.event]) return { ok: false, reason: "queue_full" };
        items.splice(items.indexOf(worst), 1);
        evicted = worst;
      }
      items.push(item);
      items.sort(order);
      return { ok: true, position: items.indexOf(item), evicted };
    },
    next(): QueueItem | null { return items.shift() ?? null; },
    clear(): QueueItem[] { return items.splice(0); },
  };
}
export type VoiceQueue = ReturnType<typeof createVoiceQueue>;
