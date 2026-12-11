import { londonOffsetMinutes } from "../energy/time.ts";

/**
 * Display only. Stored and compared times are UTC milliseconds; people read Europe/London, with the zone named so the repeated
 * October hour is unambiguous. The zone name comes from the real offset (0 is GMT, 60 is BST) rather than the browser's own
 * abbreviation, which some browsers give as "GMT+0".
 */
const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
export function formatLondon(ms: number): string {
  const zone = londonOffsetMinutes(ms) === 60 ? "BST" : "GMT";
  return `${fmt.format(new Date(ms))} ${zone}`;
}
